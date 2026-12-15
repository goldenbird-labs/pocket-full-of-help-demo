// Renders the HTML pages in public/ with values from the admin settings.
//
// Template syntax (used directly in the .html files):
//   {{business.phone}}                     -> value, HTML-escaped
//   {{#if childcare.dropoff}} ... {{/if}}   -> kept only when the value is truthy
//   {{#unless childcare.dropoff}} ... {{/unless}}
// SEO overrides from the admin replace each page's <title>, meta description and
// Open Graph title/description; extra head/body code is injected for tracking tags.
const fs = require('fs');
const path = require('path');
const { getSettings, templateContext } = require('./settings');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const templates = new Map();
for (const file of fs.readdirSync(PUBLIC_DIR)) {
  if (file.endsWith('.html')) {
    templates.set(file.slice(0, -5), fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8'));
  }
}

// The host caches static files in browsers for days, so CSS/JS URLs carry a
// version ({{assetVersion}}) that changes whenever those files change.
const ASSET_VERSION = require('crypto').createHash('sha256')
  .update(fs.readFileSync(path.join(PUBLIC_DIR, 'style.css')))
  .update(fs.readFileSync(path.join(PUBLIC_DIR, 'script.js')))
  .digest('hex').slice(0, 10);

const escapeHtml = v => String(v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function lookup(ctx, key) {
  return key.split('.').reduce((o, k) => (o == null ? undefined : o[k]), ctx);
}

function fill(html, ctx) {
  html = html.replace(/\{\{#if ([\w.]+)\}\}([\s\S]*?)\{\{\/if\}\}/g, (_, k, body) => (lookup(ctx, k) ? body : ''));
  html = html.replace(/\{\{#unless ([\w.]+)\}\}([\s\S]*?)\{\{\/unless\}\}/g, (_, k, body) => (lookup(ctx, k) ? '' : body));
  return html.replace(/\{\{([\w.]+)\}\}/g, (m, k) => {
    const v = lookup(ctx, k);
    if (v === undefined) {
      console.warn('Unknown template value:', k);
      return '';
    }
    return escapeHtml(v);
  });
}

function applySeo(html, override) {
  if (!override) return html;
  if (override.title) {
    const t = escapeHtml(override.title);
    html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${t}</title>`)
      .replace(/(<meta property="og:title" content=")[^"]*(")/, `$1${t}$2`);
  }
  if (override.description) {
    const d = escapeHtml(override.description);
    html = html.replace(/(<meta name="description" content=")[^"]*(")/, `$1${d}$2`)
      .replace(/(<meta property="og:description" content=")[^"]*(")/, `$1${d}$2`);
  }
  return html;
}

function slugFor(name) {
  return name === 'index' ? '/' : '/' + name;
}

function hasPage(name) {
  return templates.has(name);
}

function renderPage(name) {
  const settings = getSettings();
  let html = fill(templates.get(name), { ...templateContext(settings), assetVersion: ASSET_VERSION });
  html = applySeo(html, settings.seo.pages[slugFor(name)]);
  // Extra tracking code from the SEO team (already restricted to admin/seo roles).
  if (settings.tracking.headHtml) html = html.replace('</head>', settings.tracking.headHtml + '\n</head>');
  if (settings.tracking.bodyHtml) html = html.replace('</body>', settings.tracking.bodyHtml + '\n</body>');
  return html;
}

// Default title/description per indexable page, for the SEO screen in the admin.
function seoPages() {
  const out = [];
  for (const [name, tpl] of templates) {
    if (name === '404' || name === 'thank-you') continue;
    const title = (tpl.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const description = (tpl.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
    const decode = s => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    out.push({ slug: slugFor(name), defaultTitle: decode(title), defaultDescription: decode(description) });
  }
  return out.sort((a, b) => (a.slug === '/' ? -1 : b.slug === '/' ? 1 : a.slug.localeCompare(b.slug)));
}

module.exports = { renderPage, hasPage, seoPages, fill };
