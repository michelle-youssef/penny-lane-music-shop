const router = require('express').Router();
const bcrypt = require('bcrypt');
const { getPool, sql } = require('../db');
const crypto = require('crypto');
const { notifyPasswordReset } = require('../powerAutomate');

router.get('/login', (req, res) => {
  if (req.session.user) {
    return res.redirect(req.session.user.role === 'admin' ? '/admin' : '/client');
  }
  res.render('login', { error: null });
});

router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('email', sql.NVarChar, email)
      .query('SELECT user_id, first_name, last_name, email, password_hash, role FROM Users WHERE email = @email');

    const user = result.recordset[0];
    if (!user) return res.render('login', { error: 'Invalid email or password' });

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return res.render('login', { error: 'Invalid email or password' });

    req.session.user = {
      user_id: user.user_id, first_name: user.first_name,
      last_name: user.last_name, email: user.email, role: user.role,
    };
    req.session.justLoggedIn = true;
    res.redirect(user.role === 'admin' ? '/admin' : '/client');
  } catch (err) {
    console.error('Login error:', err);
    res.render('login', { error: 'Something went wrong, try again' });
  }
});

router.get('/register', (req, res) => {
  if (req.session.user) {
    return res.redirect(req.session.user.role === 'admin' ? '/admin' : '/client');
  }
  res.render('register', { error: null });
});

router.post('/register', async (req, res) => {
  const { first_name, last_name, email, password, confirm_password } = req.body;

  // Server-side password match check
  if (password !== confirm_password) {
    return res.render('register', { error: 'Passwords do not match' });
  }

  if (password.length < 6) {
    return res.render('register', { error: 'Password must be at least 6 characters' });
  }

  try {
    const pool = await getPool();
    const existing = await pool.request()
      .input('email', sql.NVarChar, email)
      .query('SELECT user_id FROM Users WHERE email = @email');

    if (existing.recordset.length > 0) {
      return res.render('register', { error: 'An account with that email already exists' });
    }

    const hash = await bcrypt.hash(password, 12);
    await pool.request()
      .input('first', sql.NVarChar, first_name)
      .input('last', sql.NVarChar, last_name)
      .input('email', sql.NVarChar, email)
      .input('hash', sql.NVarChar, hash)
      .query(`INSERT INTO Users (first_name, last_name, email, password_hash, role)
              VALUES (@first, @last, @email, @hash, 'client')`);

    res.redirect('/login');
  } catch (err) {
    console.error('Register error:', err);
    res.render('register', { error: 'Something went wrong, try again' });
  }
});

// ── Forgot Password — show form ──────────────────
router.get('/forgot-password', (req, res) => {
  res.render('forgot-password', { error: null, success: null });
});

// ── Forgot Password — send reset email ───────────
router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('email', sql.NVarChar, email)
      .query('SELECT user_id, first_name, email FROM Users WHERE email = @email');

    const user = result.recordset[0];

    // Always show success message even if email not found (security — don't reveal which emails exist)
    if (!user) {
      return res.render('forgot-password', { error: null, success: 'If an account with that email exists, we sent a reset link.' });
    }

    // Generate token and store it with 1-hour expiry
    const token = crypto.randomBytes(32).toString('hex');
    const expiry = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await pool.request()
      .input('uid', sql.Int, user.user_id)
      .input('token', sql.NVarChar, token)
      .input('expiry', sql.DateTime2, expiry)
      .query('UPDATE Users SET reset_token = @token, reset_token_expiry = @expiry WHERE user_id = @uid');

    // Send the reset email via Power Automate
    notifyPasswordReset({
      to: user.email,
      firstName: user.first_name,
      resetLink: `https://musicshop-d3frfdcshnesg9cj.francecentral-01.azurewebsites.net/reset-password/${token}`,
    });

    res.render('forgot-password', { error: null, success: 'If an account with that email exists, we sent a reset link.' });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.render('forgot-password', { error: 'Something went wrong, try again', success: null });
  }
});

// ── Reset Password — show form ───────────────────
router.get('/reset-password/:token', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('token', sql.NVarChar, req.params.token)
      .query('SELECT user_id FROM Users WHERE reset_token = @token AND reset_token_expiry > GETUTCDATE()');

    if (!result.recordset[0]) {
      return res.render('reset-password', { error: 'This reset link is invalid or has expired.', token: null });
    }

    res.render('reset-password', { error: null, token: req.params.token });
  } catch (err) {
    console.error('Reset page error:', err);
    res.render('reset-password', { error: 'Something went wrong', token: null });
  }
});

// ── Reset Password — save new password ───────────
router.post('/reset-password/:token', async (req, res) => {
  const { password, confirm_password } = req.body;
  const { token } = req.params;

  if (password !== confirm_password) {
    return res.render('reset-password', { error: 'Passwords do not match', token });
  }

  if (password.length < 6) {
    return res.render('reset-password', { error: 'Password must be at least 6 characters', token });
  }

  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('token', sql.NVarChar, token)
      .query('SELECT user_id FROM Users WHERE reset_token = @token AND reset_token_expiry > GETUTCDATE()');

    if (!result.recordset[0]) {
      return res.render('reset-password', { error: 'This reset link is invalid or has expired.', token: null });
    }

    const hash = await bcrypt.hash(password, 12);
    await pool.request()
      .input('uid', sql.Int, result.recordset[0].user_id)
      .input('hash', sql.NVarChar, hash)
      .query('UPDATE Users SET password_hash = @hash, reset_token = NULL, reset_token_expiry = NULL, updated_at = GETUTCDATE() WHERE user_id = @uid');

    res.redirect('/login');
  } catch (err) {
    console.error('Reset password error:', err);
    res.render('reset-password', { error: 'Something went wrong, try again', token });
  }
});

router.get('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

module.exports = router;
