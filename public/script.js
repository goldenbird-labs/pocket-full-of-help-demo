// ===== NAV SCROLL =====
const nav = document.getElementById('nav');
window.addEventListener('scroll', () => {
  nav.classList.toggle('scrolled', window.scrollY > 20);
});

// ===== HAMBURGER =====
const hamburger = document.getElementById('hamburger');
const mobileMenu = document.getElementById('mobileMenu');
hamburger.addEventListener('click', () => {
  const isOpen = mobileMenu.classList.toggle('open');
  hamburger.setAttribute('aria-expanded', isOpen);
  hamburger.setAttribute('aria-label', isOpen ? 'Close navigation menu' : 'Open navigation menu');
});
mobileMenu.querySelectorAll('a').forEach(a =>
  a.addEventListener('click', () => {
    mobileMenu.classList.remove('open');
    hamburger.setAttribute('aria-expanded', 'false');
    hamburger.setAttribute('aria-label', 'Open navigation menu');
  })
);

// ===== NAV DROPDOWNS (Services / Areas) =====
// Hover/focus opens them on desktop (CSS); click/tap toggles for touch screens.
const dropdowns = document.querySelectorAll('.nav-dropdown');
function closeDropdowns(except) {
  dropdowns.forEach(d => {
    if (d === except) return;
    d.classList.remove('open');
    d.querySelector('.nav-dropdown-toggle').setAttribute('aria-expanded', 'false');
  });
}
dropdowns.forEach(d => {
  const btn = d.querySelector('.nav-dropdown-toggle');
  // Moving the pointer onto a menu closes any other menu that was clicked open.
  d.addEventListener('mouseenter', () => {
    closeDropdowns(d);
    const active = document.activeElement;
    if (active && active !== btn && active.closest('.nav-dropdown') && !d.contains(active)) active.blur();
  });
  // Leaving a menu that was opened by click closes it too.
  d.addEventListener('mouseleave', () => {
    if (d.classList.contains('open')) { d.classList.remove('open'); btn.setAttribute('aria-expanded', 'false'); }
  });
  btn.addEventListener('click', e => {
    e.stopPropagation();
    const open = !d.classList.contains('open');
    closeDropdowns(d);
    d.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', open);
  });
});
document.addEventListener('click', () => closeDropdowns());
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const open = document.querySelector('.nav-dropdown.open');
  closeDropdowns();
  if (open) open.querySelector('.nav-dropdown-toggle').focus();
});

// ===== CONTACT FORM (homepage only) =====
document.getElementById('contactForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true;
  btn.textContent = 'Sending...';

  try {
    const res = await fetch('/api/lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        firstName: form.firstName.value,
        lastName: form.lastName.value,
        email: form.email.value,
        phone: form.phone.value,
        message: form.message.value
      })
    });

    if (!res.ok) throw new Error('Request failed');

    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: 'contact_form_submit' });
    window.location.href = '/thank-you';
  } catch (err) {
    console.error('Lead form error:', err);
    btn.textContent = 'Error — Please Call Tina';
    btn.style.background = '#DC2626';
    setTimeout(() => {
      btn.textContent = 'Send Message';
      btn.style.background = '';
      btn.disabled = false;
    }, 3000);
  }
});

// ===== CHATBOT =====
const chatbot = document.getElementById('chatbot');
const launcher = document.getElementById('chatLauncher');
const closeBtn = document.getElementById('chatbotClose');
const messagesEl = document.getElementById('chatMessages');
const inputEl = document.getElementById('chatInput');
const sendBtn = document.getElementById('chatSend');

// Conversation history for GPT (maintains context)
const conversationHistory = [];

// Open/close: the "Ask Tina" bubble toggles, the Close button, Escape, or a tap
// outside the chat window all close it.
const launcherIcon = launcher.querySelector('.chat-launcher-icon');
const launcherLabel = launcher.querySelector('.chat-launcher-label');
function setChatOpen(open) {
  chatbot.classList.toggle('open', open);
  launcher.classList.toggle('is-open', open);
  launcher.setAttribute('aria-expanded', open);
  launcherIcon.textContent = open ? '✕' : '💬';
  launcherLabel.textContent = open ? 'Close chat' : 'Ask Tina';
  if (open) inputEl.focus();
}
launcher.setAttribute('role', 'button');
launcher.setAttribute('tabindex', '0');
launcher.setAttribute('aria-controls', 'chatbot');
launcher.setAttribute('aria-expanded', 'false');
launcher.addEventListener('click', e => { e.stopPropagation(); setChatOpen(!chatbot.classList.contains('open')); });
launcher.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); launcher.click(); } });
closeBtn.addEventListener('click', () => { setChatOpen(false); launcher.focus(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && chatbot.classList.contains('open')) { setChatOpen(false); launcher.focus(); } });
document.addEventListener('click', e => {
  // e.target.isConnected: suggestion chips remove themselves when clicked; don't treat that as "outside"
  if (chatbot.classList.contains('open') && e.target.isConnected && !chatbot.contains(e.target)) setChatOpen(false);
});

function addMessage(text, sender) {
  const div = document.createElement('div');
  div.className = `msg ${sender}`;
  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  bubble.innerHTML = formatText(text);
  div.appendChild(bubble);
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function formatText(text) {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/\n/g, '<br/>');
}

function showTyping() {
  const div = document.createElement('div');
  div.className = 'msg bot';
  div.id = 'typing';
  div.innerHTML = '<div class="msg-bubble"><div class="typing-indicator"><span></span><span></span><span></span></div></div>';
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function removeTyping() {
  const t = document.getElementById('typing');
  if (t) t.remove();
}

async function sendToGPT(userMessage) {
  conversationHistory.push({ role: 'user', content: userMessage });

  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: conversationHistory })
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `API error ${response.status}`);
  }

  const data = await response.json();
  conversationHistory.push({ role: 'assistant', content: data.reply });
  if (data.leadCaptured) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event: 'chat_lead' });
  }
  return data.reply;
}

async function handleSend() {
  const text = inputEl.value.trim();
  if (!text) return;

  // Remove suggestion chips after first real interaction
  const sugg = messagesEl.querySelector('.msg-suggestions');
  if (sugg) sugg.remove();

  addMessage(text, 'user');
  inputEl.value = '';
  inputEl.disabled = true;
  sendBtn.disabled = true;
  showTyping();

  try {
    const reply = await sendToGPT(text);
    removeTyping();
    addMessage(reply, 'bot');
  } catch (err) {
    removeTyping();
    addMessage(`Sorry, I ran into an issue connecting right now. Please reach out to Tina directly at **256-530-9221** or **contactpocketfullofhelp@gmail.com** — she'd love to help! 😊`, 'bot');
    console.error('Chat error:', err);
  } finally {
    inputEl.disabled = false;
    sendBtn.disabled = false;
    inputEl.focus();
  }
}

sendBtn.addEventListener('click', handleSend);
inputEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) handleSend(); });

function askSuggestion(text) {
  inputEl.value = text;
  handleSend();
}
