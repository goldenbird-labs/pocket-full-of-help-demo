// Small in-memory, per-IP rate limiter. Good enough for a single app instance;
// counts reset when the server restarts.
// With failuresOnly, only responses with status >= 400 count (e.g. wrong passwords),
// so people who log in successfully are never locked out.
function rateLimit({ windowMs, max, failuresOnly = false, message }) {
  const hits = new Map()

  setInterval(() => {
    const now = Date.now()
    for (const [ip, entry] of hits) {
      if (now - entry.start > windowMs) hits.delete(ip)
    }
  }, windowMs).unref()

  return (req, res, next) => {
    const now = Date.now()
    const ip = req.ip
    let entry = hits.get(ip)
    if (!entry || now - entry.start > windowMs) {
      entry = { start: now, count: 0 }
      hits.set(ip, entry)
    }
    if (entry.count >= max) {
      return res.status(429).json({ error: message || 'Too many requests — please try again in a few minutes, or call Tina at 256-530-9221.' })
    }
    if (failuresOnly) {
      res.on('finish', () => { if (res.statusCode >= 400) entry.count++ })
    } else {
      entry.count++
    }
    next()
  }
}

module.exports = { rateLimit }
