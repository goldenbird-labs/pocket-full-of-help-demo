const { appendLeadToSheet } = require('./sheets');
const { sendPushoverNotification } = require('./pushover');
const { addLead } = require('./leadStore');

// Saves the lead on the server (shown in the admin page), copies it to the Google
// Sheet and sends a Pushover alert. Throws unless at least one of the three worked,
// so callers never tell a visitor "sent" when Tina would never see the lead.
async function captureLead(lead) {
  const timestamp = new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' });
  const enriched = { ...lead, timestamp };

  const sourceLabel = lead.source === 'chat' ? 'Chatbot' : 'Contact Form';
  const lines = [
    `Name: ${lead.name || '-'}`,
    `Phone: ${lead.phone || '-'}`,
    `Email: ${lead.email || '-'}`,
    lead.service_interest ? `Interested in: ${lead.service_interest}` : null,
    lead.notes ? `Notes: ${lead.notes}` : null
  ].filter(Boolean);

  const [stored, sheet, push] = await Promise.allSettled([
    addLead(lead),
    appendLeadToSheet(enriched),
    sendPushoverNotification({
      title: `New Lead via ${sourceLabel}`,
      message: lines.join('\n')
    })
  ]);

  if (stored.status === 'rejected') console.error('Lead store error:', stored.reason);
  if (sheet.status === 'rejected') console.error('Google Sheets lead error:', sheet.reason);
  if (push.status === 'rejected') console.error('Pushover lead error:', push.reason);

  const delivered = stored.status === 'fulfilled' ||
                    (sheet.status === 'fulfilled' && sheet.value === true) ||
                    (push.status === 'fulfilled' && push.value === true);
  if (!delivered) {
    console.error('LEAD NOT DELIVERED:', JSON.stringify(enriched));
    throw new Error('Lead could not be saved or delivered');
  }
}

module.exports = { captureLead };
