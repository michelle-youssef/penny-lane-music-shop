function requireLogin(req, res, next) {
  if (req.session && req.session.user) return next();
  res.redirect('/login');
}

function requireAdmin(req, res, next) {
  if (req.session.user.role === 'admin') return next();
  res.redirect('/client');
}

function requireClient(req, res, next) {
  if (req.session.user.role === 'client') return next();
  res.redirect('/admin');
}

module.exports = { requireLogin, requireAdmin, requireClient };
