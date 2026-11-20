// Small in-memory, per-IP rate limiter. Good enough for a single Railway instance;
// counts reset when the server restarts.
function rateLimit({ windowMs, max }) {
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
    entry.count++
    if (entry.count > max) {
      return res.status(429).json({ error: 'Too many requests — please try again in a few minutes, or call Tina at 256-530-9221.' })
    }
    next()
  }
}

module.exports = { rateLimit }
