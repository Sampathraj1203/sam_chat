// sam_chat — frontend app logic (vanilla JS, no build step)

const TOKEN_KEY = 'sam_chat_token';
const THEME_KEY = 'sam_chat_theme';
const AVATAR_COLORS = ['#128C7E', '#E17055', '#6C5CE7', '#0984E3', '#D63031', '#00B894', '#E84393', '#F39C12'];
const EMOJIS = ['😀','😁','😂','🤣','😊','😍','😘','😜','🤔','😎','😇','🥳','😢','😭','😡','🤗','😴','🤯','🥺','😅',
  '👍','👎','👏','🙏','💪','🤝','✌️','👋','🤞','👌',
  '❤️','💚','💙','💛','💜','🖤','🧡','💔','💯','✨',
  '🔥','🎉','🎂','🎁','🌟','⭐','☀️','🌙','⚡','🌈',
  '🍕','🍔','🍟','🍩','☕','🍺','🍎','🍫','🎮','⚽',
  '🏆','🚀','✈️','🚗','📱','💻','📷','🎵','💰','⏰',
  '📌','✅','❌','❓','❗'];

const state = {
  token: localStorage.getItem(TOKEN_KEY) || null,
  me: null,
  contacts: [],
  activeContact: null,
  ws: null,
  wsRetryTimer: null,
  pendingAttachment: null,
};

const typingTimers = {};
let typingSendTimer = null;
let toastTimer = null;
let _lastRenderedDate = null;

// ---------------------------------------------------------------- utils --
function $(sel, root = document) { return root.querySelector(sel); }
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([k, v]) => {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('data-')) node.setAttribute(k, v);
    else node[k] = v;
  });
  children.forEach(c => node.appendChild(c));
  return node;
}
function hashCode(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}
function avatarColor(username) { return AVATAR_COLORS[hashCode(username) % AVATAR_COLORS.length]; }
function initials(name) {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || name[0]?.toUpperCase() || '?';
}
function applyAvatarVisual(node, username, displayName, avatarUrl) {
  if (avatarUrl) {
    node.style.backgroundImage = `url('${avatarUrl}')`;
    node.style.backgroundColor = 'transparent';
    node.textContent = '';
  } else {
    node.style.backgroundImage = 'none';
    node.style.background = avatarColor(username);
    node.textContent = initials(displayName);
  }
}
function makeAvatar(username, displayName, avatarUrl) {
  const node = el('span', { class: 'avatar' });
  applyAvatarVisual(node, username, displayName, avatarUrl);
  return node;
}
function setAvatar(elId, username, displayName, avatarUrl) {
  const node = document.getElementById(elId);
  if (!node) return;
  applyAvatarVisual(node, username, displayName, avatarUrl);
}
function formatTime(ts) {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function isSameDay(a, b) { return a.toDateString() === b.toDateString(); }
function dateLabel(ts) {
  const d = new Date(ts * 1000);
  const now = new Date();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (isSameDay(d, now)) return 'Today';
  if (isSameDay(d, yesterday)) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' });
}
function lastSeenLabel(ts, isOnline) {
  if (isOnline) return 'online';
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const now = new Date();
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (isSameDay(d, now)) return `last seen today at ${time}`;
  if (isSameDay(d, yesterday)) return `last seen yesterday at ${time}`;
  return `last seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
}
function bytesToSize(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes, i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}
function showToast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}
function playBeep() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.26);
    osc.onended = () => ctx.close();
  } catch (_) { /* audio not available, ignore */ }
}

// --------------------------------------------------------------- theme ---
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(THEME_KEY, theme);
}
(function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const preferred = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  applyTheme(saved || preferred);
})();
$('#theme-toggle').addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(current === 'dark' ? 'light' : 'dark');
});

// ------------------------------------------------------------------ api --
async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers['Authorization'] = `Bearer ${state.token}`;
  const res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch (_) { /* no body */ }
  if (!res.ok) throw new Error(data?.detail || `Request failed (${res.status})`);
  return data;
}

async function uploadFile(path, file) {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${state.token}` },
    body: fd,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.detail || `Upload failed (${res.status})`);
  return data;
}

// ---------------------------------------------------------------- auth ---
const authScreen = $('#auth-screen');
const appScreen = $('#app-screen');

document.querySelectorAll('.auth-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.auth-tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.auth-form').forEach(f => f.classList.remove('active'));
    tab.classList.add('active');
    $(`#${tab.dataset.tab}-form`).classList.add('active');
  });
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = $('#login-error');
  errorEl.textContent = '';
  try {
    const data = await api('/api/login', {
      method: 'POST',
      body: {
        username: $('#login-username').value,
        password: $('#login-password').value,
      },
    });
    onAuthed(data);
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = $('#register-error');
  errorEl.textContent = '';
  try {
    const data = await api('/api/register', {
      method: 'POST',
      body: {
        display_name: $('#register-name').value,
        username: $('#register-username').value,
        password: $('#register-password').value,
      },
    });
    onAuthed(data);
  } catch (err) {
    errorEl.textContent = err.message;
  }
});

function onAuthed(data) {
  state.token = data.token;
  localStorage.setItem(TOKEN_KEY, data.token);
  state.me = data.user;
  enterApp();
}

$('#logout-btn').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch (_) {}
  localStorage.removeItem(TOKEN_KEY);
  state.token = null;
  state.me = null;
  state.contacts = [];
  state.activeContact = null;
  if (state.ws) { state.ws.onclose = null; state.ws.close(); state.ws = null; }
  clearTimeout(state.wsRetryTimer);
  appScreen.classList.add('hidden');
  authScreen.classList.remove('hidden');
  $('#login-form').reset();
  $('#register-form').reset();
});

// ------------------------------------------------------------- app init --
function enterApp() {
  authScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
  setAvatar('me-avatar', state.me.username, state.me.display_name, state.me.avatar_url);
  $('#me-name').textContent = state.me.display_name;
  connectWS();
  loadContacts();
  if ('Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission();
  }
}

async function loadContacts() {
  try {
    state.contacts = await api('/api/users');
  } catch (err) {
    if (String(err.message).includes('session')) return forceLogout();
    state.contacts = [];
  }
  renderContactList();
}

function forceLogout() {
  localStorage.removeItem(TOKEN_KEY);
  location.reload();
}

// ------------------------------------------------------------ own avatar --
$('#me-avatar-btn').addEventListener('click', () => $('#avatar-input').click());
$('#avatar-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = await uploadFile('/api/me/avatar', file);
    state.me.avatar_url = data.avatar_url;
    setAvatar('me-avatar', state.me.username, state.me.display_name, state.me.avatar_url);
    showToast('Profile photo updated');
  } catch (err) {
    showToast(err.message);
  }
});

// -------------------------------------------------------- contact list --
const contactListEl = $('#contact-list');
$('#contact-search').addEventListener('input', (e) => renderContactList(e.target.value));

function renderContactList(filter = '') {
  const q = filter.trim().toLowerCase();
  contactListEl.innerHTML = '';
  const filtered = state.contacts.filter(c =>
    !q || c.display_name.toLowerCase().includes(q) || c.username.toLowerCase().includes(q)
  );

  if (state.contacts.length === 0) {
    contactListEl.appendChild(el('li', { class: 'empty-list-msg', text: 'No other friends have signed up yet. Share the app link with them!' }));
    return;
  }
  if (filtered.length === 0) {
    contactListEl.appendChild(el('li', { class: 'empty-list-msg', text: 'No matches found.' }));
    return;
  }

  filtered.forEach(c => {
    const isTypingNow = c.typingUntil && c.typingUntil > Date.now();
    const preview = isTypingNow
      ? 'typing…'
      : (c.last_message ? (c.last_message_mine ? `You: ${c.last_message}` : c.last_message) : 'Say hi 👋');
    const time = c.last_message_at ? formatTime(c.last_message_at) : '';

    const row2children = [el('span', { class: 'contact-preview' + (isTypingNow ? ' typing' : ''), text: preview })];
    if (c.unread > 0) row2children.push(el('span', { class: 'unread-badge', text: String(c.unread) }));
    else row2children.push(el('span', { class: 'contact-online-dot' }));

    const item = el('li', {
      class: 'contact-item' + (state.activeContact === c.username ? ' active' : ''),
      'data-online': c.is_online ? '1' : '0',
    }, [
      makeAvatar(c.username, c.display_name, c.avatar_url),
      el('div', { class: 'contact-body' }, [
        el('div', { class: 'contact-row1' }, [
          el('span', { class: 'contact-name', text: c.display_name }),
          el('span', { class: 'contact-time', text: time }),
        ]),
        el('div', { class: 'contact-row2' }, row2children),
      ]),
    ]);
    item.addEventListener('click', () => selectContact(c.username));
    contactListEl.appendChild(item);
  });
}

// ------------------------------------------------------------ chat pane --
const chatEmpty = $('#chat-empty');
const chatActive = $('#chat-active');
const messagesEl = $('#messages');

$('#back-btn').addEventListener('click', () => {
  appScreen.classList.remove('chat-open');
});

async function selectContact(username) {
  state.activeContact = username;
  appScreen.classList.add('chat-open');
  $('#emoji-picker').classList.add('hidden');
  clearPendingAttachment();

  const c = state.contacts.find(c => c.username === username);
  if (c) c.unread = 0;
  setAvatar('chat-avatar', username, c ? c.display_name : username, c ? c.avatar_url : null);
  $('#chat-name').textContent = c ? c.display_name : username;
  const statusEl = $('#chat-status');
  statusEl.classList.remove('typing');
  statusEl.textContent = c ? lastSeenLabel(c.last_seen, c.is_online) : '';

  chatEmpty.classList.add('hidden');
  chatActive.classList.remove('hidden');
  renderContactList($('#contact-search').value);

  messagesEl.innerHTML = '';
  try {
    const msgs = await api(`/api/messages/${encodeURIComponent(username)}`);
    renderMessages(msgs);
  } catch (err) {
    if (String(err.message).includes('session')) return forceLogout();
  }
  $('#composer-input').focus();
}

function renderMessages(msgs) {
  messagesEl.innerHTML = '';
  _lastRenderedDate = null;
  msgs.forEach(m => appendMessage(m));
  scrollMessagesToBottom();
}

const TICK_SENT = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8l4 4L14 3"/></svg>';
const TICK_SEEN = '<svg viewBox="0 0 20 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M1 8l4 4L14 3"/><path d="M6 8l4 4L19 3"/></svg>';
const FILE_ICON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg>';

function appendMessage(m) {
  const d = new Date(m.created_at * 1000);
  if (!_lastRenderedDate || !isSameDay(d, _lastRenderedDate)) {
    messagesEl.appendChild(el('div', { class: 'date-sep', text: dateLabel(m.created_at) }));
  }
  _lastRenderedDate = d;

  const bubble = el('div', { class: 'bubble' });

  if (m.attachment) {
    if (m.attachment.type === 'image') {
      const img = el('img', { class: 'bubble-image', src: m.attachment.url, alt: m.attachment.name || 'photo' });
      img.addEventListener('click', () => window.open(m.attachment.url, '_blank'));
      bubble.appendChild(img);
    } else {
      const link = el('a', { class: 'bubble-file', href: m.attachment.url, target: '_blank', rel: 'noopener' });
      const iconWrap = el('span', { class: 'file-icon' });
      iconWrap.innerHTML = FILE_ICON_SVG;
      const info = el('div', { class: 'bubble-file-info' }, [
        el('span', { class: 'bubble-file-name', text: m.attachment.name || 'File' }),
        el('span', { class: 'bubble-file-size', text: bytesToSize(m.attachment.size || 0) }),
      ]);
      link.appendChild(iconWrap);
      link.appendChild(info);
      bubble.appendChild(link);
    }
  }
  if (m.text) bubble.appendChild(document.createTextNode(m.text));

  const meta = el('span', { class: 'bubble-meta' + (m.mine && m.seen ? ' seen' : '') });
  meta.appendChild(document.createTextNode(formatTime(m.created_at) + ' '));
  if (m.mine) meta.insertAdjacentHTML('beforeend', m.seen ? TICK_SEEN : TICK_SENT);
  bubble.appendChild(meta);

  const row = el('div', { class: 'bubble-row' + (m.mine ? ' mine' : '') }, [bubble]);
  messagesEl.appendChild(row);
}

function scrollMessagesToBottom() {
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

// ------------------------------------------------------------- emoji ui --
function buildEmojiPicker() {
  const panel = $('#emoji-picker');
  EMOJIS.forEach(e => {
    const btn = el('button', { type: 'button', text: e });
    btn.addEventListener('click', () => {
      const input = $('#composer-input');
      input.value += e;
      input.focus();
    });
    panel.appendChild(btn);
  });
}
buildEmojiPicker();

$('#emoji-btn').addEventListener('click', () => {
  $('#emoji-picker').classList.toggle('hidden');
});
document.addEventListener('click', (e) => {
  const picker = $('#emoji-picker');
  const btn = $('#emoji-btn');
  if (picker.classList.contains('hidden')) return;
  if (!picker.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
    picker.classList.add('hidden');
  }
});

// -------------------------------------------------------- attachments ---
$('#attach-btn').addEventListener('click', () => $('#file-input').click());

function showPendingAttachment(file) {
  const thumb = $('#pending-thumb');
  thumb.style.backgroundImage = '';
  thumb.innerHTML = '';
  if (file.type.startsWith('image/')) {
    thumb.style.backgroundImage = `url('${URL.createObjectURL(file)}')`;
  } else {
    thumb.innerHTML = FILE_ICON_SVG;
  }
  $('#pending-name').textContent = file.name;
  $('#pending-sub').textContent = 'Uploading…';
  $('#pending-attachment').classList.remove('hidden');
}

function clearPendingAttachment() {
  state.pendingAttachment = null;
  $('#pending-attachment').classList.add('hidden');
  $('#pending-thumb').style.backgroundImage = '';
  $('#pending-thumb').innerHTML = '';
}

$('#pending-cancel').addEventListener('click', clearPendingAttachment);

$('#file-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  showPendingAttachment(file);
  try {
    const data = await uploadFile('/api/upload', file);
    state.pendingAttachment = data;
    $('#pending-sub').textContent = bytesToSize(data.size);
  } catch (err) {
    showToast(err.message);
    clearPendingAttachment();
  }
});

// ---------------------------------------------------------- composer ui --
$('#composer-input').addEventListener('input', () => {
  if (!state.activeContact || !state.ws || state.ws.readyState !== WebSocket.OPEN) return;
  if (typingSendTimer) return;
  state.ws.send(JSON.stringify({ type: 'typing', to: state.activeContact }));
  typingSendTimer = setTimeout(() => { typingSendTimer = null; }, 2000);
});

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('#composer-input');
  const text = input.value.trim();
  const attachment = state.pendingAttachment;
  if (!text && !attachment) return;
  if (!state.activeContact) return;
  if (!state.ws || state.ws.readyState !== WebSocket.OPEN) {
    showToast('Not connected — reconnecting…');
    connectWS();
    return;
  }
  state.ws.send(JSON.stringify({
    type: 'message',
    to: state.activeContact,
    text,
    attachment: attachment ? { url: attachment.url, name: attachment.name, type: attachment.type, size: attachment.size } : undefined,
  }));
  input.value = '';
  clearPendingAttachment();
  $('#emoji-picker').classList.add('hidden');
});

// ------------------------------------------------------------ websocket --
function connectWS() {
  if (!state.token) return;
  clearTimeout(state.wsRetryTimer);
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${protocol}://${location.host}/ws?token=${encodeURIComponent(state.token)}`);
  state.ws = ws;

  ws.onmessage = (event) => {
    const payload = JSON.parse(event.data);
    if (payload.type === 'message') handleIncomingMessage(payload);
    else if (payload.type === 'presence') handlePresence(payload);
    else if (payload.type === 'typing') handleTyping(payload);
  };
  ws.onclose = () => {
    if (state.token) state.wsRetryTimer = setTimeout(connectWS, 3000);
  };
  ws.onerror = () => ws.close();
}

function handleIncomingMessage(payload) {
  const isMine = payload.from === state.me.username;
  const other = isMine ? payload.to : payload.from;
  const msg = { id: payload.id, text: payload.text, created_at: payload.created_at, mine: isMine, seen: false, attachment: payload.attachment };

  const c = state.contacts.find(c => c.username === other);
  if (!c) { loadContacts(); return; }
  c.typingUntil = 0;

  if (state.activeContact === other) {
    appendMessage(msg);
    scrollMessagesToBottom();
    const statusEl = $('#chat-status');
    statusEl.classList.remove('typing');
    statusEl.textContent = lastSeenLabel(c.last_seen, c.is_online);
  }

  c.last_message = (payload.attachment && !payload.text)
    ? (payload.attachment.type === 'image' ? 'Photo' : 'File')
    : payload.text;
  c.last_message_at = payload.created_at;
  c.last_message_mine = isMine;
  if (!isMine && state.activeContact !== other) c.unread = (c.unread || 0) + 1;
  state.contacts.sort((a, b) => (b.last_message_at || 0) - (a.last_message_at || 0));
  renderContactList($('#contact-search').value);

  if (!isMine && (document.hidden || state.activeContact !== other)) {
    playBeep();
    if ('Notification' in window && Notification.permission === 'granted') {
      const body = payload.attachment && !payload.text
        ? (payload.attachment.type === 'image' ? '📷 Photo' : `📎 ${payload.attachment.name || 'File'}`)
        : payload.text;
      const notif = new Notification(c.display_name, { body, icon: c.avatar_url || undefined });
      notif.onclick = () => { window.focus(); selectContact(other); notif.close(); };
    }
  }
}

function handlePresence(payload) {
  const c = state.contacts.find(c => c.username === payload.username);
  if (c) {
    c.is_online = payload.is_online;
    c.last_seen = payload.last_seen;
    c.avatar_url = payload.avatar_url;
    renderContactList($('#contact-search').value);
    if (state.activeContact === payload.username) {
      setAvatar('chat-avatar', c.username, c.display_name, c.avatar_url);
      $('#chat-status').textContent = lastSeenLabel(c.last_seen, c.is_online);
    }
  }
}

function handleTyping(payload) {
  const from = payload.from;
  const c = state.contacts.find(c => c.username === from);
  if (c) c.typingUntil = Date.now() + 3000;

  if (typingTimers[from]) clearTimeout(typingTimers[from]);
  typingTimers[from] = setTimeout(() => {
    if (c) c.typingUntil = 0;
    if (state.activeContact === from) {
      const statusEl = $('#chat-status');
      statusEl.classList.remove('typing');
      statusEl.textContent = c ? lastSeenLabel(c.last_seen, c.is_online) : '';
    }
    renderContactList($('#contact-search').value);
  }, 3000);

  if (state.activeContact === from) {
    const statusEl = $('#chat-status');
    statusEl.classList.add('typing');
    statusEl.textContent = 'typing…';
  }
  renderContactList($('#contact-search').value);
}

// ------------------------------------------------------------------ boot --
(async function boot() {
  if (!state.token) return;
  try {
    state.me = await api('/api/me');
    enterApp();
  } catch (_) {
    localStorage.removeItem(TOKEN_KEY);
    state.token = null;
  }
})();
