// Draws the notch pill from the state pill.js sends, and sends his clicks, drops and words back.
const $ = (s) => document.querySelector(s);
const shape = $('#shape');
const island = $('#island');
const body = $('#body');
const inner = $('#inner');
const strip = $('#strip');
const stripRight = $('#stripRight');
const composer = $('#composer');
const say = $('#say');
const mic = $('#mic');
const sendBtn = $('#send');
const timebar = $('#timebar');

const EAR = 24;            // idle: how far the pill reaches out on each side of the notch
const WIDE = 384;          // open
const GLANCE_W = 320;      // the face you get by clicking the notch

// one of these shows under the face when nothing else is going on
const FACTS = [
  'Octopuses have three hearts.', 'Honey never spoils.', 'A day on Venus is longer than its year.',
  'Bananas are berries. Strawberries aren\'t.', 'Sharks are older than trees.', 'Wombat poop is cube-shaped.',
  'Sunlight takes about 8 minutes to reach us.', 'Sea otters hold hands when they sleep.',
  'Butterflies taste with their feet.', 'A group of flamingos is a flamboyance.', 'PLA filament is made from plants.',
  'The first computer bug was a real moth.', 'Your heart beats about 100,000 times a day.',
  'Lightning is hotter than the surface of the Sun.', 'Saturn would float in a big enough bathtub.',
  'The Eiffel Tower grows about 15 cm in summer.', 'I hear "Hey Notch" on my own chip, no internet needed.',
  'There are more trees on Earth than stars in our galaxy.', 'Cows have best friends.',
  'Hot water can freeze faster than cold water.',
];
let fact = FACTS[0];
const SH = { idle: 7, open: 11 };   // the curved shoulders where the pill meets the top edge
const SH_MAX = 11;
let S = null;
let dragging = false;
let dragTimer = null;
let lastBody = '';
let lastView = '';
let lastFocus = 0;
let cur = { w: 0, h: 0 };
let seq = 0;
let first = true;
let clearTimer = null;
const reveal = {};         // exchange id -> characters shown so far

const ICON = {
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  bad: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  drop: '<svg viewBox="0 0 24 24"><path d="M12 4v11M7 10l5 5 5-5M5 19h14"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="8" y="8" width="11" height="11" rx="2.5"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-8 8M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>',
  quiet: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 10a3 3 0 0 1 0 4"/></svg>',
  loud: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4z"/><path d="M15.5 10a3 3 0 0 1 0 4M18 7.5a6.5 6.5 0 0 1 0 9"/></svg>',
};
const KIND = { images: 'photos', pdf: 'PDFs', documents: 'documents', video: 'videos', audio: 'audio files', any: 'files' };
const SHOWABLE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i;

const keys = (k) => String(k).replace('CommandOrControl', '⌘').replace('Command', '⌘').replace('Alt', navigator.platform.startsWith('Mac') ? '⌥' : 'Alt')
  .replace('Shift', '⇧').replace('Control', navigator.platform.startsWith('Mac') ? '⌃' : 'Ctrl').replace('Space', 'Space').replace(/\+/g, ' ');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = (t) => esc(t).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, '<a href="$1">$1</a>');
const ext = (n) => (String(n).match(/\.([a-z0-9]{1,5})$/i) || [, 'file'])[1];
const fileUrl = (p) => `file://${encodeURI(p.replace(/\\/g, '/')).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;

// ---------------- which face the pill shows ----------------

function viewOf(s) {
  if (!s || !s.enabled) return 'hidden';
  if (s.requests.length) return 'req';
  if (dragging) return 'dragover';
  if (s.drop) return 'drop';
  if (s.snip) return 'snip';
  if (s.card) return 'card';
  if (s.peek) return 'peek';
  if (s.glance) return 'glance';
  if (s.result) return 'result';
  if (s.ex && s.ex.visible) return 'caption';
  return 'idle';
}

function mood(s, view) {
  if (!s.connected) return 'asleep';
  if (view === 'caption') {
    if (s.ex.error) return 'sad';
    if (s.ex.steps.some((x) => x.status === 'running')) return 'working';
    if (!s.ex.done) return 'listening';
    return 'idle';
  }
  if (view === 'result') return s.result.ok ? 'happy' : 'sad';
  if (view === 'req' || view === 'dragover' || view === 'drop' || view === 'snip') return 'listening';
  return 'idle';
}

// ---------------- the pieces ----------------

const head = (title, closeWhat) => `<div class="head"><span class="t">${esc(title)}</span>${closeWhat
  ? `<button class="x" data-act="dismiss" data-what="${closeWhat}" title="Close (Esc)" aria-label="Close">${ICON.x}</button>` : ''}</div>`;

function sayHtml(ex) {
  const text = ex.reply || '';
  const n = reveal[ex.id] ?? text.length;
  return `<div class="say${ex.error ? ' err' : ''}" data-reveal="${ex.id}">${linkify(text.slice(0, n))}<span class="ghost">${esc(text.slice(n))}</span></div>`;
}

function stepsHtml(steps) {
  if (!steps || !steps.length) return '';
  return `<div class="steps">${steps.slice(-1).map((st) => `<div class="step ${st.status}"><span class="ic">${
    st.status === 'running' ? '<span class="spin"></span>' : st.status === 'ok' ? ICON.ok : ICON.bad}</span><span>${esc(st.title)}</span></div>`).join('')}</div>`;
}

function captionHtml(s) {
  const ex = s.ex;
  let h = '';
  if (ex.heard) h += `<div class="you">${esc(ex.heard)}</div>`;
  h += stepsHtml(ex.steps);
  if (ex.reply) h += sayHtml(ex);
  else if (!ex.done) h += '<div class="thinking"><i></i><i></i><i></i></div>';
  return h;
}

function requestHtml(r) {
  if (r.type === 'approve') {
    const send = r.tool === 'send';              // a message in his name (WhatsApp): say what the buttons do
    return `${head(send ? 'Send this message?' : 'Notch wants to…')}<div class="say sm">${esc(r.summary)}</div>
      <div class="row"><button class="chip primary" data-act="answer" data-id="${r.id}" data-yes="1">${send ? 'Send' : 'Allow'}</button>
      <button class="chip ghost" data-act="answer" data-id="${r.id}" data-yes="0">${send ? 'Don\'t send' : 'Not now'}</button></div>`;
  }
  if (r.type === 'choice') {
    return `${head(r.question, 'request')}<div class="row">${r.options.map((o) =>
      `<button class="chip" data-act="choose" data-id="${r.id}" data-choice="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
  }
  const what = KIND[r.kinds] || 'files';
  const one = r.multiple === false;
  return `${head(`Drop ${one ? what.replace(/s$/, '') : what}${r.purpose ? ` ${r.purpose}` : ''}`, 'request')}
    <div class="zone" data-act="zone" data-id="${r.id}" title="Drop files here, or click to choose">${ICON.drop}<b>Drop ${one ? 'it' : 'them'} here</b>from Finder, the desktop or any folder
    <div><button class="chip" data-act="pick" data-id="${r.id}">Choose ${one ? 'a file' : 'files'}…</button></div></div>`;
}

function dropHtml(d) {
  const names = d.names;
  const all = (re) => names.every((n) => re.test(n));
  const IMG = /\.(png|jpe?g|webp|gif|bmp|heic|heif|avif|tiff?)$/i;
  const title = names.length === 1 ? names[0] : `${names.length} ${all(IMG) ? 'photos' : 'files'}`;
  const chip = (action, label) => `<button class="chip" data-act="dropAction" data-action="${action}">${label}</button>`;
  const group = (label, chips) => `<div class="group"><div class="label">${label}</div><div class="row">${chips.join('')}</div></div>`;
  let g = '';
  if (all(IMG)) {
    g += group('Resize', [chip('resize:50', 'Half size'), chip('resize:1080', '1080 px'), chip('resize:2048', '2048 px')]);
    g += group('Convert', [chip('to:jpg', 'JPG'), chip('to:png', 'PNG'), chip('to:webp', 'WebP'), chip('to:pdf', names.length > 1 ? 'One PDF' : 'PDF')]);
    g += group('Edit', [chip('cutout', 'Remove background'), chip('upscale', 'Upscale 2×')]);
  } else if (all(/\.pdf$/i)) {
    g += group('Do', [chip('summary', 'Summarize'), chip('to:jpg', 'Pages to JPG'), chip('to:png', 'Pages to PNG')]);
  } else if (all(/\.(docx?|md|txt|html?|rtf|odt|epub)$/i)) {
    g += group('Do', [chip('summary', 'Summarize'), chip('to:pdf', 'To PDF'), chip('to:docx', 'To Word')]);
  } else if (all(/\.(mp4|mov|m4v|webm|avi|mkv)$/i)) {
    g += group('Convert', [chip('to:mp4', 'MP4'), chip('to:mp3', 'Audio only (MP3)'), chip('to:gif', 'GIF')]);
  } else if (all(/\.(mp3|m4a|wav|aac|flac|ogg|aiff?)$/i)) {
    g += group('Convert', [chip('to:mp3', 'MP3'), chip('to:m4a', 'M4A'), chip('to:wav', 'WAV')]);
  } else {
    g += '<div class="empty">Tell Notch what to do with them.</div>';
  }
  return `${head(title, 'drop')}${g}`;
}

function resultHtml(r) {
  let h = `<div class="head"><span class="okmark${r.ok ? '' : ' bad'}">${r.ok ? ICON.ok : ICON.bad}</span><span class="t">${esc(r.title)}</span>
    ${r.files.length > 1 ? `<button class="chip ghost" draggable="true" data-drag="all" title="Drag all ${r.files.length} files">Drag all</button>` : ''}
    <button class="x" data-act="dismiss" data-what="result" aria-label="Close">${ICON.x}</button></div>`;
  if (r.files.length) {
    h += `<div class="files">${r.files.slice(0, 20).map((f, i) => `<div class="file" draggable="true" data-drag="${i}" data-act="open" data-path="${esc(f.path)}" title="Drag it anywhere, or click to open">
      ${f.image && SHOWABLE.test(f.name) ? `<img src="${esc(fileUrl(f.path))}" alt="">` : `<span class="ext">${esc(ext(f.name))}</span>`}
      <span class="n">${esc(f.name)}</span><span class="hint">drag</span></div>`).join('')}</div>`;
    if (r.files.length > 20) h += `<div class="more">and ${r.files.length - 20} more</div>`;
  }
  if (r.text) h += `<div class="note">${linkify(r.text)}</div>`;
  const btns = [];
  if (r.files.length) btns.push(`<button class="chip" data-act="reveal" data-path="${esc(r.files[0].path)}">${S.geo.platform === 'darwin' ? 'Show in Finder' : 'Show in folder'}</button>`);
  if (r.undo) btns.push('<button class="chip" data-act="undo">Undo</button>');
  if (btns.length) h += `<div class="row">${btns.join('')}</div>`;
  return h;
}

// The chat typed here: only this conversation (it resets 3 minutes after the last message), newest at the bottom
function sessionMessages(s) {
  if (!s.session) return [];
  const list = s.recent.filter((x) => x.at >= s.session.started).sort((a, b) => a.at - b.at);
  const ex = s.ex;
  if (ex && !ex.done && ex.heard && ex.at >= s.session.started) list.push({ id: ex.id, heard: ex.heard, pending: true, steps: ex.steps });
  return list;
}

function chatHtml(s) {
  let h = s.jobs.map((j) => `<div class="job"><span class="spin"></span><div class="jt"><b>${esc(j.brain)} is working</b><small>${esc(j.line || j.task)}</small></div></div>`).join('');
  const msgs = sessionMessages(s);
  if (msgs.length) {
    h += `<div class="msgs" id="log">${msgs.map((x) => `${x.heard ? `<div class="me">${esc(x.heard)}</div>` : ''}${x.pending
      ? `${stepsHtml(x.steps)}<div class="thinking"><i></i><i></i><i></i></div>`
      : `<div class="nt${x.error ? ' err' : ''}">${linkify(x.reply)}</div>`}`).join('')}</div>`;
  }
  return h;
}

function greeting(name) {
  const h = new Date().getHours();
  const part = h < 5 ? 'Up late' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : h < 22 ? 'Evening' : 'Up late';
  return `${part}${name ? `, ${name}` : ''}. How's it going?`;
}

// The face: eyes and a line or two. A click (or just typing) starts the chat.
function glanceHtml(s) {
  const job = s.jobs[0];
  const rec = s.meeting && (s.meeting.stage === 'recording' || s.meeting.stage === 'starting');
  if (rec) {                                   // recording a meeting: that's what the face says, with a Stop button
    return `<div class="glance" data-act="focus">
      <span class="face" aria-hidden="true"><i></i><i></i></span>
      <div class="gl"><div class="g1 recline"><span class="rec"></span>Recording · ${mmss(s.meeting.seconds || 0)}</div><div class="g2">Notes come when you stop.</div></div>
      <button class="chip gstop" data-act="meetingStop" title="Stop and write it up">Stop</button></div>`;
  }
  const line = s.meeting ? meetingLine(s.meeting) : job ? `${job.brain} is working on ${job.task || 'a job'}`
    : !s.connected ? 'Not connected to Notch right now.' : fact;
  return `<div class="glance" data-act="focus">
    <span class="face" aria-hidden="true"><i></i><i></i></span>
    <div class="gl"><div class="g1">${esc(greeting(s.user))}</div><div class="g2">${esc(line)}</div></div></div>`;
}

function snipHtml(sn) {
  return `${head('Ask about this', 'snip')}<div class="snip"><img src="${esc(fileUrl(sn.path))}" alt="The part of the screen you picked"></div>`;
}

const mmss = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
function meetingLine(m) {
  if (!m) return '';
  if (m.stage === 'starting' || m.stage === 'recording') return `Recording the meeting · ${mmss(m.seconds || 0)}`;
  return { uploading: 'Sending the meeting to Notch…', transcribing: 'Writing down what was said…', summarizing: 'Summing up the meeting…' }[m.stage] || '';
}

function cardHtml(c) {
  return `${head(c.title || 'From Notch', 'card')}<div class="say">${linkify(c.text)}</div>
    <div class="row"><button class="chip" data-act="copy" data-text="${esc(c.text)}">Copy</button></div>`;
}

// ---------------- drawing ----------------

function render() {
  if (!S) return;
  const view = viewOf(S);
  const onRight = S.geo.side === 'right';          // against the right edge: no notch to hug, a plain floating tab
  const g = onRight ? { ...S.geo, notch: false, platform: 'side' } : S.geo;
  document.body.classList.toggle('right', onRight);
  const open = !['idle', 'hidden'].includes(view);
  const m = mood(S, view);
  island.className = `${open ? 'open' : ''} ${m}${dragging ? ' dragging' : ''}${view === 'glance' ? ' glancing' : ''}`.trim();
  shape.style.setProperty('--sh', `${open ? SH.open : SH.idle}px`);
  if (first) shape.classList.add('instant'); else shape.classList.remove('instant');

  // the strip: eyes on the left (in the left "ear" when closed), a status mark on the right
  const stripH = g.notch || g.platform === 'darwin' ? g.notchH : 34;
  strip.style.height = `${(open || g.notch || g.platform !== 'darwin') ? stripH : Math.max(stripH, 24)}px`;
  let right = '';
  if (!open) {
    if (S.meeting && (S.meeting.stage === 'recording' || S.meeting.stage === 'starting')) right = '<span class="rec" title="Recording a meeting"></span>';
    else if (S.meeting || S.jobs.length || (S.ex && S.ex.computer && !S.ex.done && !S.ex.visible)) right = '<span class="spin"></span>';
    else if (S.dot) right = '<span class="dot" title="Something to read"></span>';
  } else if (view === 'peek') {
    right = `<button class="x" data-act="openApp" title="Open in a window" aria-label="Open in a window">${ICON.open}</button>`
      + `<button class="x" data-act="dismiss" data-what="peek" title="Close (Esc)" aria-label="Close">${ICON.x}</button>`;
  } else if (view === 'glance' && S.shortcut) right = `<kbd title="Open Notch from anywhere">${esc(keys(S.shortcut))}</kbd>`;
  else if (S.quiet) right = 'quiet';
  stripRight.innerHTML = right;
  if (!open && g.notch) {
    strip.style.padding = '0';
    $('#eyes').style.width = `${EAR}px`;
    stripRight.style.width = `${EAR}px`;
    stripRight.style.justifyContent = 'center';
    strip.style.justifyContent = 'space-between';
  } else if (!open) {
    strip.style.padding = '0 12px';
    $('#eyes').style.width = 'auto';
    stripRight.style.width = 'auto';
    strip.style.justifyContent = right ? 'space-between' : 'center';
  } else {
    strip.style.padding = '0 18px';
    $('#eyes').style.width = 'auto';
    stripRight.style.width = 'auto';
    strip.style.justifyContent = 'space-between';
  }

  // the body
  let html = '';
  if (view === 'caption') html = captionHtml(S);
  else if (view === 'req') html = requestHtml(S.requests[0]);
  else if (view === 'dragover') html = `${head('Drop for Notch')}<div class="zone over">${ICON.drop}<b>Drop to see what Notch can do</b>resize, convert, remove backgrounds, summarize…</div>`;
  else if (view === 'drop') html = dropHtml(S.drop);
  else if (view === 'snip') html = snipHtml(S.snip);
  else if (view === 'card') html = cardHtml(S.card);
  else if (view === 'peek') html = chatHtml(S);
  else if (view === 'glance') {
    if (lastView !== 'glance') fact = FACTS[Math.floor(Math.random() * FACTS.length)];
    html = glanceHtml(S);
  }
  else if (view === 'result') html = resultHtml(S.result);
  // closing: keep what was there while the pill shrinks and fades, and empty it afterwards (no sudden jump)
  clearTimeout(clearTimer);
  if (!html && lastBody) {
    clearTimer = setTimeout(() => {
      if (!['idle', 'hidden'].includes(viewOf(S))) return;
      body.innerHTML = '';
      lastBody = '';
      composer.classList.remove('on');
    }, 400);
  } else if (html !== lastBody) {
    body.innerHTML = html;
    lastBody = html;
    body.querySelectorAll('img').forEach((img) => img.addEventListener('error', () => {
      const span = document.createElement('span');
      span.className = 'ext';
      span.textContent = 'img';
      img.replaceWith(span);
    }));
    const log = $('#log');
    if (log) log.scrollTop = log.scrollHeight;
  }

  // the follow-up box: wherever there's something to reply to
  const ex = S.ex;
  // the box to type or talk: only while chatting (the chat itself, or right after Notch answered you)
  const wantsBox = (view === 'caption' && ex && (ex.done || ex.source === 'here')) || ['peek', 'glance', 'drop', 'snip'].includes(view);
  if (open) composer.classList.toggle('on', wantsBox);     // closing: the box fades out with the rest
  if (!rec) {
    say.placeholder = view === 'drop' ? 'Or tell Notch what to do with them…' : view === 'glance' ? 'Ask Notch anything…'
      : view === 'snip' ? 'What do you want to know about it?' : 'Reply…';
  }
  say.disabled = !S.connected;

  // a request with a deadline: a thin bar running out along the bottom
  const r = view === 'req' ? S.requests[0] : null;
  if (r && r.expires) {
    if (timebar.dataset.id !== r.id) {
      timebar.dataset.id = r.id;
      timebar.classList.remove('on');
      void timebar.offsetWidth;
      timebar.style.animationDuration = `${Math.max(1, (r.expires - Date.now()) / 1000)}s`;
      timebar.classList.add('on');
    }
  } else { timebar.classList.remove('on'); timebar.dataset.id = ''; }

  // size: closed = hugging the notch; open = WIDE, as tall as what's inside
  let w = 0; let h = 0;
  if (view === 'idle') {
    const show = S.idleEyes || S.dot || S.meeting || S.jobs.length || (S.ex && S.ex.computer && !S.ex.done);
    if (show) {
      if (g.notch) { w = g.notchW + EAR * 2; h = g.notchH; } else { w = right ? 80 : 58; h = Math.max(stripH, 24); }
    }
    island.style.setProperty('--r', g.notch ? '11px' : '13px');
  } else if (open) {
    const width = view === 'glance' ? GLANCE_W : WIDE;
    inner.style.width = `${width}px`;
    inner.style.top = `${stripH}px`;
    w = width;
    h = stripH + inner.offsetHeight;
    island.style.setProperty('--r', '22px');
  }
  size(w, h);
  if (view !== lastView) {
    if (view === 'peek' || (wantsBox && S.focus > lastFocus)) setTimeout(() => say.focus({ preventScroll: true }), 60);
    lastView = view;
  }
  if (S.focus > lastFocus) { lastFocus = S.focus; if (wantsBox) setTimeout(() => say.focus({ preventScroll: true }), 60); }
  first = false;
}

function size(w, h) {
  w = Math.ceil(w / 2) * 2;
  h = Math.ceil(h);
  if (w === cur.w && h === cur.h) return;
  const n = ++seq;
  if (!w || !h) {
    shape.classList.add('gone');
    requestAnimationFrame(() => { shape.style.width = '0px'; shape.style.height = '0px'; });
    setTimeout(() => { if (n === seq) window.pill.size(0, 0); }, 360);
    cur = { w: 0, h: 0 };
    return;
  }
  shape.classList.remove('gone');
  // grow the window first, then animate inside it (so the pill is never clipped by a window that's still small)
  // the window is always as wide as the widest pill; only its height follows (taller first, shorter after)
  window.pill.size(w + SH_MAX * 2, Math.max(h, cur.h)).then(() => requestAnimationFrame(() => {
    if (n !== seq) return;
    shape.style.width = `${w}px`;
    shape.style.height = `${h}px`;
  }));
  setTimeout(() => { if (n === seq) window.pill.size(w + SH_MAX * 2, h); }, 380);
  cur = { w, h };
}

// the reply appears word by word, at about speaking speed (the space it needs is reserved up front)
function startReveal() {
  const ex = S && S.ex;
  if (!ex || !ex.reply || reveal[ex.id] !== undefined || !ex.visible) return;
  const text = ex.reply;
  reveal[ex.id] = 0;
  const total = Math.min(text.length * 35, 6000);
  const stepMs = 40;
  const per = Math.max(1, Math.ceil(text.length / (total / stepMs)));
  const t = setInterval(() => {
    reveal[ex.id] = Math.min(text.length, reveal[ex.id] + per);
    const el = body.querySelector(`[data-reveal="${ex.id}"]`);
    if (el) {
      const n = reveal[ex.id];
      el.innerHTML = `${linkify(text.slice(0, n))}<span class="ghost">${esc(text.slice(n))}</span>`;
      lastBody = '';
    }
    if (reveal[ex.id] >= text.length) clearInterval(t);
  }, stepMs);
}

window.pill.onState((s) => {
  S = s;
  startReveal();          // a new reply on screen starts hidden and types itself out
  render();
});

// Clicked somewhere else: close what's open. Not what's waiting for his answer (an approval, the drop zone, a
// choice): he may be clicking in Finder to drag a file over. Anything typed stays in the box for next time.
window.pill.onBlur(() => {
  if (rec || !S) return;
  const view = viewOf(S);
  if (['peek', 'glance', 'card', 'result', 'drop', 'snip', 'caption'].includes(view)) window.pill.act('dismiss', { what: view });
});

// ---------------- clicks ----------------

island.addEventListener('mouseenter', () => window.pill.hold(true));
island.addEventListener('mouseleave', () => { if (document.activeElement !== say) window.pill.hold(false); });
say.addEventListener('focus', () => window.pill.hold(true));
say.addEventListener('blur', () => window.pill.hold(false));

island.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (a) { e.preventDefault(); window.pill.act('url', { url: a.getAttribute('href') }); return; }
  const b = e.target.closest('[data-act]');
  if (!b) {
    if (viewOf(S) === 'idle') window.pill.act('glance');
    return;
  }
  const d = b.dataset;
  switch (d.act) {
    case 'answer': window.pill.act('answer', { id: d.id, yes: d.yes === '1' }); break;
    case 'choose': window.pill.act('answer', { id: d.id, choice: d.choice }); break;
    case 'pick': window.pill.act('pickFiles', { id: d.id }); break;
    case 'zone': window.pill.act('pickFiles', { id: d.id }); break;
    case 'dismiss':
      if (d.what === 'request') window.pill.act('answer', { id: S.requests[0].id, cancel: true });
      else window.pill.act('dismiss', { what: d.what });
      break;
    case 'dropAction': window.pill.act('dropAction', { action: d.action }); break;
    case 'copy': window.pill.act('copy', { text: d.text }); flash(b); break;
    case 'chat': window.pill.act('chat'); break;
    case 'focus': say.focus({ preventScroll: true }); break;
    default: window.pill.act(d.act, { path: d.path });
  }
});

function flash(b) {
  const old = b.innerHTML;
  b.innerHTML = b.classList.contains('chip') ? 'Copied' : ICON.ok;
  setTimeout(() => { b.innerHTML = old; }, 1100);
}

document.addEventListener('keydown', (e) => {
  // typing on the face goes into the box even if it isn't focused yet
  if (viewOf(S) === 'glance' && document.activeElement !== say && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    say.focus({ preventScroll: true });
    say.value += e.key;
    sendBtn.hidden = false;
    mic.hidden = true;
    return;
  }
  if (e.key !== 'Escape') return;
  const view = viewOf(S);
  if (view === 'req') {
    const r = S.requests[0];
    window.pill.act('answer', r.type === 'approve' ? { id: r.id, yes: false } : { id: r.id, cancel: true });
  } else if (view === 'caption') window.pill.act('dismiss', { what: 'caption' });
  else if (['card', 'result', 'drop', 'snip', 'peek', 'glance'].includes(view)) window.pill.act('dismiss', { what: view });
  say.blur();
});

// Is the pointer over the pill? (The window is wider than the pill; outside it, clicks go to what's underneath.)
let overPill = false;
function pointer(e) {
  const r = shape.getBoundingClientRect();
  const inside = r.width > 0 && e.clientX >= r.left - 12 && e.clientX <= r.right + 12 && e.clientY <= r.bottom + 6;
  if (inside !== overPill) { overPill = inside; window.pill.mouse(inside); }
}
document.addEventListener('mousemove', pointer);
document.addEventListener('mouseleave', () => { if (overPill) { overPill = false; window.pill.mouse(false); } });

// dragging results out of the pill (into Gmail, WhatsApp, a folder…)
body.addEventListener('dragstart', (e) => {
  const el = e.target.closest('[data-drag]');
  if (!el || !S.result) return;
  e.preventDefault();
  const files = S.result.files.map((f) => f.path);
  window.pill.drag(el.dataset.drag === 'all' ? files : [files[Number(el.dataset.drag)]]);
});

// dropping files on Notch
const hasFiles = (e) => [...(e.dataTransfer && e.dataTransfer.types) || []].includes('Files');
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (!hasFiles(e)) return;
  e.dataTransfer.dropEffect = 'copy';
  if (!dragging) { dragging = true; render(); }
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => { dragging = false; render(); }, 220);
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  clearTimeout(dragTimer);
  dragging = false;
  const list = [...(e.dataTransfer.files || [])];
  const paths = list.map((f) => window.pill.pathFor(f)).filter(Boolean);
  render();
  window.pill.act('dropped', { paths, count: list.length });
});

// ---------------- typing and talking ----------------

say.addEventListener('input', () => { sendBtn.hidden = !say.value.trim(); mic.hidden = !!say.value.trim(); });
composer.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = say.value.trim();
  if (!text) return;
  say.value = '';
  sendBtn.hidden = true;
  mic.hidden = false;
  if (viewOf(S) === 'drop') window.pill.act('dropAction', { action: 'ask', text });
  else window.pill.act('ask', { text });
});

let rec = null;
mic.addEventListener('click', () => (rec ? stopRec() : startRec()));

async function startRec() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    const ctx = new AudioContext({ sampleRate: 16000 });
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    const live = ctx.sampleRate === 16000 ? `p${Date.now()}` : null;          // streamed while you talk
    if (live) window.pill.act('voiceStart', { id: live });
    proc.onaudioprocess = (ev) => {
      const d = new Float32Array(ev.inputBuffer.getChannelData(0));
      chunks.push(d);
      if (live) window.pill.act('voiceChunk', { id: live, pcm: pcm16b64(d) });
    };
    src.connect(proc);
    proc.connect(ctx.destination);
    rec = { stream, ctx, proc, chunks, live, timer: setTimeout(() => stopRec(), 30000) };
    mic.classList.add('rec');
    say.placeholder = 'Listening… click the mic to send';
    window.pill.hold(true);
  } catch {
    say.placeholder = 'Microphone not available';
    rec = null;
  }
}

// 256 ms of the mic as 16-bit PCM, base64: streamed to the server while you talk (voice_chunk) so the words are
// ready the moment you click the mic again
function pcm16b64(f32) {
  const b = new Uint8Array(f32.length * 2);
  const v = new DataView(b.buffer);
  for (let i = 0; i < f32.length; i++) v.setInt16(i * 2, Math.max(-1, Math.min(1, f32[i])) * 0x7fff, true);
  let bin = '';
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(bin);
}

function wav(float32, rate) {
  const buf = new ArrayBuffer(44 + float32.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + float32.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data');
  v.setUint32(40, float32.length * 2, true);
  for (let i = 0; i < float32.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, float32[i])) * 0x7fff, true);
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function stopRec() {
  const r = rec;
  if (!r) return;
  rec = null;
  clearTimeout(r.timer);
  r.proc.disconnect();
  r.stream.getTracks().forEach((t) => t.stop());
  const rate = r.ctx.sampleRate;
  await r.ctx.close();
  mic.classList.remove('rec');
  window.pill.hold(false);
  render();
  const total = r.chunks.reduce((n, c) => n + c.length, 0);
  if (total < rate * 0.5) { if (r.live) window.pill.act('voiceCancel', { id: r.live }); return; }
  const all = new Float32Array(total);
  let o = 0;
  for (const c of r.chunks) { all.set(c, o); o += c.length; }
  window.pill.act('askAudio', { audio: wav(all, rate), live: r.live });
}
