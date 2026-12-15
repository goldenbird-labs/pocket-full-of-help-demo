// Site settings edited from the admin page (rates, contact details, SEO, tracking).
// Defaults live in content/defaults.json; saved changes go to DATA_DIR/settings.json,
// and every save is appended to settings-history.jsonl so a change can be undone by hand.
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./visits');

const DEFAULTS = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'content', 'defaults.json'), 'utf8'));
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const HISTORY_FILE = path.join(DATA_DIR, 'settings-history.jsonl');

// Which role may edit which section.
const SECTION_ROLES = {
  business: ['admin', 'owner'],
  rates: ['admin', 'owner'],
  childcare: ['admin', 'owner'],
  recognition: ['admin', 'owner'],
  seo: ['admin', 'seo'],
  tracking: ['admin', 'seo'],
  redirects: ['admin', 'seo']
};

let current = load();

function load() {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not read settings.json, using defaults:', err.message);
  }
  const merged = structuredClone(DEFAULTS);
  for (const key of Object.keys(SECTION_ROLES)) {
    if (saved[key] === undefined) continue;
    // keep defaults for fields added after the settings were saved
    merged[key] = (merged[key] && typeof merged[key] === 'object' && !Array.isArray(merged[key]))
      ? { ...merged[key], ...saved[key] } : saved[key];
  }
  return merged;
}

function getSettings() {
  return current;
}

// ---------- validation ----------

class ValidationError extends Error {}

function str(v, field, max = 200, { required = false } = {}) {
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw new ValidationError(`${field} must be text`);
  v = v.trim();
  if (required && !v) throw new ValidationError(`${field} is required`);
  if (v.length > max) throw new ValidationError(`${field} is too long (max ${max} characters)`);
  return v;
}

function num(v, field, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new ValidationError(`${field} must be a number between ${min} and ${max}`);
  return Math.round(n * 100) / 100;
}

function phone(v, field) {
  const s = str(v, field, 30, { required: true });
  if (s.replace(/\D/g, '').length < 10) throw new ValidationError(`${field} needs a full 10-digit number`);
  return s;
}

function range(v, field) {
  if (!v || typeof v !== 'object') throw new ValidationError(`${field} is missing`);
  const min = num(v.min, `${field} (from)`, 0, 10000);
  const max = num(v.max, `${field} (to)`, 0, 10000);
  if (max < min) throw new ValidationError(`${field}: "to" must be at least "from"`);
  return { min, max };
}

const VALIDATORS = {
  business: d => ({
    phone: phone(d.phone, 'Phone'),
    whatsapp: phone(d.whatsapp, 'WhatsApp'),
    email: (() => {
      const e = str(d.email, 'Email', 120, { required: true });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new ValidationError('Email address looks invalid');
      return e;
    })(),
    hours: str(d.hours, 'Hours', 100, { required: true }),
    hoursShort: str(d.hoursShort, 'Short hours', 40, { required: true }),
    emergency: Boolean(d.emergency),
    serviceAreas: str(d.serviceAreas, 'Service areas', 300, { required: true })
  }),
  rates: d => ({
    childcareOne: range(d.childcareOne, 'Childcare, 1 child'),
    childcareTwo: range(d.childcareTwo, 'Childcare, 2 children'),
    errands: range(d.errands, 'Errand running'),
    tax: range(d.tax, 'Tax preparation')
  }),
  childcare: d => ({
    maxHours: num(d.maxHours, 'Maximum hours per day', 1, 24),
    dropoff: Boolean(d.dropoff),
    dropoffNote: str(d.dropoffNote, 'Drop-off & pick-up details', 200),
    ages: str(d.ages, 'Ages', 80)
  }),
  recognition: d => {
    const url = str(d.url, 'Feature link', 500, { required: true });
    if (!/^https:\/\//i.test(url)) throw new ValidationError('Feature link must start with https://');
    return { url };
  },
  seo: d => {
    const pages = {};
    for (const [slug, p] of Object.entries((d && d.pages) || {})) {
      if (!/^\/[a-z0-9-]*$/.test(slug)) throw new ValidationError(`Unknown page ${slug}`);
      const title = str(p.title, `Title for ${slug}`, 120);
      const description = str(p.description, `Description for ${slug}`, 320);
      if (title || description) pages[slug] = { title, description };
    }
    return { pages };
  },
  tracking: d => {
    const gtmId = str(d.gtmId, 'GTM container ID', 20);
    if (gtmId && !/^GTM-[A-Z0-9]+$/.test(gtmId)) throw new ValidationError('GTM container ID should look like GTM-XXXXXXX');
    const clarityId = str(d.clarityId, 'Clarity project ID', 20);
    if (clarityId && !/^[a-z0-9]+$/i.test(clarityId)) throw new ValidationError('Clarity project ID should be letters and numbers only');
    const googleVerification = str(d.googleVerification, 'Google verification code', 100);
    if (googleVerification && !/^[A-Za-z0-9_-]+$/.test(googleVerification)) throw new ValidationError('Google verification code should be just the code, not the whole meta tag');
    return {
      gtmId, clarityId, googleVerification,
      headHtml: str(d.headHtml, 'Extra <head> code', 20000),
      bodyHtml: str(d.bodyHtml, 'Extra <body> code', 20000)
    };
  },
  redirects: d => {
    if (!Array.isArray(d)) throw new ValidationError('Redirects must be a list');
    if (d.length > 200) throw new ValidationError('Too many redirects (max 200)');
    const seen = new Set();
    return d.map((r, i) => {
      const from = str(r.from, `Redirect ${i + 1} "from"`, 300, { required: true });
      const to = str(r.to, `Redirect ${i + 1} "to"`, 500, { required: true });
      if (!from.startsWith('/') || from.startsWith('//')) throw new ValidationError(`Redirect ${i + 1}: "from" must be a path like /old-page`);
      if (/^\/(admin|api)(\/|$)/.test(from)) throw new ValidationError(`Redirect ${i + 1}: /admin and /api can't be redirected`);
      if (!(to.startsWith('/') && !to.startsWith('//')) && !/^https:\/\//i.test(to)) throw new ValidationError(`Redirect ${i + 1}: "to" must be a path like /new-page or an https:// link`);
      if (from === to) throw new ValidationError(`Redirect ${i + 1} points to itself`);
      if (seen.has(from)) throw new ValidationError(`Redirect ${i + 1}: ${from} is listed twice`);
      seen.add(from);
      return { from, to };
    });
  }
};

function canEdit(role, section) {
  return (SECTION_ROLES[section] || []).includes(role);
}

async function updateSection(section, data, user) {
  if (!VALIDATORS[section]) throw new ValidationError('Unknown settings section');
  const clean = VALIDATORS[section](data);
  const next = { ...current, [section]: clean };
  const saved = {};
  for (const key of Object.keys(SECTION_ROLES)) saved[key] = next[key];

  const tmp = SETTINGS_FILE + '.tmp';
  await fs.promises.writeFile(tmp, JSON.stringify(saved, null, 2));
  await fs.promises.rename(tmp, SETTINGS_FILE);
  await fs.promises.appendFile(HISTORY_FILE, JSON.stringify({
    time: new Date().toISOString(), user, section, before: current[section], after: clean
  }) + '\n');
  current = next;
  return clean;
}

// ---------- values for templates and the chatbot ----------

const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const money = n => '$' + (Number.isInteger(n) ? n : n.toFixed(2));
const dash = r => r.min === r.max ? money(r.min) : `${money(r.min)}–${money(r.max)}`;
const words = r => r.min === r.max ? money(r.min) : `${money(r.min)} to ${money(r.max)}`;

function templateContext(s = current) {
  const digits = p => p.replace(/\D/g, '');
  const intl = p => { const d = digits(p); return d.length === 10 ? '1' + d : d; };
  const r = s.rates;
  return {
    business: { ...s.business, phoneDigits: digits(s.business.phone), whatsappDigits: intl(s.business.whatsapp) },
    rates: {
      childcareOne: dash(r.childcareOne), childcareOneTo: words(r.childcareOne),
      childcareTwo: dash(r.childcareTwo), childcareTwoTo: words(r.childcareTwo),
      errands: dash(r.errands), errandsTo: words(r.errands),
      tax: dash(r.tax), taxTo: words(r.tax)
    },
    childcare: {
      ...s.childcare,
      maxHoursWord: WORDS[s.childcare.maxHours] || String(s.childcare.maxHours)
    },
    recognition: s.recognition,
    tracking: s.tracking
  };
}

// Plain-text facts for the chatbot; these override knowledge_base.md where they differ.
function chatFacts(s = current) {
  const c = templateContext(s);
  return [
    `Phone (call or text): ${c.business.phone}`,
    `WhatsApp: ${c.business.whatsapp}`,
    `Email: ${c.business.email}`,
    `Hours: ${c.business.hours}${c.business.emergency ? ' (also available for emergencies)' : ''}`,
    `Service areas: ${c.business.serviceAreas}, and nearby Eastern Alabama communities`,
    `Childcare rates: ${c.rates.childcareOne} per hour for 1 child, ${c.rates.childcareTwo} per hour for 2 children`,
    `Childcare: in-home, up to ${c.childcare.maxHours} hours per day${c.childcare.ages ? `, ages: ${c.childcare.ages}` : ''}`,
    `Drop-off and pick-up services: ${c.childcare.dropoff ? 'offered' + (c.childcare.dropoffNote ? ` (${c.childcare.dropoffNote})` : '') : 'not offered (care is in the family\'s home only)'}`,
    `Errand running: ${c.rates.errands} per hour`,
    `Tax preparation (W-2 only): ${c.rates.tax}`
  ].join('\n');
}

module.exports = { getSettings, updateSection, canEdit, templateContext, chatFacts, ValidationError, DEFAULTS, SECTION_ROLES };
