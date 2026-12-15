// Visitor log for the admin page: one JSON line per page view, with the visitor's
// IP resolved to a city/region/country.
//
// Storage is a plain file in DATA_DIR so it works on Hostinger (folder outside the app) or Railway (Volume)
// and moves to Hostinger unchanged. Without a persistent volume the log resets on deploy.
const fs = require('fs');
const path = require('path');

const os = require('os');

const APP_DIR = path.resolve(__dirname, '..');
const FALLBACK_DIR = path.join(APP_DIR, 'data');
// Stray quotes can sneak in when variables are imported from a .env file.
const clean = v => (v || '').trim().replace(/^["']|["']$/g, '');
const insideApp = dir => { const rel = path.relative(APP_DIR, path.resolve(dir)); return !rel.startsWith('..') && !path.isAbsolute(rel); };

// Where to keep leads, settings and the visitor log, in order of preference:
//   1. DATA_DIR (or a Railway volume)
//   2. <home folder>/pfh-data, if the home folder is outside the app folder
//   3. <app>/data — works, but is wiped on every redeploy (admin shows a warning)
// A wrong DATA_DIR must never take the whole site down.
function resolveDataDir() {
  const tried = [];
  const candidates = [
    { dir: clean(process.env.DATA_DIR) || clean(process.env.RAILWAY_VOLUME_MOUNT_PATH), source: 'DATA_DIR' },
    { dir: path.join(os.homedir(), 'pfh-data'), source: 'home folder' }
  ];
  for (const c of candidates) {
    if (!c.dir) continue;
    if (insideApp(c.dir)) { tried.push({ ...c, error: 'inside the app folder (wiped on deploy)' }); continue; }
    try {
      fs.mkdirSync(c.dir, { recursive: true });
      fs.accessSync(c.dir, fs.constants.W_OK);
      return { dir: c.dir, source: c.source, persistent: true, tried };
    } catch (err) {
      tried.push({ ...c, error: err.code || err.message });
      console.error(`Data folder ${c.dir} (${c.source}) is not usable: ${err.code || err.message}`);
    }
  }
  fs.mkdirSync(FALLBACK_DIR, { recursive: true });
  return { dir: FALLBACK_DIR, source: 'app folder', persistent: false, tried };
}

const STORAGE = resolveDataDir();
const { dir: DATA_DIR, persistent: PERSISTENT_STORAGE } = STORAGE;
console.log(`Data folder: ${DATA_DIR} (${STORAGE.source}${PERSISTENT_STORAGE ? '' : ', NOT persistent'})`);
// Shown to the admin login so a wrong path can be fixed without server logs.
const STORAGE_INFO = { using: DATA_DIR, source: STORAGE.source, persistent: PERSISTENT_STORAGE, tried: STORAGE.tried, appDir: APP_DIR, homeDir: os.homedir() };
const VISITS_FILE = path.join(DATA_DIR, 'visits.jsonl');
const RETENTION_DAYS = Number(process.env.VISIT_RETENTION_DAYS) || 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const BOT_RE = /bot|crawl|spider|slurp|facebookexternalhit|preview|monitor|lighthouse|headless|curl|wget|python|axios|node-fetch|go-http/i;

// ---------- IP -> location ----------

const geoCache = new Map();
const GEO_CACHE_MAX = 5000;

function isPrivateIp(ip) {
  return !ip || ip === '::1' || ip.startsWith('127.') || ip.startsWith('10.') ||
    ip.startsWith('192.168.') || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ||
    /^f[cd]/i.test(ip) || ip.startsWith('fe80');
}

async function lookupIp(ip) {
  if (isPrivateIp(ip)) return { city: '', region: '', country: 'Private network' };
  if (geoCache.has(ip)) return geoCache.get(ip);

  let geo = { city: '', region: '', country: '' };
  try {
    if (process.env.IPINFO_TOKEN) {
      const res = await fetch(`https://ipinfo.io/${encodeURIComponent(ip)}/json?token=${process.env.IPINFO_TOKEN}`,
        { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const d = await res.json();
        geo = { city: d.city || '', region: d.region || '', country: d.country || '' };
      }
    } else {
      // ip-api.com free tier: HTTP only, 45 requests/min, non-commercial use per their terms.
      const res = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city`,
        { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const d = await res.json();
        if (d.status === 'success') geo = { city: d.city || '', region: d.regionName || '', country: d.country || '' };
      }
    }
  } catch (err) {
    console.warn('IP lookup failed:', err.message);
    return geo; // don't cache failures, so the next visit retries
  }

  if (geoCache.size >= GEO_CACHE_MAX) geoCache.delete(geoCache.keys().next().value);
  geoCache.set(ip, geo);
  return geo;
}

// ---------- recording ----------

// Express middleware: logs each HTML page view once the response is sent.
function visitLogger(req, res, next) {
  if (req.method !== 'GET') return next();
  // Only page URLs (no file extension); skips /favicon.ico, /wp-login.php probes, etc.
  if (/\.[a-z0-9]+$/i.test(req.path)) return next();
  res.on('finish', () => {
    const type = res.get('Content-Type') || '';
    if (!type.startsWith('text/html')) return;
    const ua = req.get('User-Agent') || '';
    if (BOT_RE.test(ua)) return;
    recordVisit({
      ip: req.ip,
      path: req.originalUrl.slice(0, 300),
      status: res.statusCode,
      referrer: (req.get('Referer') || '').slice(0, 300),
      userAgent: ua.slice(0, 300)
    }).catch(err => console.error('Visit log error:', err));
  });
  next();
}

async function recordVisit(visit) {
  const geo = await lookupIp(visit.ip);
  const entry = { time: new Date().toISOString(), ...visit, ...geo };
  await fs.promises.appendFile(VISITS_FILE, JSON.stringify(entry) + '\n');
}

// ---------- reading / retention ----------

async function readAllVisits() {
  let text;
  try {
    text = await fs.promises.readFile(VISITS_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip a partially written line */ }
  }
  return out;
}

async function readVisits({ days = 30 } = {}) {
  const since = Date.now() - days * DAY_MS;
  const visits = (await readAllVisits()).filter(v => Date.parse(v.time) >= since);
  return visits.reverse(); // newest first
}

async function pruneVisits() {
  const cutoff = Date.now() - RETENTION_DAYS * DAY_MS;
  const all = await readAllVisits();
  const kept = all.filter(v => Date.parse(v.time) >= cutoff);
  if (kept.length === all.length) return;
  const tmp = VISITS_FILE + '.tmp';
  await fs.promises.writeFile(tmp, kept.map(v => JSON.stringify(v)).join('\n') + (kept.length ? '\n' : ''));
  await fs.promises.rename(tmp, VISITS_FILE);
}

pruneVisits().catch(err => console.error('Visit prune error:', err));
setInterval(() => pruneVisits().catch(err => console.error('Visit prune error:', err)), DAY_MS).unref();

module.exports = { visitLogger, readVisits, DATA_DIR, PERSISTENT_STORAGE, STORAGE_INFO };
