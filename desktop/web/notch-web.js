// Notch on the web (heynotch.in/app/): the same window as Notch Desktop, in a browser.
// Notch Desktop's page talks to its app through `window.notch` (src/preload.js). Here the same API talks straight to the
// Notch server: the account API for signing in, and the live connection (wss://<this site>/client) for everything else,
// exactly like the phone app. What only a computer can do (files, snip, the notch pill, meetings, WhatsApp, local
// tools) isn't here: the page hides it when S.web is true.
(() => {
  'use strict';
  const STORE = 'notch.web';                 // {token, session, account, deviceId, settings}
  const SITE_SESSION = 'notch.session';      // heynotch.in's own sign-in (site.js): reused, so no second sign-in
  const read = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private window */ } };
  const remove = (k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } };
  let store = read(STORE, {}) || {};
  const save = () => write(STORE, store);

  function browserName() {
    const ua = navigator.userAgent;
    const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : '';
    return `${b}${os ? ` on ${os}` : ''}`;
  }
  const LABEL = browserName();

  // ---------------- events to the page ----------------
  const subs = {};
  const on = (name) => (fn) => { (subs[name] = subs[name] || []).push(fn); return () => { subs[name] = subs[name].filter((f) => f !== fn); }; };
  const emit = (name, data) => (subs[name] || []).forEach((f) => { try { f(data); } catch (e) { console.error(e); } });

  // ---------------- the live connection ----------------
  const conn = { ws: null, state: 'idle', error: '', deviceOnline: false, computers: [], robot: null, quiet: { until: 0, prefs: {} },
    user: '', waiters: [], asks: new Map(), next: 1, retry: 1000, timer: null };
  let volume = null;
  let asking = 0;
  const activity = [];
  let entryId = 1;
  const status = () => ({ state: conn.state, error: conn.error, deviceOnline: conn.deviceOnline, url: location.origin, user: conn.user,
    computers: conn.computers, robot: conn.robot, quiet: conn.quiet });
  function setState(state, error = '') { conn.state = state; conn.error = error; emit('status', status()); }
  const send = (msg) => { if (!conn.ws || conn.ws.readyState !== 1) return false; conn.ws.send(JSON.stringify(msg)); return true; };

  const streams = () => (conn.features || []).includes('voice_stream');   // the server takes the mic streamed

  function request(msg, type, timeout = 15000) {
    return new Promise((resolve) => {
      if (conn.state !== 'connected' || !send(msg)) { resolve({ error: 'Not connected to Notch.' }); return; }
      const w = { type, resolve };
      w.timer = setTimeout(() => { conn.waiters.splice(conn.waiters.indexOf(w), 1); resolve({ error: 'Notch didn\'t answer.' }); }, timeout);
      conn.waiters.push(w);
    });
  }

  // this tab in front or not: the server sends pop-ups "where I am" to the device he's using
  document.addEventListener('visibilitychange', () => { if (conn.state === 'connected') send({ type: 'presence', open: !document.hidden }); });

  function connect() {
    clearTimeout(conn.timer);
    if (conn.ws) { try { conn.ws.close(); } catch { /* ignore */ } conn.ws = null; }
    if (!store.token) { setState('refused', 'Sign in to your Notch account on this device first.'); return; }
    setState('connecting');
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/client`);
    conn.ws = ws;
    let refused = false;
    ws.onopen = () => {
      send({ type: 'hello', token: store.token, device: 'web', label: LABEL, kind: 'browser', platform: 'web', version: 'web', tools: [] });
      send({ type: 'presence', open: !document.hidden });   // pop-ups "where I am": is this tab in front?
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      const w = conn.waiters.find((x) => x.type === msg.type);
      if (w) { conn.waiters.splice(conn.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(msg); }
      switch (msg.type) {
        case 'welcome':
          conn.retry = 1000;
          conn.features = Array.isArray(msg.features) ? msg.features : [];
          conn.deviceOnline = !!msg.device_online;
          conn.computers = msg.computers || [];
          conn.user = msg.user || '';
          if (msg.robot) conn.robot = msg.robot;
          if (msg.quiet) conn.quiet = msg.quiet;
          if (msg.device_id && msg.device_id !== store.deviceId) { store.deviceId = msg.device_id; save(); }
          setState('connected');
          if (msg.volume) { volume = { level: msg.volume.level, levels: msg.volume.levels, db: msg.volume.db }; emit('volume', volume); }
          break;
        case 'volume':
          if (msg.levels) { volume = { level: msg.level, levels: msg.levels, db: msg.db }; emit('volume', volume); }
          break;
        case 'error':
          refused = true;
          setState('refused', msg.error || 'The server refused the connection.');
          break;
        case 'ping':
          conn.deviceOnline = !!msg.device_online;
          conn.computers = msg.computers || conn.computers;
          if (msg.robot) conn.robot = msg.robot;
          send({ type: 'pong' });
          emit('status', status());
          break;
        case 'answer': {
          const p = conn.asks.get(msg.id);
          if (p) { conn.asks.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); }
          break;
        }
        case 'activity': {                       // what Notch hears / says / does (the chat shows it as it happens)
          const text = String(msg.text || '');
          if (msg.kind === 'result' || msg.kind === 'session') break;
          if (msg.kind === 'heard' && text.startsWith(`(typed on ${LABEL})`)) break;
          if (msg.kind === 'notch' && asking > 0) break;
          const entry = { id: entryId++, at: Date.now(), source: 'notch', kind: msg.kind, summary: text.slice(0, 1500), time: msg.time };
          activity.push(entry);
          if (activity.length > 150) activity.shift();
          emit('activity', entry);
          break;
        }
        case 'alert': emit('alert', msg); break;
        case 'popup': emit('popup', msg); break;
        case 'notify_rules': emit('notify_rules', msg.sources || []); break;
        case 'alert_update': emit('alert_update', msg.alert); break;
        case 'conversations_changed': case 'tracking_changed': case 'automations_changed': case 'pins_changed':
          emit(msg.type);
          break;
        case 'quiet_state':
          conn.quiet = { until: msg.until || 0, prefs: msg.prefs || {} };
          emit('quiet', conn.quiet);
          break;
        case 'robot':
          if (msg.robot) { conn.robot = msg.robot; emit('robot', msg.robot); }
          break;
        default:
      }
    };
    ws.onclose = (e) => {
      if (conn.ws !== ws) return;
      conn.ws = null;
      for (const [, p] of conn.asks) { clearTimeout(p.timer); p.resolve({ error: 'Lost the connection to Notch.' }); }
      conn.asks.clear();
      if (refused || e.code === 4401) { conn.timer = setTimeout(connect, 30000); return; }
      if (e.code === 4409) return;
      if (conn.state !== 'refused') setState('offline', 'Can\'t reach Notch right now.');
      conn.timer = setTimeout(connect, conn.retry);
      conn.retry = Math.min(conn.retry * 2, 30000);
    };
  }

  // ---------------- signing in ----------------
  async function api(path, body, session) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}) },
      body: JSON.stringify(body || {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Notch said ${res.status}.`);
    return data;
  }
  function signedIn(r, email) {
    store = { ...store, token: r.token, session: r.session || store.session || '', deviceId: r.device_id || '',
      account: r.account ? { email: r.account.email, owner: !!r.account.owner } : (store.account || (email ? { email } : null)) };
    save();
    if (store.session) { try { localStorage.setItem(SITE_SESSION, store.session); } catch { /* ignore */ } }   // heynotch.in/account too
    connect();
  }
  // signed in on heynotch.in already: make this browser one of the account's devices, no second sign-in
  async function adoptSiteSession() {
    let session = '';
    try { session = localStorage.getItem(SITE_SESSION) || ''; } catch { /* ignore */ }
    if (!session || store.token) return;
    try {
      const r = await api('/api/account/device-token', { name: LABEL, kind: 'browser' }, session);
      signedIn({ ...r, session }, '');
    } catch { /* expired: the welcome screen asks */ }
  }

  // ---------------- the page's settings (only what makes sense in a browser) ----------------
  const prefs = () => ({ theme: 'system', speakTyped: false, ...(store.settings || {}) });
  function state() {
    return {
      version: 'web', platform: 'web', web: true, selftest: false,
      settings: { ...prefs(), label: LABEL, device: 'web', serverUrl: location.origin, token: store.token || '', session: store.session ? 'yes' : '',
        account: store.account || null, deviceId: store.deviceId || '', pill: {}, folders: [], tools: {}, routines: [], paused: false, openAtLogin: false },
      status: status(), catalog: [], activity: activity.slice(-150), approvals: [], detected: {}, permissions: {}, undo: '', localApps: [],
      jobs: [], pillShortcut: '', snipShortcut: '', volume, meeting: null, meetingsAvailable: false, defaultServer: location.origin,
    };
  }

  const REPLY = { track: 'track_result', alert_action: 'alert_result', quiet: 'quiet_state', alert_prefs: 'quiet_state',
    automations: 'automations', automation_save: 'automations', automation_delete: 'automations', automation_run: 'automation_result',
    robot: 'robot', conversations_search: 'conversations_search', pins: 'pins', pin: 'pins', unpin: 'pins',
    conversation_delete: 'conversation_deleted', conversation_handoff: 'handoff_result', brief: 'brief',
    robot_ticket: 'robot_ticket', robots: 'robots', robot_release: 'robots', robot_claim: 'robots',
    voices: 'voices', voice_sample: 'voice_sample', voice_set: 'voice_set',
    notify_rules: 'notify_rules', notify_rule_set: 'notify_rules' };
  const SLOW = { automation_run: 90000, conversation_handoff: 90000, alert_action: 60000 };
  const notHere = async () => ({ error: 'That needs Notch Desktop on a computer.' });
  let volumeTest = null;

  window.notch = {
    state: async () => state(),
    setSettings: async (patch) => { store.settings = { ...prefs(), ...(patch || {}) }; save(); const s = state(); emit('state', s); return s; },
    answer: async () => false,
    ask: async (text) => {
      asking++;
      try {
        return await new Promise((resolve) => {
          if (conn.state !== 'connected') { resolve({ error: 'Not connected to Notch.' }); return; }
          const id = `w${conn.next++}`;
          const timer = setTimeout(() => { conn.asks.delete(id); resolve({ error: 'Notch took too long to answer.' }); }, 180000);
          conn.asks.set(id, { resolve, timer });
          send({ type: 'ask', id, text, speak: !!prefs().speakTyped });
        });
      } finally { setTimeout(() => { asking--; }, 1500); }
    },
    voiceStart: (id) => { if (streams()) send({ type: 'voice_start', id }); },   // the mic, streamed while you talk
    voiceChunk: (id, pcm) => { if (streams()) send({ type: 'voice_chunk', id, pcm }); },
    voiceCancel: (id) => { if (streams()) send({ type: 'voice_cancel', id }); },
    voiceEnd: (id, b64) => window.notch.askAudio(b64, streams() ? id : null),
    askAudio: async (b64, liveId) => {
      asking++;
      try {
        const id = liveId || `v${Date.now()}`;
        const answer = new Promise((resolve) => {
          const w = { type: 'answer', resolve };
          w.timer = setTimeout(() => resolve({ error: 'Notch took too long to answer.' }), 180000);
          conn.waiters.push(w);
        });
        const speak = !!prefs().speakTyped;
        let t = liveId ? await request({ type: 'voice_end', id, speak }, 'transcript', 30000) : null;
        if (!t || (t.error && /got lost/.test(t.error))) {
          t = await request({ type: 'ask_audio', id, audio: b64, format: 'wav', speak }, 'transcript', 30000);
        }
        if (t.error) return { error: t.error };
        emit('transcript', t.text);
        return await answer;
      } finally { setTimeout(() => { asking--; }, 1500); }
    },
    history: () => request({ type: 'history', limit: 80 }, 'history'),
    pairCode: async () => { const r = await request({ type: 'pair_code' }, 'pair_code'); return r.error ? r : { ...r, qr: '' }; },
    redeem: async (_address, code) => {
      try { signedIn(await api('/api/pair', { code: String(code || '').trim(), name: LABEL, kind: 'browser' }), ''); return { ok: true }; }
      catch (e) { return { error: e.message }; }
    },
    signIn: async (_address, email, password, create) => {
      if (!String(email || '').trim() || !password) return { error: 'Enter your email and password.' };
      try {
        const r = await api(`/api/account/${create ? 'signup' : 'login'}`, { email: String(email).trim(), password, name: LABEL, kind: 'browser' });
        signedIn(r, String(email).trim().toLowerCase());
        return { ok: true, email: (r.account && r.account.email) || String(email).trim().toLowerCase() };
      } catch (e) { return { error: e.message }; }
    },
    signOut: async () => {
      if (conn.state === 'connected' && store.deviceId) send({ type: 'revoke', id: store.deviceId, revoke: store.deviceId });
      if (store.session) { try { await api('/api/account/logout', {}, store.session); } catch { /* the token is forgotten anyway */ } }
      await new Promise((r) => setTimeout(r, 300));
      store = { settings: store.settings };
      save();
      remove(SITE_SESSION);
      connect();
      return { ok: true };
    },
    devices: () => request({ type: 'devices' }, 'devices'),
    revoke: (id) => request({ type: 'revoke', id }, 'devices'),
    reconnect: async () => { connect(); return state(); },
    setVolume: async (body) => {
      if (conn.state !== 'connected') return false;
      const b = body && body.level != null ? { level: Number(body.level) } : { step: Number(body && body.step) > 0 ? 1 : -1 };
      send({ type: 'volume', ...b });
      clearTimeout(volumeTest);
      volumeTest = setTimeout(() => send({ type: 'volume', test: true }), 700);
      return true;
    },
    conversations: () => request({ type: 'conversations', limit: 150 }, 'conversations'),
    conversation: (id) => request({ type: 'conversation', id }, 'conversation'),
    alerts: () => request({ type: 'alerts', limit: 100 }, 'alerts'),
    tracking: () => request({ type: 'tracking' }, 'tracking'),
    server: (msg) => {
      const type = msg && REPLY[msg.type];
      if (!type) return Promise.resolve({ error: 'Not something the window can ask.' });
      return request({ ...msg }, type, SLOW[msg.type] || 15000);
    },
    bleScan: async () => (typeof window.notchBleRequest === 'function' ? window.notchBleRequest() : { error: 'No Bluetooth here.' }),
    bleFound: async () => {},
    // only on a computer
    undo: async () => 'Nothing to undo here.', runRoutine: notHere, addFolder: notHere, pickFolder: async () => null, pickFile: async () => null,
    openPermission: async () => state(), openLogs: async () => {}, files: async () => [], openFile: notHere, revealFile: notHere,
    dragFiles: () => {}, dropAction: notHere, pathFor: () => '', snip: notHere, meetingStart: notHere, meetingStop: notHere,
    whatsapp: async () => ({ available: false }), whatsappEnable: notHere, whatsappLogout: notHere, whatsappLink: notHere, whatsappImport: notHere,
    // events
    onWhatsapp: on('whatsapp'), onAlertUpdate: on('alert_update'), onAutomationsChanged: on('automations_changed'), onPinsChanged: on('pins_changed'),
    onQuiet: on('quiet'), onRobot: on('robot'), onMeeting: on('meeting'), onAlert: on('alert'), onPopup: on('popup'), onNotifyRules: on('notify_rules'), onConversationsChanged: on('conversations_changed'),
    onTrackingChanged: on('tracking_changed'), onFilesChanged: on('files_changed'), onNav: on('nav'), onVolume: on('volume'), onStatus: on('status'),
    onActivity: on('activity'), onApprovals: on('approvals'), onState: on('state'), onTranscript: on('transcript'),
    onTheme: (fn) => {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const h = () => fn(mq.matches);
      mq.addEventListener('change', h);
      return () => mq.removeEventListener('change', h);
    },
  };

  document.documentElement.classList.add('web');
  connect();
  adoptSiteSession();
})();
