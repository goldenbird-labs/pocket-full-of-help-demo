require('dotenv').config()

const express = require('express')
const path = require('path')
const { getChatReply } = require('./lib/chat')
const { captureLead } = require('./lib/leads')
const { rateLimit } = require('./lib/rateLimit')
const { visitLogger, readVisits } = require('./lib/visits')
const { adminAuth } = require('./lib/adminAuth')
const { readLeadsFromSheet } = require('./lib/sheets')

const PUBLIC_DIR = path.join(__dirname, 'public')
const ADMIN_DIR = path.join(__dirname, 'admin')

// The bare domain is 301-redirected here so search engines see one canonical site.
const CANONICAL_HOST = process.env.CANONICAL_HOST || 'www.pocketfullofhelp.com'
const BARE_HOST = CANONICAL_HOST.replace(/^www\./, '')

const app = express()

// Railway sits behind one proxy; this makes req.ip the visitor's real IP for rate
// limiting and the visitor log. Override with TRUST_PROXY if the host differs (e.g. Hostinger).
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 1)

app.use((req, res, next) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase()
  if (host === BARE_HOST) {
    return res.redirect(301, `https://${CANONICAL_HOST}${req.originalUrl}`)
  }
  next()
})

app.use(express.json({ limit: '50kb' }))

// ----- Admin (password-protected; disabled when ADMIN_PASSWORD is unset) -----
app.get('/admin', adminAuth, (req, res) => res.sendFile(path.join(ADMIN_DIR, 'index.html')))

app.get('/admin/api/visits', adminAuth, async (req, res) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365)
    res.json({ visits: await readVisits({ days }) })
  } catch (err) {
    console.error('Admin visits error:', err)
    res.status(500).json({ error: 'Could not read visitor log.' })
  }
})

app.get('/admin/api/leads', adminAuth, async (req, res) => {
  try {
    const leads = await readLeadsFromSheet()
    if (leads === null) return res.json({ leads: [], notConfigured: true })
    res.json({ leads })
  } catch (err) {
    console.error('Admin leads error:', err)
    res.status(500).json({ error: 'Could not read leads from Google Sheets.' })
  }
})

// ----- Public site -----
// One URL per page: /page.html -> /page and /index.html -> /, so search engines
// don't see duplicates. /404 is only ever served with a 404 status.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next()
  const query = req.originalUrl.slice(req.path.length)
  if (req.path === '/index.html') return res.redirect(301, '/' + query)
  if (req.path.endsWith('.html')) return res.redirect(301, req.path.slice(0, -5) + query)
  if (req.path === '/404') return res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'))
  next()
})

app.use(visitLogger)
express.static.mime.define({ 'image/avif': ['avif'], 'image/webp': ['webp'] })
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }))

const MAX_MESSAGES = 20
const MAX_MESSAGE_LENGTH = 2000

// Only plain user/assistant turns from the browser are accepted, so visitors can't inject system prompts.
function sanitizeHistory(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null
  const clean = []
  for (const m of messages.slice(-MAX_MESSAGES)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) return null
    if (typeof m.content !== 'string' || !m.content.trim()) return null
    clean.push({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_LENGTH) })
  }
  return clean
}

app.post('/api/chat', rateLimit({ windowMs: 10 * 60 * 1000, max: 30 }), async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({ error: 'Chat is not configured yet — please contact Tina directly.' })
    }

    const history = sanitizeHistory(req.body && req.body.messages)
    if (!history) {
      return res.status(400).json({ error: 'Invalid request' })
    }

    const { reply, leadCaptured } = await getChatReply(history, captureLead)
    res.json({ reply, leadCaptured })
  } catch (err) {
    console.error('Chat error:', err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

app.post('/api/lead', rateLimit({ windowMs: 10 * 60 * 1000, max: 5 }), async (req, res) => {
  try {
    const { firstName, lastName, email, phone, message } = req.body || {}
    if (!firstName || !email) {
      return res.status(400).json({ error: 'Name and email are required.' })
    }

    await captureLead({
      name: `${firstName} ${lastName || ''}`.trim(),
      email,
      phone,
      notes: message,
      source: 'contact_form'
    })

    res.json({ success: true })
  } catch (err) {
    console.error('Lead error:', err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

app.use((req, res) => {
  res.status(404).sendFile(path.join(PUBLIC_DIR, '404.html'))
})

const PORT = process.env.PORT || 3000
app.listen(PORT, () => console.log(`Pocket Full of Help demo running on port ${PORT}`))
