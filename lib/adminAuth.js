const crypto = require('crypto');

// HTTP Basic auth for /admin. With no ADMIN_PASSWORD set, the admin area
// responds 404 so it doesn't exist at all.
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function adminAuth(req, res, next) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) return next('route') /* falls through to 404 */;

  const user = process.env.ADMIN_USER || 'admin';
  const header = req.get('Authorization') || '';
  if (header.startsWith('Basic ')) {
    const [u, ...rest] = Buffer.from(header.slice(6), 'base64').toString().split(':');
    const p = rest.join(':');
    if (safeEqual(u, user) && safeEqual(p, password)) {
      res.set('Cache-Control', 'no-store');
      res.set('X-Robots-Tag', 'noindex, nofollow');
      return next();
    }
  }
  res.set('WWW-Authenticate', 'Basic realm="Pocket Full of Help admin", charset="UTF-8"');
  res.status(401).send('Authentication required');
}

module.exports = { adminAuth };
