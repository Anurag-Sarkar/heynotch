// heynotch.in: sign in, create an account, and your account page. Talks only to this site's /api/account/...
(() => {
  'use strict';
  const KEY = 'notch.session';
  const $ = (id) => document.getElementById(id);
  const session = () => localStorage.getItem(KEY) || '';
  const path = location.pathname.replace(/\/+$/, '') || '/';

  // build elements without HTML strings (nothing from the server is ever treated as HTML)
  function el(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'class') e.className = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) e.append(k);
    return e;
  }

  async function api(p, { method, body } = {}) {
    let res;
    try {
      res = await fetch(p, {
        method: method || (body ? 'POST' : 'GET'),
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(session() ? { Authorization: `Bearer ${session()}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new Error("Couldn't reach Notch. Check your internet connection.");
    }
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (res.status === 401 && session() && !p.includes('/login') && !p.includes('/signup')) {
      localStorage.removeItem(KEY);
      location.replace('/login');
      throw new Error('Sign in again.');
    }
    if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `Something went wrong (${res.status}).`);
    return data;
  }

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  function ago(s) {
    if (!s) return '';
    const d = Date.now() / 1000 - s;
    if (d < 90) return 'just now';
    if (d < 3600) return `${Math.round(d / 60)} min ago`;
    if (d < 86400) return `${Math.round(d / 3600)} h ago`;
    return `${Math.round(d / 86400)} days ago`;
  }

  // ---------------- home page ----------------
  if (path === '/') {
    if (session()) {
      const nav = $('nav');
      nav.replaceChildren(el('a', { class: 'btn', href: '/account' }, 'Your account'), el('a', { class: 'btn primary', href: '/app/' }, 'Open Notch'));
    }
    return;
  }

  // ---------------- sign in / create account ----------------
  const signOut = $('signOut');
  if (path === '/login' || path === '/signup') {
    if (session()) { location.replace('/app/'); return; }
    const create = path === '/signup';
    $('auth').hidden = false;
    document.title = create ? 'Create your Notch account' : 'Sign in to Notch';
    $('authTitle').textContent = create ? 'Create your account' : 'Sign in to Notch';
    $('authLead').textContent = create
      ? 'Use the email you bought Notch with, so your robot is ready to add.'
      : 'Use the email you bought Notch with.';
    $('authGo').textContent = create ? 'Create account' : 'Sign in';
    $('password').setAttribute('autocomplete', create ? 'new-password' : 'current-password');
    $('password').setAttribute('placeholder', create ? 'At least 8 characters' : 'Password');
    $('authSwitch').append(
      create ? 'Already have an account? ' : 'New to Notch? ',
      el('a', { href: create ? '/login' : '/signup' }, create ? 'Sign in' : 'Create an account'),
    );
    $('email').focus();
    $('authForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('email').value.trim();
      const password = $('password').value;
      const err = $('authErr');
      if (!email.includes('@')) { err.textContent = 'Enter your email.'; return; }
      if (password.length < (create ? 8 : 1)) {
        err.textContent = create ? 'Use a password of at least 8 characters.' : 'Enter your password.';
        return;
      }
      err.textContent = '';
      const go = $('authGo');
      go.disabled = true;
      go.textContent = create ? 'Creating…' : 'Signing in…';
      try {
        const r = await api(create ? '/api/account/signup' : '/api/account/login', {
          body: { email, password, name: 'Website', kind: 'web' },
        });
        localStorage.setItem(KEY, r.session);
        location.replace('/app/');                  // straight into Notch on the web
      } catch (x) {
        err.textContent = x.message;
        go.disabled = false;
        go.textContent = create ? 'Create account' : 'Sign in';
      }
    });
    return;
  }

  // ---------------- your account ----------------
  if (path !== '/account') return;
  if (!session()) { location.replace('/login'); return; }
  $('acct').hidden = false;
  signOut.hidden = false;
  signOut.addEventListener('click', async () => {
    try { await api('/api/account/logout', { method: 'POST' }); } catch { /* signed out here anyway */ }
    localStorage.removeItem(KEY);
    location.replace('/');
  });

  let me = null;
  let adding = false;          // the robot-code box is open
  let pc = null;               // {code, until, computers}: a computer code being shown

  async function refresh() {
    try {
      const next = await api('/api/account/me');
      const changed = JSON.stringify(next) !== JSON.stringify(me);   // redraw only when something changed
      me = next;
      if (pc && me.devices.filter((d) => d.kind === 'desktop').length > pc.computers) {
        pc = null;
        toast('Computer connected');
      }
      if (changed) render();
    } catch (x) {
      toast(x.message);
    }
  }

  function renderRobots() {
    const box = $('robots');
    const rows = me.robots.map((r) => el('div', { class: 'row' },
      el('span', { class: `dot${r.online ? ' on' : ''}` }),
      el('div', { class: 'grow' },
        el('div', { class: 'name' }, r.name === 'Notch' ? `Notch ${r.serial.slice(5)}` : r.name),
        el('div', { class: 'meta' }, [
          r.online ? 'Online' : r.last_seen ? `Seen ${ago(r.last_seen)}` : 'Offline',
          r.online && r.latency_ms != null ? `${Math.round(r.latency_ms)} ms round trip` : '',
          r.serial,
        ].filter(Boolean).join(' · ')),
      ),
      el('button', { class: 'link danger', on: { click: () => release(r.serial) } }, 'Remove'),
    ));
    if (adding) {
      const input = el('input', { inputmode: 'numeric', maxlength: '6', placeholder: '000000', autocomplete: 'one-time-code', 'aria-label': 'Code on your Notch’s screen' });
      const go = el('button', { class: 'btn primary', type: 'submit' }, 'Add');
      const form = el('form', { class: 'claim', on: { submit: (e) => { e.preventDefault(); claim(input.value, go); } } },
        input, go, el('button', { class: 'btn', type: 'button', on: { click: () => { adding = false; render(); } } }, 'Cancel'));
      input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, '').slice(0, 6); });
      rows.push(form);
      setTimeout(() => input.focus(), 0);
    } else {
      rows.push(el('div', { class: 'row' },
        el('span', { class: 'icon', 'aria-hidden': 'true' }, '+'),
        el('div', { class: 'grow' }, el('div', { class: 'name' }, 'Add your Notch'),
          el('div', { class: 'meta' }, 'Type the 6-digit code on its screen')),
        el('button', { class: 'btn', on: { click: () => { adding = true; render(); } } }, 'Add'),
      ));
    }
    box.replaceChildren(...rows);
    $('robotsNote').textContent = me.waiting.length
      ? `Bought with this email and waiting to be added: ${me.waiting.map((w) => w.serial).join(', ')}. Turn it on, connect it to Wi-Fi, and type the code on its screen.`
      : 'Turn your Notch on and connect it to Wi-Fi: its screen then shows a 6-digit code.';
  }

  function renderDevices() {
    const rows = [];
    if (pc) {
      const left = Math.max(0, Math.round((pc.until - Date.now()) / 1000));
      if (!left) pc = null;
      else rows.push(el('div', { class: 'codebox' },
        el('div', { class: 'meta' }, 'Code for your computer'),
        el('div', { class: 'code' }, `${pc.code.slice(0, 3)} ${pc.code.slice(3)}`),
        el('div', { class: 'meta' }, `Works once · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`),
      ));
    }
    if (!pc) rows.push(el('div', { class: 'row' },
      el('span', { class: 'icon', 'aria-hidden': 'true' }, '+'),
      el('div', { class: 'grow' }, el('div', { class: 'name' }, 'Add a computer'),
        el('div', { class: 'meta' }, 'Shows a code to type into Notch Desktop')),
      el('button', { class: 'btn', on: { click: computerCode } }, 'Get code'),
    ));
    for (const d of me.devices) rows.push(el('div', { class: 'row' },
      el('span', { class: 'icon', 'aria-hidden': 'true' }, d.kind === 'phone' ? '▯' : '▭'),
      el('div', { class: 'grow' },
        el('div', { class: 'name' }, d.name),
        el('div', { class: 'meta' }, `${d.kind === 'desktop' ? 'Computer' : 'Phone'} · ${d.online ? 'Online' : d.last_seen ? `Seen ${ago(d.last_seen)}` : 'Offline'}`),
      ),
      el('button', { class: 'link danger', on: { click: () => removeDevice(d) } }, 'Remove'),
    ));
    $('devices').replaceChildren(...rows);
  }

  function render() {
    if (!me) return;
    $('who').textContent = `Signed in as ${me.account.email}`;
    const nr = $('notReady');
    nr.hidden = me.notch_ready;
    nr.textContent = me.notch_ready ? '' : "Your account is set up. Notch isn't running for it on this server yet, so your devices can't use it for now.";
    if (!document.activeElement || document.activeElement.tagName !== 'INPUT') renderRobots();
    renderDevices();
  }

  async function claim(code, btn) {
    if (code.length !== 6) { toast('Type all 6 digits.'); return; }
    btn.disabled = true;
    try {
      const r = await api('/api/account/claim', { body: { code } });
      adding = false;
      toast(`${r.robot.serial} added to your account`);
      await refresh();
    } catch (x) {
      toast(x.message);
      btn.disabled = false;
    }
  }

  async function release(serial) {
    if (!confirm(`Remove ${serial} from your account? Anyone with it in hand can add it again with its code.`)) return;
    try { await api('/api/account/release', { body: { serial } }); await refresh(); } catch (x) { toast(x.message); }
  }

  async function computerCode() {
    try {
      const r = await api('/api/account/computer-code', { method: 'POST' });
      pc = { code: r.code, until: Date.now() + r.expires_in * 1000, computers: me.devices.filter((d) => d.kind === 'desktop').length };
      render();
    } catch (x) { toast(x.message); }
  }

  async function removeDevice(d) {
    if (!confirm(`Remove ${d.name}? It stops working with Notch until it's connected again.`)) return;
    try { await api(`/api/account/devices/${encodeURIComponent(d.id)}`, { method: 'DELETE' }); await refresh(); } catch (x) { toast(x.message); }
  }

  refresh();
  setInterval(refresh, 8000);
  setInterval(() => { if (pc) renderDevices(); }, 1000);
})();
