// Every lead (contact form or chatbot) saved on the server with all submitted
// fields, so the admin page has the full record even if Google Sheets is down.
// One JSON document per line; status changes rewrite the file.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR } = require('./visits');

const LEADS_FILE = path.join(DATA_DIR, 'leads.jsonl');
const STATUSES = ['new', 'contacted', 'booked', 'closed'];

let queue = Promise.resolve();
// Serialize writes so an append and a status rewrite can't interleave.
const serial = fn => (queue = queue.then(fn, fn));

async function readAll() {
  let text;
  try {
    text = await fs.promises.readFile(LEADS_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch { /* skip partial line */ }
  }
  return out;
}

function addLead(lead) {
  return serial(async () => {
    const record = { id: crypto.randomUUID(), createdAt: new Date().toISOString(), status: 'new', ...lead };
    await fs.promises.appendFile(LEADS_FILE, JSON.stringify(record) + '\n');
    return record;
  });
}

async function listLeads() {
  return (await readAll()).reverse(); // newest first
}

function updateLead(id, { status, adminNote }, user) {
  return serial(async () => {
    const all = await readAll();
    const lead = all.find(l => l.id === id);
    if (!lead) return null;
    if (status !== undefined) {
      if (!STATUSES.includes(status)) throw new Error('Invalid status');
      lead.status = status;
    }
    if (adminNote !== undefined) lead.adminNote = String(adminNote).slice(0, 2000);
    lead.updatedAt = new Date().toISOString();
    lead.updatedBy = user;
    const tmp = LEADS_FILE + '.tmp';
    await fs.promises.writeFile(tmp, all.map(l => JSON.stringify(l)).join('\n') + '\n');
    await fs.promises.rename(tmp, LEADS_FILE);
    return lead;
  });
}

module.exports = { addLead, listLeads, updateLead, STATUSES };
