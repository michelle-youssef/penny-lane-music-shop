require('dotenv').config();
const express = require('express');
const session = require('express-session');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, maxAge: 1000 * 60 * 60 * 4 },
}));

app.use(async (req, res, next) => {
  res.locals.user = req.session.user || null;
  res.locals.cart = req.session.cart || [];
  res.locals.cartCount = (req.session.cart || []).reduce((sum, i) => sum + i.quantity, 0);
  // Fetch live loyalty points for logged-in clients
  if (req.session.user && req.session.user.role === 'client') {
    try {
      const { getPool, sql } = require('./db');
      const pool = await getPool();
      const result = await pool.request()
        .input('uid', sql.Int, req.session.user.user_id)
        .query('SELECT loyalty_points FROM Users WHERE user_id = @uid');
      res.locals.loyaltyPoints = result.recordset[0] ? result.recordset[0].loyalty_points : 0;
    } catch (_) {
      res.locals.loyaltyPoints = 0;
    }
  } else {
    res.locals.loyaltyPoints = 0;
  }
  next();
});

// ── Landing page FIRST — before everything else ──
app.get('/', (req, res) => {
  res.render('landing');
});

// ── Shop redirect ────────────────────────────────
app.get('/shop', (req, res) => {
  if (req.session.user && req.session.user.role === 'admin') return res.redirect('/admin');
  res.redirect('/client');
});

// ── Auth, Admin, Client routes ───────────────────
app.use('/', require('./routes/auth'));
app.use('/admin', require('./routes/admin'));
app.use('/client', require('./routes/client'));
app.use('/api', require('./routes/api'));

app.listen(PORT, () => {
  console.log('\n  Penny Lane running → http://localhost:' + PORT + '\n');
});
