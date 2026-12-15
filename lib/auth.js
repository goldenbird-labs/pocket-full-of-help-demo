// Admin logins. Three fixed accounts, each enabled by setting its password:
//   admin  (ADMIN_PASSWORD)  - Akash: everything
//   tina   (OWNER_PASSWORD)  - Tina: leads, visitors, business info and rates
//   seo    (SEO_PASSWORD)    - Digital Guider: SEO and tracking, visitors (no leads)
// Sessions are a signed cookie, valid for 7 days.
const crypto = require('crypto');

const ACCOUNTS = [
  { user: 'admin', role: 'admin', env: 'ADMIN_PASSWORD', label: 'Akash (full access)' },
  { user: 'tina', role: 'owner', env: 'OWNER_PASSWORD', label: 'Tina' },
  { user: 'seo', role: 'seo', env: 'SEO_PASSWORD', label: 'SEO team' }
];
const COOKIE = 'pfh_admin';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function enabledAccounts() {
  return ACCOUNTS.filter(a => process.env[a.env]);
}

// Signing key: SESSION_SECRET if set, otherwise derived from the passwords, so
// changing any password logs everyone out.
function key() {
  const base = process.env.SESSION_SECRET || ACCOUNTS.map(a => process.env[a.env] || '').join('\u0000');
  return crypto.createHash('sha256').update('pfh-session:' + base).digest();
}

const sign = payload => crypto.createHmac('sha256', key()).update(payload).digest('base64url');

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function checkLogin(user, password) {
  for (const a of enabledAccounts()) {
    // Compare every account so timing doesn't reveal which usernames exist.
    const ok = safeEqual(user, a.user) & safeEqual(password, process.env[a.env]);
    if (ok) return { user: a.user, role: a.role, label: a.label };
  }
  return null;
}

function issueCookie(res, req, account) {
  const payload = Buffer.from(JSON.stringify({ u: account.user, r: account.role, e: Date.now() + MAX_AGE_MS })).toString('base64url');
  res.cookie(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true, sameSite: 'strict', secure: req.secure, path: '/admin', maxAge: MAX_AGE_MS
  });
}

function clearCookie(res) {
  res.clearCookie(COOKIE, { path: '/admin' });
}

function readSession(req) {
  const raw = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='));
  if (!raw) return null;
  const [payload, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const account = enabledAccounts().find(a => a.user === s.u && a.role === s.r);
    if (!account || Date.now() > s.e) return null;
    return { user: account.user, role: account.role, label: account.label };
  } catch {
    return null;
  }
}

// Page guard: no accounts configured -> admin doesn't exist (404).
function adminEnabled(req, res, next) {
  if (!enabledAccounts().length) return res.status(404).end();
  next();
}

// API guard. JSON-only for writes (with SameSite=strict cookies this blocks CSRF).
function requireRole(...roles) {
  return (req, res, next) => {
    const session = readSession(req);
    if (!session) return res.status(401).json({ error: 'Please log in again.' });
    if (roles.length && !roles.includes(session.role)) return res.status(403).json({ error: 'Your account does not have access to this.' });
    if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'Expected JSON' });
    req.session = session;
    res.set('Cache-Control', 'no-store');
    next();
  };
}

module.exports = { checkLogin, issueCookie, clearCookie, readSession, adminEnabled, requireRole, enabledAccounts };
