require('dotenv').config()

const express = require('express')
const path = require('path')
const { getChatReply } = require('./lib/chat')
const { captureLead } = require('./lib/leads')
const { rateLimit } = require('./lib/rateLimit')
const { visitLogger, readVisits, PERSISTENT_STORAGE, STORAGE_INFO } = require('./lib/visits')
const { listLeads, updateLead, STATUSES } = require('./lib/leadStore')
const { getSettings, updateSection, canEdit, ValidationError, SECTION_ROLES } = require('./lib/settings')
const { renderPage, hasPage, seoPages } = require('./lib/render')
const auth = require('./lib/auth')

const PUBLIC_DIR = path.join(__dirname, 'public')
const ADMIN_DIR = path.join(__dirname, 'admin')

// The bare domain is 301-redirected here so search engines see one canonical site.
const CANONICAL_HOST = process.env.CANONICAL_HOST || 'www.pocketfullofhelp.com'
const BARE_HOST = CANONICAL_HOST.replace(/^www\./, '')

const app = express()

// The host (Hostinger/Railway) sits behind one proxy; this makes req.ip the visitor's real IP for rate
// limiting and the visitor log. Override with TRUST_PROXY if visitor IPs look wrong.
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) : 1)

app.use((req, res, next) => {
  const host = (req.headers.host || '').split(':')[0].toLowerCase()
  // Only when the canonical host is the www form; otherwise this would redirect to itself.
  if (BARE_HOST !== CANONICAL_HOST && host === BARE_HOST) {
    return res.redirect(301, `https://${CANONICAL_HOST}${req.originalUrl}`)
  }
  next()
})

app.use(express.json({ limit: '100kb' }))

// ===================== ADMIN =====================

const adminPage = file => (req, res) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'X-Frame-Options': 'DENY' })
  res.sendFile(path.join(ADMIN_DIR, file))
}

app.get('/admin/login', auth.adminEnabled, adminPage('login.html'))

app.post('/admin/login', auth.adminEnabled, rateLimit({ windowMs: 15 * 60 * 1000, max: 10, failuresOnly: true, message: 'Too many wrong passwords. Please wait 15 minutes and try again.' }), (req, res) => {
  const { user, password } = req.body || {}
  const account = typeof user === 'string' && typeof password === 'string'
    ? auth.checkLogin(user.trim().toLowerCase(), password) : null
  if (!account) return res.status(401).json({ error: 'Wrong username or password.' })
  auth.issueCookie(res, req, account)
  res.json({ ok: true })
})

app.post('/admin/logout', (req, res) => {
  auth.clearCookie(res)
  res.json({ ok: true })
})

app.get('/admin', auth.adminEnabled, (req, res, next) => {
  if (!auth.readSession(req)) return res.redirect('/admin/login')
  next()
}, adminPage('index.html'))

const ANY = ['admin', 'owner', 'seo']
const LEADS = ['admin', 'owner']

app.get('/admin/api/me', auth.requireRole(...ANY), (req, res) => {
  res.json({
    ...req.session,
    canEdit: Object.fromEntries(Object.keys(SECTION_ROLES).map(s => [s, canEdit(req.session.role, s)])),
    canSeeLeads: LEADS.includes(req.session.role),
    persistentStorage: PERSISTENT_STORAGE,
    ...(req.session.role === 'admin' ? { storage: STORAGE_INFO } : {})
  })
})

app.get('/admin/api/visits', auth.requireRole(...ANY), async (req, res) => {
  try {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365)
    res.json({ visits: await readVisits({ days }) })
  } catch (err) {
    console.error('Admin visits error:', err)
    res.status(500).json({ error: 'Could not read visitor log.' })
  }
})

app.get('/admin/api/leads', auth.requireRole(...LEADS), async (req, res) => {
  try {
    res.json({ leads: await listLeads(), statuses: STATUSES })
  } catch (err) {
    console.error('Admin leads error:', err)
    res.status(500).json({ error: 'Could not read leads.' })
  }
})

app.patch('/admin/api/leads/:id', auth.requireRole(...LEADS), async (req, res) => {
  try {
    const lead = await updateLead(req.params.id, req.body || {}, req.session.user)
    if (!lead) return res.status(404).json({ error: 'Lead not found.' })
    res.json({ lead })
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})

// Cells starting with = + - @ are prefixed so spreadsheet apps don't run them as formulas.
const csvCell = v => {
  let s = v == null ? '' : String(v)
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
  return `"${s.replace(/"/g, '""')}"`
}

app.get('/admin/api/leads.csv', auth.requireRole(...LEADS), async (req, res) => {
  const cols = ['createdAt', 'status', 'source', 'name', 'phone', 'email', 'service_interest', 'notes', 'adminNote']
  const rows = (await listLeads()).map(l => cols.map(c => csvCell(l[c])).join(','))
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="pocket-full-of-help-leads.csv"' })
  res.send('﻿' + [cols.join(','), ...rows].join('\r\n'))
})

app.get('/admin/api/settings', auth.requireRole(...ANY), (req, res) => {
  res.json({ settings: getSettings(), seoPages: seoPages() })
})

app.put('/admin/api/settings/:section', auth.requireRole(...ANY), async (req, res) => {
  const { section } = req.params
  if (!canEdit(req.session.role, section)) return res.status(403).json({ error: 'Your account cannot edit this section.' })
  try {
    const saved = await updateSection(section, req.body, req.session.user)
    console.log(`Settings "${section}" updated by ${req.session.user}`)
    res.json({ saved })
  } catch (err) {
    if (err instanceof ValidationError) return res.status(400).json({ error: err.message })
    console.error('Settings save error:', err)
    res.status(500).json({ error: 'Could not save. Please try again.' })
  }
})

// ===================== PUBLIC API =====================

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
    const clip = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '')

    await captureLead({
      name: `${clip(firstName, 80)} ${clip(lastName, 80)}`.trim(),
      email: clip(email, 200),
      phone: clip(phone, 40),
      notes: clip(message, 4000),
      source: 'contact_form'
    })

    res.json({ success: true })
  } catch (err) {
    console.error('Lead error:', err)
    res.status(500).json({ error: 'Something went wrong. Please try again.' })
  }
})

// ===================== PUBLIC SITE =====================

// Redirects managed by the SEO team in the admin page.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next()
  const hit = getSettings().redirects.find(r => r.from === req.path)
  if (hit) return res.redirect(301, hit.to)
  next()
})

// One URL per page: /page.html -> /page and /index.html -> /, so search engines
// don't see duplicates.
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next()
  const query = req.originalUrl.slice(req.path.length)
  if (req.path === '/index.html') return res.redirect(301, '/' + query)
  if (req.path.endsWith('.html')) return res.redirect(301, req.path.slice(0, -5) + query)
  next()
})

app.get('/favicon.ico', (req, res) => res.type('png').sendFile(path.join(PUBLIC_DIR, 'favicon.png'), { maxAge: '7d' }))

app.use(visitLogger)

// HTML pages are rendered with the current settings (rates, contact info, SEO tags).
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next()
  const name = req.path === '/' ? 'index' : req.path.slice(1)
  if (name === '404' || !/^[a-z0-9-]+$/.test(name) || !hasPage(name)) return next()
  res.set('Cache-Control', 'no-cache')
  res.type('html').send(renderPage(name))
})

express.static.mime.define({ 'image/avif': ['avif'], 'image/webp': ['webp'] })
app.use(express.static(PUBLIC_DIR, { index: false }))

app.use((req, res) => {
  res.status(404).type('html').send(renderPage('404'))
})

const PORT = process.env.PORT || 3000
app.listen(PORT, () => console.log(`Pocket Full of Help demo running on port ${PORT}`))
