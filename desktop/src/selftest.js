// Self-test: NOTCH_SELFTEST=1 npx electron .
// Runs the file / convert / app tools against a throwaway folder (never your real files), checks the
// connection if a server is reachable, saves a screenshot of the window, prints a report and quits.
// NOTCH_SNAPSHOT=/path/shot.png sets where the window screenshot goes; NOTCH_SERVER=http://... the server.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { findApp } = require('./tools/apps');

module.exports.run = async ({ app, win, settings, conn, runTool, state, pill, dropAction, approve }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notch-selftest-'));
  const real = fs.realpathSync(dir);
  const allow = {};
  require('./tools').all().forEach((t) => { allow[t.name] = 'allow'; });
  settings.data = { ...settings.data, folders: [real], tools: allow };
  const report = [];
  const step = async (name, args, expect) => {
    const r = await runTool(name, args);
    const pass = expect ? expect(r) : r.ok;
    report.push({ pass, name, args: JSON.stringify(args).slice(0, 120), output: r.output.slice(0, 300) });
  };
  const exists = (f) => fs.existsSync(path.join(real, f));

  // sample files
  await sharp({ create: { width: 320, height: 200, channels: 3, background: '#e8622c' } }).png().toFile(path.join(real, 'photo.png'));
  await sharp({ create: { width: 120, height: 90, channels: 3, background: '#2f8f5b' } }).jpeg().toFile(path.join(real, 'snap.jpg'));
  fs.writeFileSync(path.join(real, 'notes.md'), '# Shopping list\n\n- PLA filament\n- M3 screws\n\n**Due** Friday.\n');
  fs.writeFileSync(path.join(real, 'readme.txt'), 'Plain text file.\nSecond line.\n');
  fs.writeFileSync(path.join(real, 'part.stl'), 'solid x\nendsolid x\n');
  fs.writeFileSync(path.join(real, 'archive.zip'), 'PK');
  const portable = !!process.env.NOTCH_PORTABLE;      // Mac-only helpers off: the paths Windows uses
  if (portable) {                                     // a real HEIC photo to decode without macOS
    await new Promise((resolve) => require('child_process').execFile('sips', ['-s', 'format', 'heic',
      path.join(real, 'photo.png'), '--out', path.join(real, 'iphone.heic')], resolve));
  }

  await step('list_folder', { path: real });
  await step('find_files', { name: 'photo', folder: real }, (r) => r.ok && r.output.includes('photo.png'));
  await step('find_files', { kind: 'image', folder: real }, (r) => r.ok && r.output.includes('snap.jpg'));
  await step('convert_file', { paths: [path.join(real, 'photo.png')], to: 'jpg' }, (r) => r.ok && exists('photo.jpg'));
  await step('convert_file', { paths: [path.join(real, 'photo.png')], to: 'webp' }, (r) => r.ok && exists('photo.webp'));
  await step('convert_file', { paths: [path.join(real, 'photo.png'), path.join(real, 'snap.jpg')], to: 'pdf' }, (r) => r.ok && exists('photo and 1 more.pdf'));
  await step('convert_file', { paths: [path.join(real, 'notes.md')], to: 'pdf' }, (r) => r.ok && exists('notes.pdf'));
  await step('convert_file', { paths: [path.join(real, 'notes.md')], to: 'docx' }, (r) => r.ok && exists('notes.docx'));
  await step('convert_file', { paths: [path.join(real, 'notes.pdf')], to: 'png' }, (r) => r.ok && exists('notes.png'));
  await step('convert_file', { paths: [path.join(real, 'photo and 1 more.pdf')], to: 'jpg' },
    (r) => r.ok && exists('photo and 1 more page 1.jpg') && exists('photo and 1 more page 2.jpg'));
  await step('convert_file', { paths: [path.join(real, 'snap.jpg')], to: 'bmp' }, (r) => r.ok && exists('snap.bmp'));
  await step('convert_file', { paths: [path.join(real, 'snap.bmp')], to: 'png' }, (r) => r.ok && exists('snap.png'));
  await step('convert_file', { paths: [path.join(real, 'readme.txt')], to: 'pdf' }, (r) => r.ok && exists('readme.pdf'));
  if (portable) {
    await step('convert_file', { paths: [path.join(real, 'iphone.heic')], to: 'jpg' }, (r) => r.ok && exists('iphone.jpg'));
    await step('resize_image', { paths: [path.join(real, 'iphone.heic')], percent: 50 }, (r) => r.ok && r.output.includes('160x100'));
    await step('convert_file', { paths: [path.join(real, 'photo.png')], to: 'heic' }, (r) => !r.ok && r.output.includes('needs a Mac'));
  } else {
    await step('convert_file', { paths: [path.join(real, 'photo.png')], to: 'heic' }, (r) => r.ok && exists('photo.heic'));
    await step('resize_image', { paths: [path.join(real, 'photo.heic')], percent: 50 }, (r) => r.ok && r.output.includes('160x100'));
  }
  await step('resize_image', { paths: [path.join(real, 'photo.png')], max_side: 100, format: 'jpg', quality: 70 }, (r) => r.ok && r.output.includes('100x63'));
  // a macOS screenshot name (narrow no-break space before PM), asked for with a plain space
  await sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } }).png().toFile(path.join(real, 'Screenshot 2026-12-12 at 10.09.10\u202fPM.png'));
  await step('convert_file', { paths: [path.join(real, 'Screenshot 2026-12-12 at 10.09.10 PM.png')], to: 'jpg' },
    (r) => r.ok && exists('Screenshot 2026-12-12 at 10.09.10\u202fPM.jpg'));
  // a big plain-text log (about 4 MB) to PDF: straight through, no pandoc, well inside the time limit
  fs.writeFileSync(path.join(real, 'big.txt'), Array.from({ length: 30000 }, (_, i) => `${i} 2026-12-10 01:25:00 bt: HCI event 0x0e len 0x04 <data & more> ${'x'.repeat(80)}`).join('\n'));
  const t0 = Date.now();
  await step('convert_file', { paths: [path.join(real, 'big.txt')], to: 'pdf' }, (r) => r.ok && exists('big.pdf') && Date.now() - t0 < 30000);
  report[report.length - 1].output += ` (${((Date.now() - t0) / 1000).toFixed(1)} s)`;
  await step('upscale_image', { paths: [path.join(real, 'snap.jpg')], scale: 2 }, (r) => r.ok && exists('snap-upscaled-2x.png'));
  await step('read_file', { path: path.join(real, 'notes.md') }, (r) => r.ok && r.output.includes('Shopping list'));
  await step('read_file', { path: path.join(real, 'notes.pdf') }, (r) => r.ok && r.output.includes('PLA filament'));
  await step('read_file', { path: path.join(real, 'notes.docx') }, (r) => r.ok && r.output.includes('M3 screws'));
  await step('view_images', { paths: [path.join(real, 'photo.png')] }, (r) => r.ok && r.images && r.images.length === 1 && r.images[0].data.length > 100);
  await step('make_folder', { path: path.join(real, 'Projects/Notch') }, (r) => r.ok && exists('Projects/Notch'));
  await step('rename_file', { path: path.join(real, 'readme.txt'), new_name: 'read me first' }, (r) => r.ok && exists('read me first.txt'));
  await step('move_files', { paths: [path.join(real, 'part.stl')], destination: path.join(real, 'Projects/Notch') }, (r) => r.ok && exists('Projects/Notch/part.stl'));
  await step('undo_last_change', {}, (r) => r.ok && exists('part.stl'));
  await step('organize_folder', { path: real }, (r) => r.ok && r.output.startsWith('Plan') && exists('photo.png'));
  await step('organize_folder', { path: real, apply: true }, (r) => r.ok && exists('Images/photo.png') && exists('3D Models/part.stl'));
  await step('undo_last_change', {}, (r) => r.ok && exists('photo.png') && !exists('Images'));
  await step('list_folder', { path: '~/Library' }, (r) => !r.ok && r.output.includes('outside'));
  settings.data.folders = [real, require('os').homedir()];          // home allowed: Library still off limits
  await step('list_folder', { path: '~/Library/Preferences' }, (r) => !r.ok && r.output.includes('app data'));
  settings.data.folders = [real];
  await step('list_folder', { path: 'downloads' }, (r) => !r.ok && r.output.replace(/\\/g, '/').includes(require('electron').app.getPath('downloads').replace(require('os').homedir(), '~').replace(/\\/g, '/')));
  await step('list_folder', { path: path.join(real, '.hidden') }, (r) => !r.ok && r.output.includes('hidden'));
  await step('open', { target: path.join(real, 'x.command') }, (r) => !r.ok);
  const { clipboard } = require('electron');
  const savedClip = clipboard.readText();
  await step('clipboard', { action: 'write', text: 'notch selftest' });
  await step('clipboard', { action: 'read' }, (r) => r.ok && r.output === 'notch selftest');
  clipboard.writeText(savedClip);
  await step('front_window', {}, (r) => r.ok && r.output.includes('app'));
  // second brain, with a stand-in "claude" that prints Claude Code's stream format
  const lines = ['{"type":"system","subtype":"init","session_id":"s-test"}',
    '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x/main.py"}}]}}',
    '{"type":"result","subtype":"success","is_error":false,"result":"Summarised the notes.","session_id":"s-test"}'];
  // Windows can't run a #!/bin/sh script (spawn EFTYPE): there the stand-in is a .cmd, as npm's claude is
  const fake = path.join(real, process.platform === 'win32' ? 'fake-claude.cmd' : 'fake-claude.sh');
  fs.writeFileSync(fake, process.platform === 'win32'
    ? '@echo off\r\nmore > nul\r\n' + lines.map((l) => `echo ${l}\r\n`).join('')
    : '#!/bin/sh\ncat > /dev/null\n' + lines.map((l) => `echo '${l}'\n`).join(''));
  fs.chmodSync(fake, 0o755);
  settings.data.secondBrain = { ...(settings.data.secondBrain || {}), default: 'claude', folder: real,
    claude: { ...((settings.data.secondBrain || {}).claude || {}), path: fake, fusion: false } };
  await step('hand_off', { task: 'Summarise notes.md' }, (r) => r.ok && /job #\d+/.test(r.output));
  await new Promise((r) => setTimeout(r, 2500));
  await step('jobs', {}, (r) => r.ok && /Summarised the notes/.test(r.output));
  await step('run_routine', { name: 'nope' }, (r) => r.ok && r.output.startsWith('No routine'));

  for (const [q, want] of [['fusion', 'Autodesk Fusion'], ['chrome', 'Google Chrome'], ['vs code', 'Visual Studio Code'],
    ['whatsapp', 'WhatsApp'], ['bambu studio', 'BambuStudio'], ['kicad', 'KiCad'], ['system settings', 'System Settings']]) {
    const { best } = await findApp(q, settings.data.appAliases);
    report.push({ pass: !!best && best.name === want, name: 'findApp', args: q, output: best ? best.name : '(none)' });
  }

  // the notch pill: Notch asking through the screen, and when captions show
  if (pill) {
    const T = require('./pill');
    const soon = (type, answer) => setTimeout(() => {
      const r = pill.s.requests.find((x) => x.type === type);
      if (r) pill.act('answer', { id: r.id, ...answer });
    }, 400);
    soon('files', { paths: [path.join(real, 'snap.jpg')] });
    await step('ask_for_files', { purpose: 'to resize', kinds: 'images' }, (r) => r.ok && r.output.includes('snap.jpg'));
    soon('choice', { choice: '1080 px' });
    await step('ask_choice', { question: 'What size?', options: ['Half size', '1080 px'] }, (r) => r.ok && r.output.includes('1080 px'));
    soon('files', { cancel: true });
    await step('ask_for_files', {}, (r) => r.ok && r.output.includes('closed the drop zone'));
    await step('show_on_screen', { title: 'Wi-Fi', text: 'kokoon-5g' }, (r) => r.ok && pill.s.card && pill.s.card.title === 'Wi-Fi');
    pill.act('dismiss', { what: 'card' });
    const check = (name, pass, output = '') => report.push({ pass: !!pass, name: `pill: ${name}`, args: '', output: String(output) });
    check('tidy heard', T.tidyHeard('Hey Notch, resize these   (2.1s of audio, speech-to-text 300 ms)') === 'resize these',
      T.tidyHeard('Hey Notch, resize these   (2.1s of audio, speech-to-text 300 ms)'));
    check('tidy reply', T.tidyReply('[happy] Done, boss.   (thinking 900 ms, 2 calls)') === 'Done, boss.', T.tidyReply('[happy] Done, boss.   (thinking 900 ms, 2 calls)'));
    pill.userActive = () => true;                       // as if he's at the computer
    pill.heard("what's the weather like   (1.0s of audio, speech-to-text 200 ms)", 'voice');
    const hidden = !pill.s.ex.visible;
    pill.reply('[happy] Sunny and 31 degrees.');
    check('normal talk stays off the screen', hidden && !pill.s.ex.visible && !pill.s.dot);
    pill.heard('give me the bambu link', 'voice');
    pill.reply('[happy] Here it is: https://bambulab.com/en/download/studio');
    check('a link waits behind the eyes (dot)', !pill.s.ex.visible && pill.s.dot);
    pill.s.dot = false;
    pill.heard('resize the photos on my desktop', 'voice');
    check('"desktop" shows captions', pill.s.ex.visible);
    pill.reply('[happy] Which photos, boss?');
    pill.heard('the ones from today   (1.0s of audio, speech-to-text 200 ms)', 'voice');
    check('the follow-up within a minute is captioned', pill.s.ex.visible);
    pill.reply('[happy] On it.');
    pill.lastComputer = 0;
    pill.heard('play some music', 'voice');
    pill.toolStart('t1', 'Open Spotify');
    check('a tool on this computer turns captions on', pill.s.ex.visible && pill.s.ex.computer);
    pill.toolEnd('t1', 'open', { ok: true });
    pill.reply('[happy] Playing.');
    pill.heard('tell me a joke', 'voice');
    pill.reply('[playful] Why did the robot go on a diet? Too many bytes!');
    check('normal talk right after a job stays off the screen', !pill.s.ex.visible);
    pill.heard('and another one', 'voice');
    pill.reply('[playful] Fine, one more.');
    check('...and keeps staying off it', !pill.s.ex.visible);
    pill.lastComputer = 0;
    pill.heard('what time is it', 'phone');
    pill.reply('[happy] Five past ten.');
    check('phone questions stay off this screen', !pill.s.ex.visible);
    // he keeps talking while a job runs: the job stays on screen, each reply finds its own question
    pill.lastComputer = 0;
    pill.heard('convert bt.txt on my desktop to pdf', 'voice');
    const job = pill.s.ex;
    job.at = Date.now() - 120000;
    pill.toolStart('b1', 'Convert 1 file(s) to PDF');
    pill.heard('yeh', 'voice');
    pill.ignored();
    pill.heard('because actually', 'voice');
    check('talk during a job doesn\'t replace it', pill.s.ex === job && job.visible);
    pill.reply('[neutral] Because actually what?   (thinking 900 ms)');
    check('the quick reply goes to the quick question', pill.s.ex === job && !job.done
      && pill.s.recent.some((x) => x.heard === 'because actually' && x.reply === 'Because actually what?'));
    pill.toolEnd('b1', 'convert_file', { ok: true, files: [] });
    pill.reply('[happy] Done, bt.pdf is on your desktop.   (thinking 120000 ms)');
    check('the job\'s reply lands on the job', job.done && job.reply === 'Done, bt.pdf is on your desktop.');
    // clicking outside the pill (it loses focus) closes what's open, but not what's waiting for his answer
    const blur = async () => { pill.win.webContents.send('pill:blur'); await new Promise((res) => setTimeout(res, 300)); };
    await new Promise((res) => setTimeout(res, 800));         // the pill page has loaded
    pill.s.connected = true;
    pill.openPeek(false);
    await blur();
    check('outside click closes the peek', !pill.s.peek);
    pill.showCard({ title: 'Test', text: 'hello' });
    await blur();
    check('outside click closes a card', !pill.s.card);
    pill.showResult({ title: 'Resized 1 file', files: [path.join(real, 'photo.png')] });
    await blur();
    check('outside click closes a result', !pill.s.result);
    pill.act('dropped', { paths: [path.join(real, 'photo.png')] });
    await blur();
    check('outside click closes the dropped-files menu', !pill.s.drop);
    const snipPng = path.join(real, 'snip.png');
    await sharp({ create: { width: 300, height: 120, channels: 3, background: '#3355aa' } }).png().toFile(snipPng);
    pill.showSnip(snipPng);
    await new Promise((res) => setTimeout(res, 1700));      // past the hand-over grace
    pill.outsideClick(pill.geo.centre + 600, 500);            // what the click helper reports for a click elsewhere
    await new Promise((res) => setTimeout(res, 400));
    check('outside click closes a snip', !pill.s.snip);
    pill.showSnip(snipPng);
    await new Promise((res) => setTimeout(res, 500));
    pill.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    pill.win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await new Promise((res) => setTimeout(res, 400));
    check('Esc closes a snip', !pill.s.snip);
    // asked in the window: the notch shows the steps and ends them with the answer; the next request starts clean
    const w1 = pill.heard('convert this to PDF', 'window');
    pill.toolStart('win1', 'Convert 1 file to PDF');
    pill.toolEnd('win1', 'convert_file', { ok: true, files: [] });
    pill.settle(w1, 'Done, it is on your desktop.');
    check('window question: its steps end with the answer (no dots left)', w1.done && !w1.thinking);
    const w2 = pill.heard('what is on my screen', 'window');
    pill.toolStart('win2', 'Look at the screen');
    check('the next request shows only its own steps', pill.s.ex === w2 && w2.steps.length === 1 && w2.steps[0].title === 'Look at the screen',
      JSON.stringify(pill.s.ex && pill.s.ex.steps.map((x) => x.title)));
    pill.finishMs = 300;                                   // an answer that never comes
    pill.toolEnd('win2', 'screenshot', { ok: true });
    await new Promise((res) => setTimeout(res, 700));
    check('no answer: the steps finish by themselves (no spinner left)', w2.done && !w2.thinking);
    pill.finishMs = 60000;
    // several steps in one request: the notch shows the one going on now
    const w3 = pill.heard('tidy my downloads and make a pdf', 'here');
    pill.toolStart('s1', 'Read the selected files'); pill.toolEnd('s1', 'selected_files', { ok: true });
    pill.toolStart('s2', 'Convert 1 file(s) to PDF');
    await new Promise((res) => setTimeout(res, 500));
    const shown = await pill.win.webContents.executeJavaScript("[...document.querySelectorAll('#body .step')].map((x) => x.textContent.trim())");
    check('the notch shows only the current step', shown.length === 1 && /Convert/.test(shown[0]), JSON.stringify(shown));
    pill.toolEnd('s2', 'convert_file', { ok: true, files: [] });
    pill.settle(w3, 'Done.');
    pill.act('dismiss', { what: 'caption' });
    // clicking the notch: the face first, chat only when he clicks it (or types)
    pill.act('glance');
    check('clicking the notch shows the face, not the chat', pill.s.glance && !pill.s.peek);
    check('no old history: the face, no chat yet', !pill.s.session);
    await pill.act('ask', { text: 'hello notch' });          // no server in the test: the reply is an error line
    const inChat = pill.s.recent.filter((x) => pill.s.session && x.at >= pill.s.session.started);
    check('sending from the face starts a chat with just that message', pill.s.peek && !pill.s.glance && inChat.length === 1
      && inChat[0].heard === 'hello notch', JSON.stringify(inChat.map((x) => x.heard)));
    pill.act('dismiss', { what: 'peek' });
    pill.act('glance');
    check('reopening within 3 minutes shows the chat again', pill.s.peek && !pill.s.glance);
    pill.act('dismiss', { what: 'peek' });
    pill.s.session.last = Date.now() - 4 * 60 * 1000;
    pill.act('glance');
    check('after 3 minutes it is back to the face', pill.s.glance && !pill.s.peek && !pill.s.session);
    pill.act('dismiss', { what: 'glance' });
    await pill.act('ask', { text: 'second chat' });
    pill.act('openApp');
    check('expanding into the window closes the notch', !pill.s.peek && !pill.s.glance);
    await new Promise((res) => setTimeout(res, 1500));      // the window finishes opening (it takes the focus)…
    win.hide();                                             // …then out of the way of the next checks
    pill.s.session = null;                                  // the next checks start from the plain face
    // a click anywhere else on the screen (what the click helper reports) closes it; a click on it doesn't
    pill.act('glance');
    await new Promise((res) => setTimeout(res, 500));
    const b = pill.win.getBounds();
    pill.outsideClick(b.x + Math.round(b.width / 2), b.y + 12);
    await new Promise((res) => setTimeout(res, 300));
    check('a click on the pill keeps it open', pill.s.glance);
    pill.outsideClick(b.x + b.width + 300, b.y + 400);
    await new Promise((res) => setTimeout(res, 300));
    check('a click anywhere else closes it', !pill.s.glance);
    const waitFiles = pill.askFiles({ purpose: 'to resize', kinds: 'images', multiple: true, seconds: 30 });
    await blur();
    check('outside click keeps the drop zone (he may be in Finder)', pill.s.requests.length === 1);
    pill.act('answer', { id: pill.s.requests[0].id, cancel: true });
    await waitFiles;
    const r = await dropAction('resize:50', [path.join(real, 'photo.png')]);
    check('drop > Half size makes a result card', r.ok && pill.s.result && pill.s.result.files.length === 1 && exists('photo-160x100.png'),
      pill.s.result ? JSON.stringify(pill.s.result.files.map((f) => f.name)) : r.output);
    pill.act('dismiss', { what: 'result' });
  }

  // connection: wait up to 8 s for the server
  if (process.env.NOTCH_SERVER) {
    for (let i = 0; i < 40 && conn.status().state !== 'connected'; i++) await new Promise((r) => setTimeout(r, 200));
    const st = conn.status();
    report.push({ pass: st.state === 'connected', name: 'connect', args: process.env.NOTCH_SERVER, output: `${st.state} ${st.error}` });
    if (process.env.NOTCH_ASK && st.state === 'connected') {
      for (const q of process.env.NOTCH_ASK.split('||')) {
        const text = q.replace(/\{dir\}/g, real);
        const ans = await conn.ask(text);
        report.push({ pass: !ans.error, name: 'ask', args: text, output: JSON.stringify(ans).slice(0, 700) });
      }
    }
    if (st.state === 'connected' && process.env.NOTCH_CONTROLS) await controls();
  }

  // The controls (PROTOCOL.md section 3) from this computer's side, against a test server: a "phone" answers an
  // approval waiting here, switches a folder rule; the window's bridge sets quiet hours and reads pins; a question
  // goes with a picture. NOTCH_CONTROLS=1 (it asks the real brain one question).
  async function controls() {
    const WebSocket = require('ws');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const check = (name, pass, output = '') => report.push({ pass: !!pass, name, args: '', output: String(output).slice(0, 300) });
    const phone = new WebSocket(conn.url);
    const inbox = [];
    phone.on('message', (m) => { try { inbox.push(JSON.parse(m.toString())); } catch { /* binary */ } });
    await new Promise((r) => phone.on('open', r));
    phone.send(JSON.stringify({ type: 'hello', device: 'selftest-phone', label: 'Test Phone', kind: 'web', tools: [] }));
    const wait = async (pred, ms = 10000) => {
      for (let t = 0; t < ms; t += 50) { const i = inbox.findIndex(pred); if (i >= 0) return inbox.splice(i, 1)[0]; await sleep(50); }
      return null;
    };
    await wait((j) => j.type === 'welcome');
    // 1. an approval here, answered on the phone
    const answer = approve({ tool: 'trash_files', summary: 'Move test.txt to the Trash', seconds: 30 });
    const al = await wait((j) => j.type === 'alert' && j.kind === 'approval' && j.approval_id);
    phone.send(JSON.stringify({ type: 'alert_action', id: al && al.id, action: 'allow' }));
    const yes = await Promise.race([answer, sleep(8000).then(() => 'timeout')]);
    check('approval answered on the phone reaches this computer', yes === true, `alert ${al && al.approval_id}, answer ${yes}`);
    // 2. one that times out here shows as expired on the phone
    const late = approve({ tool: 'trash_files', summary: 'Nobody answers this', seconds: 1 });
    const al2 = await wait((j) => j.type === 'alert' && j.kind === 'approval' && j.text === 'Nobody answers this');
    await late;
    const up = await wait((j) => j.type === 'alert_update' && j.alert && al2 && j.alert.id === al2.id);
    check('approval that timed out here shows expired everywhere', up && up.alert.state === 'expired', up && up.alert.result);
    // 3. a folder rule switched off from the phone
    settings.data.watchRules = [{ id: 'wtest', folder: real, match: {}, action: 'open', enabled: true }];
    phone.send(JSON.stringify({ type: 'track', action: 'toggle_rule', computer: settings.get().label, id: 'wtest', enabled: false }));
    await wait((j) => j.type === 'track_result');
    await sleep(600);
    check('folder rule switched from the phone', settings.get().watchRules[0].enabled === false);
    settings.data.watchRules = [];
    // 4. the window's bridge
    const js = (code) => win.webContents.executeJavaScript(code);
    const q = await js(`notch.server({ type: 'quiet', until: ${Date.now() / 1000 + 600} })`);
    await sleep(300);
    check('window: quiet hours on (and this computer hears it)', q && q.until > 0 && conn.quiet.until > 0, JSON.stringify(q).slice(0, 120));
    await js("notch.server({ type: 'quiet', until: 0 })");
    const pins = await js("notch.server({ type: 'pins' })");
    check('window: pins', pins && Array.isArray(pins.items), JSON.stringify(pins).slice(0, 120));
    const bad = await js("notch.server({ type: 'restart_everything' })");
    check('window: only the allowed messages', bad && bad.error);
    // 5. a question with a picture (snip and ask)
    const red = await sharp({ create: { width: 200, height: 200, channels: 3, background: '#d42020' } }).png().toBuffer();
    const ans = await conn.ask('What colour is this square? One word.', false, [{ media_type: 'image/png', data: red.toString('base64') }]);
    check('ask with a picture', !ans.error && /red/i.test(ans.text || ''), ans.error || ans.text);
    phone.close();
    // 6. Notch about to send a WhatsApp message (the test server has a fake WhatsApp that only logs): the card shows
    //    in the notch while he's at this computer, and "Don't send" from the notch reaches the server
    if (process.env.NOTCH_SENDCARD) {
      pill.userActive = () => true;
      const asked = conn.ask('Send a WhatsApp message to Mom saying test from the desktop self-test');
      let req = null;
      for (let t = 0; t < 60 && !req; t++) { await sleep(500); req = pill.s.requests.find((x) => String(x.id).startsWith('srv:')); }
      check('send card shows in the notch', req && req.tool === 'send' && /Mom/.test(req.summary), req && req.summary);
      await asked;
      if (req) {
        await pill.act('answer', { id: req.id, yes: false });
        await sleep(1500);
        check('"Don\'t send" from the notch closes it', !pill.s.requests.some((x) => x.id === req.id));
      }
    }
    // 7. WhatsApp on this computer (NOTCH_WA_BRIDGE = a stand-in bridge): link, a message, a reply, a search, unlink
    if (process.env.NOTCH_WA_BRIDGE) {
      const wa = require('./tools').loaded.whatsapp;
      const mock = (pathname, body) => fetch(`http://127.0.0.1:${wa._test.port()}${pathname}`, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
      const until = async (fn, ms = 8000) => { for (let t = 0; t < ms; t += 200) { if (fn()) return true; await sleep(200); } return false; };
      const ph = new WebSocket(conn.url);
      const box = [];
      ph.on('message', (m) => { try { box.push(JSON.parse(m.toString())); } catch { /* binary */ } });
      await new Promise((r) => ph.on('open', r));
      ph.send(JSON.stringify({ type: 'hello', device: 'selftest-phone2', label: 'Test Phone 2', kind: 'web', tools: [] }));
      const pwait = async (p, ms = 10000) => { for (let t = 0; t < ms; t += 100) { const i = box.findIndex(p); if (i >= 0) return box.splice(i, 1)[0]; await sleep(100); } return null; };
      await pwait((j) => j.type === 'welcome');
      settings.data.whatsapp = { enabled: true };
      wa.settingsChanged();
      await until(() => wa.status().qr);
      const page = await js('notch.whatsapp()');
      check('WhatsApp: switched on, a code to scan', wa.status().qr && /^data:image\/png/.test(page.qrImage || ''), wa.status().error);
      await mock('/api/test/link', {});
      await until(() => wa.status().connected);
      const defs = require('./tools').definitions(settings.get()).map((t) => t.name);
      await sleep(800);
      ph.send(JSON.stringify({ type: 'tracking' }));
      const tr = await pwait((j) => j.type === 'tracking');
      const wd = tr && tr.watching.find((w) => w.id === 'wa-direct');
      check('WhatsApp: linked, tools for Notch, the server knows it\'s here', wa.status().connected && defs.includes('whatsapp_send_message')
        && wd && wd.detail.includes(settings.get().label), wd && wd.detail);
      await mock('/api/test/message', { text: 'Are you coming for dinner?', chat_name: 'Mom' });
      const al = await pwait((j) => j.type === 'alert' && j.kind === 'whatsapp' && j.title === 'Mom');
      check('WhatsApp: a message here becomes an alert everywhere', al && /dinner/.test(al.text));
      if (al) {
        ph.send(JSON.stringify({ type: 'alert_action', id: al.id, action: 'reply', text: 'Yes, by 8' }));
        const rr = await pwait((j) => j.type === 'alert_result' && j.id === al.id);
        const sentNow = await mock('/api/test/sent');
        check('WhatsApp: a reply from the phone goes out from this computer', rr && rr.ok && sentNow.some((x) => x.message === 'Yes, by 8'), rr && (rr.text || rr.error));
      }
      const found = await runTool('whatsapp_search_contacts', { query: 'ravi' });
      check('WhatsApp: Notch can find people', found.ok && /Ravi Kumar/.test(found.output), found.output);
      await js('notch.whatsappLogout()');
      await until(() => !wa.status().linked);
      check('WhatsApp: unlink', !wa.status().linked && !require('./tools').definitions(settings.get()).some((t) => t.name.startsWith('whatsapp_')));
      settings.data.whatsapp = { enabled: false };
      wa.settingsChanged();
      ph.close();
    }
    // 8. offline: Home keeps showing what Notch said last time (Keeping track of, Remembering), controls greyed out
    await js("document.querySelector('[data-view=home]').click()");
    await sleep(2500);
    const before = await js("[...document.querySelectorAll('#home .hhead span:first-child')].map((x) => x.textContent).join('|')");
    conn.stop();
    await sleep(1500);
    const off = await js(`({ cls: document.getElementById('home').classList.contains('offline'), text: document.getElementById('home').innerText,
      heads: [...document.querySelectorAll('#home .hhead span:first-child')].map((x) => x.textContent).join('|') })`);
    check('offline: Home still shows Keeping track of and Remembering', off.cls && /Offline · updated/.test(off.text)
      && /Keeping track of/.test(off.heads) && /Remembering/.test(off.heads), `online: ${before} / offline: ${off.heads}`);
    conn.start();
    for (let i = 0; i < 40 && conn.status().state !== 'connected'; i++) await sleep(200);
    await sleep(1500);
    check('back online: Home live again', !(await js("document.getElementById('home').classList.contains('offline')")));
  }

  // window screenshot
  // The welcome screen of a computer that isn't signed in (NOTCH_SIGNIN="email password", at NOTCH_DEFAULT_SERVER, a
  // test server with no accounts): make the account, step 2 "Connect your Notch", skip, sign out (refused, welcome
  // again), wrong password, sign in again.
  if (process.env.NOTCH_SIGNIN) {
    const js = (code) => win.webContents.executeJavaScript(code);
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const check = (name, pass, output = '') => report.push({ pass: !!pass, name: `account: ${name}`, args: '', output: String(output).slice(0, 300) });
    const shot = async (name) => {
      if (!process.env.NOTCH_SNAPSHOT) return;
      await pause(500); win.webContents.invalidate(); await pause(150);
      fs.writeFileSync(process.env.NOTCH_SNAPSHOT.replace(/\.png$/, `-${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    const [email, password] = process.env.NOTCH_SIGNIN.split(' ');
    const waitFor = async (expr, ms = 10000) => { for (let i = 0; i < ms / 250; i++) { if (await js(expr)) return true; await pause(250); } return false; };
    win.setSize(1000, 680); win.webContents.setBackgroundThrottling(false); win.showInactive();
    check('not signed in: only the welcome screen', await waitFor("!!document.getElementById('welcome') && !!document.getElementById('obEmail')"),
      await js("(document.getElementById('welcome') || {}).textContent || ''"));
    await shot('welcome');
    await js("document.querySelector('#welcome [data-signmode=up]').click()");
    await pause(400);
    await shot('welcome-create');
    await js(`document.getElementById('obEmail').value = ${JSON.stringify(email)}; document.getElementById('obPass').value = ${JSON.stringify(password)}; document.getElementById('obGo').click()`);
    for (let i = 0; i < 40 && conn.status().state !== 'connected'; i++) await pause(250);
    const st = settings.get();
    check('made the account and connected', conn.status().state === 'connected' && st.account && st.account.email === email && !!st.token && !!st.deviceId,
      `${conn.status().state} · ${st.account && st.account.email} · token ${st.token ? 'yes' : 'no'}`);
    check('step 2: connect your Notch (none in the account)', await waitFor("/Connect your Notch/.test((document.getElementById('welcome') || {}).textContent || '')"));
    await shot('welcome-connect');
    await js("document.getElementById('obSkip').click()");
    check('skip: the app, with "Connect your Notch" on Home', await waitFor("!document.getElementById('welcome') && !!document.getElementById('robFind')"));
    await js("document.querySelector('[data-view=settings]').click()");
    await pause(300);
    await js("document.querySelector('[data-s=pairing]').click()");
    await pause(500);
    check('Settings shows who is signed in', await js(`document.getElementById('scontent').textContent.includes(${JSON.stringify(email)})`));
    await js("document.getElementById('sSignOut').click()");
    await pause(300);
    await js("document.getElementById('mSignOut').click()");
    for (let i = 0; i < 40 && conn.status().state === 'connected'; i++) await pause(250);
    await pause(1500);
    const so = settings.get();
    check('signed out: token gone, the server turns this computer away', !so.token && !so.account && conn.status().state === 'refused', `${conn.status().state} · ${conn.status().error}`);
    check('signed out: the welcome screen again', await waitFor("!!document.getElementById('obEmail')"));
    await js(`document.getElementById('obEmail').value = ${JSON.stringify(email)}; document.getElementById('obPass').value = 'wrong-password'; document.getElementById('obGo').click()`);
    check('a wrong password says so', await waitFor("!document.getElementById('obErr').hidden && /wrong/i.test(document.getElementById('obErr').textContent)"));
    await shot('welcome-wrong');
    await js(`document.getElementById('obPass').value = ${JSON.stringify(password)}; document.getElementById('obGo').click()`);
    for (let i = 0; i < 40 && conn.status().state !== 'connected'; i++) await pause(250);
    check('signed in again', conn.status().state === 'connected' && (settings.get().account || {}).email === email);
    await waitFor("/Connect your Notch/.test((document.getElementById('welcome') || {}).textContent || '')", 5000);
    await js("document.getElementById('obSkip') && document.getElementById('obSkip').click()");
    await js("document.querySelector('[data-view=home]').click()");
  }

  // Bluetooth set-up screens with a pretend robot in the page (no radio needed). NOTCH_BLETEST_ROBOT = a command that
  // signs a robot in with the ticket the app handed over (appended as the last argument), e.g. a fake robot script.
  if (process.env.NOTCH_BLETEST) {
    const js = (code) => win.webContents.executeJavaScript(code);
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const check = (name, pass, output = '') => report.push({ pass: !!pass, name: `ble: ${name}`, args: '', output: String(output).slice(0, 300) });
    const shot = async (name) => {
      if (!process.env.NOTCH_SNAPSHOT) return;
      await pause(400); win.webContents.invalidate(); await pause(150);
      fs.writeFileSync(process.env.NOTCH_SNAPSHOT.replace(/\.png$/, `-ble-${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    win.setSize(1000, 680); win.webContents.setBackgroundThrottling(false); win.showInactive();
    await js(`(() => {
      const dv = (o) => new DataView(new TextEncoder().encode(JSON.stringify(o)).buffer);
      const st = { status: { state: 'ready', why: '' }, fns: [] };
      const notify = (s) => { st.status = s; st.fns.forEach((f) => f({ target: { value: dv(s) } })); };
      const ch = {
        [BLE.info]: { readValue: async () => dv({ serial: ${JSON.stringify(process.env.NOTCH_BLETEST_SERIAL || 'NTCH-B1E001')}, fw: '2.1.0', mode: 'wifi', wifi: '' }) },
        [BLE.nets]: { readValue: async () => dv([{ s: 'Home WiFi', r: -48, l: 1 }, { s: 'Cafe', r: -66, l: 0 }, { s: 'Neighbour', r: -81, l: 1 }]) },
        [BLE.status]: { readValue: async () => dv(st.status), startNotifications: async () => {}, addEventListener: (_e, f) => st.fns.push(f) },
        [BLE.control]: { writeValueWithResponse: async (buf) => {
          const c = JSON.parse(new TextDecoder().decode(buf)); window.__bleCmds = (window.__bleCmds || []).concat([c]);
          if (c.cmd === 'scan') { notify({ state: 'scanning' }); setTimeout(() => notify({ state: 'scanned' }), 300); }
          else if (c.cmd === 'join') { notify({ state: 'joining', why: c.s }); setTimeout(() => notify(c.p === 'right-password' ? { state: 'joined', why: c.s } : { state: 'failed', why: 'Wrong password?' }), 600); }
        } },
      };
      const device = { id: 'fake', name: ${JSON.stringify('Notch-' + (process.env.NOTCH_BLETEST_SERIAL || 'NTCH-B1E001').slice(5))}, gatt: { connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async (u) => ch[u] }) }), disconnect() {} } };
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device } });
    })()`);
    await js("document.querySelector('[data-view=home]').click()");
    await pause(800);
    await js('bleLook(false)');
    await pause(1200);
    check('a new Notch nearby shows a card on Home', await js("!!document.getElementById('bleGo')"));
    await shot('card');
    await js("document.getElementById('bleGo').click()");
    await pause(2500);
    const rows = await js("document.querySelectorAll('#modalCard .wrow').length");
    check('its Wi-Fi list (3 networks + Other)', rows === 4, rows);
    await js("document.getElementById('wPass').value = 'abc'; document.querySelector('[data-peye=wPass]').click()");
    check('the eye shows the Wi-Fi password', await js("document.getElementById('wPass').type") === 'text');
    await shot('wifi');
    await js("document.querySelector('[data-peye=wPass]').click(); document.getElementById('wPass').value = ''");
    await js("document.querySelector('#modalCard .wrow').click(); document.getElementById('wPass').value = 'wrong'; document.getElementById('wGo').click()");
    await pause(2500);
    check('a wrong password says so and keeps the list', await js("(document.querySelector('#modalCard .werr') || {}).textContent || ''") === 'Wrong password?');
    await shot('wrong');
    await js("document.getElementById('wPass').value = 'right-password'; document.getElementById('wGo').click()");
    for (let i = 0; i < 20 && !(await js("(window.__bleCmds || []).some((c) => c.cmd === 'join' && c.p === 'right-password')")); i++) await pause(300);
    const join = await js("(window.__bleCmds || []).filter((c) => c.cmd === 'join').pop()");
    check('sent the Wi-Fi + a ticket for the account', join && join.s === 'Home WiFi' && /^[A-Za-z0-9_-]{20,64}$/.test(join.t || ''), JSON.stringify({ s: join && join.s, t: join && join.t ? `${join.t.length} chars` : '' }));
    if (process.env.NOTCH_BLETEST_ROBOT && join && join.t) {
      const parts = process.env.NOTCH_BLETEST_ROBOT.split(' ').filter(Boolean);
      require('child_process').spawn(parts[0], [...parts.slice(1), join.t], { stdio: 'ignore' });
    }
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) { await pause(500); ready = await js("/Notch is ready/.test(document.getElementById('modalCard').textContent)"); }
    check('the robot signed in with the ticket and the app says ready', ready, await js("document.getElementById('modalCard').textContent.trim().slice(0, 160)"));
    await shot('ready');
    await js("document.querySelector('#modalCard [data-x]') && document.querySelector('#modalCard [data-x]').click()");
    await js("document.querySelector('[data-view=home]').click()");
    await pause(1500);
    check('after set-up: no "Connect your Notch" card on Home', ready && !(await js("!!document.getElementById('robFind')")));
    if (ready) {          // looking again with a Notch in the account: "already set up", not "none nearby"
      await js("Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => { const e = new Error('User cancelled the requestDevice() chooser.'); e.name = 'NotFoundError'; throw e; } } })");
      await js('bleLook(true)');
      let said = '';
      for (let i = 0; i < 20 && !/already set up|No Notch/.test(said); i++) { await pause(300); said = await js("document.getElementById('modalCard').textContent"); }
      check('looking again says it is already set up', /already set up/.test(said), said.trim().slice(0, 120));
      await shot('already');
      await js("document.querySelector('#modalCard [data-x]') && document.querySelector('#modalCard [data-x]').click()");
    }
  }

  if (process.env.NOTCH_SNAPSHOT) {
    win.setSize(1000, 680);
    win.webContents.setBackgroundThrottling(false);      // a window behind others still paints (no stale pictures)
    win.showInactive();
    await new Promise((r) => setTimeout(r, 1500));
    win.webContents.send('state', state());
    await new Promise((r) => setTimeout(r, 500));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(process.env.NOTCH_SNAPSHOT, img.toPNG());
    const { nativeTheme } = require('electron');
    const js = (code) => win.webContents.executeJavaScript(code);
    const pause = (ms) => new Promise((r) => setTimeout(r, ms));
    const shot = async (name) => {
      await pause(700);
      win.webContents.invalidate();
      await pause(150);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.NOTCH_SNAPSHOT.replace(/\.png$/, `-${name}.png`), img.toPNG());
    };
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme;
      await js(`document.documentElement.dataset.theme = '${theme}'`);
      for (const v of ['home', 'chats', 'files', 'auto']) {
        if (v === 'chats') await js("(document.querySelector('#citems .crow') || document.getElementById('cnew')).click()");
        else await js(`document.querySelector('[data-view=${v}]').click()`);
        await pause(v === 'chats' ? 1500 : 900);
        await shot(`${theme}-${v}`);
        if (v === 'home') { await js("document.querySelector('#v-home .scroll').scrollTop = 560"); await shot(`${theme}-home-lower`); await js("document.querySelector('#v-home .scroll').scrollTop = 0"); }
      }
      await js("document.getElementById('sideToggle').click()");       // the sidebar hidden
      await pause(400);
      await shot(`${theme}-chats-noside`);
      await js("document.getElementById('sideToggle').click()");
      await js("document.querySelector('[data-view=settings]').click()");
      for (const sec of ['general', 'alerts', 'whatsapp', 'abilities', 'brain', 'pairing']) {
        await js(`document.querySelector('[data-s=${sec}]').click()`);
        await shot(`${theme}-settings-${sec}`);
      }
      if (conn.status().state === 'connected') {
        await js("document.getElementById('sPair').click()");
        await pause(1500);
        await shot(`${theme}-pair`);
        await js("document.querySelector('[data-x]') && document.querySelector('[data-x]').click()");
      }
      await js("document.querySelector('[data-view=home]').click()");
    }
    report.push({ pass: true, name: 'snapshot', args: '', output: process.env.NOTCH_SNAPSHOT });

    // the notch pill, face by face
    if (pill && pill.win) {
      const pshot = async (name, ms = 900) => {
        await pause(ms);
        const img = await pill.win.webContents.capturePage();
        fs.writeFileSync(process.env.NOTCH_SNAPSHOT.replace(/\.png$/, `-pill-${name}.png`), img.toPNG());
      };
      conn.stop();                                       // no server in the test: keep Notch "awake" for the pictures
      Object.assign(pill.s, { connected: true, ex: null, result: null, card: null, drop: null, peek: false, dot: false, requests: [] });
      settings.data.pill = { ...settings.data.pill, idleEyes: true };
      pill.push();
      await pshot('idle');
      const snipPic = path.join(app.getPath('userData'), 'snip-test.png');
      fs.writeFileSync(snipPic, (await win.webContents.capturePage()).toPNG());
      pill.showSnip(snipPic);
      await pshot('snip');
      pill.act('dismiss', { what: 'snip' });
      pill.meeting({ id: 'mt', stage: 'recording', started: Date.now() - 754000, seconds: 754 });
      pill.openGlance(false);
      await pshot('meeting-glance');
      pill.s.glance = false; pill.push();
      await pshot('meeting-idle');
      pill.meeting(null);
      pill.s.dot = true; pill.push();
      await pshot('idle-dot');
      pill.s.dot = false;
      pill.heard('Hey Notch, resize the photos on my desktop to 1080   (2.0s of audio, speech-to-text 300 ms)', 'voice');
      pill.toolStart('s1', 'Ask for photos to resize');
      pill.toolEnd('s1', 'ask_for_files', { ok: true });
      pill.toolStart('s2', 'Resize 3 image(s)');
      await pshot('working');
      pill.toolEnd('s2', 'resize_image', { ok: true });
      pill.reply('[happy] Done, boss. Three photos resized to 1080 pixels, saved next to the originals.');
      await pshot('caption', 3200);
      pill.s.ex.visible = false;
      const files = pill.askFiles({ purpose: 'to resize', kinds: 'images', multiple: true, seconds: 60 });
      await pshot('files');
      pill.act('answer', { id: pill.s.requests[0].id, cancel: true });
      await files;
      const choice = pill.askChoice({ question: 'What size?', options: ['Half size', '1080 px', '2048 px'], seconds: 60 });
      await pshot('choice');
      pill.act('answer', { id: pill.s.requests[0].id, cancel: true });
      await choice;
      pill.setApprovals([{ id: 'apX', tool: 'trash_files', summary: 'Move 3 files to the Trash: old-render.png, draft.pdf, notes.txt', expires: Date.now() + 60000 }]);
      await pshot('approve');
      pill.setApprovals([]);
      await dropAction('resize:1080', [path.join(real, 'photo.png'), path.join(real, 'snap.jpg')]);
      pill.s.ex.visible = false;
      await pshot('result');
      pill.act('dismiss', { what: 'result' });
      pill.act('dropped', { paths: [path.join(real, 'photo.png'), path.join(real, 'snap.jpg')] });
      await pshot('drop');
      pill.act('dismiss', { what: 'drop' });
      pill.showCard({ title: 'Wi-Fi password', text: 'Network: kokoon-5g\nPassword: written on the router, bottom sticker' });
      await pshot('card');
      pill.act('dismiss', { what: 'card' });
      pill.s.user = 'Anurag';
      pill.openGlance(false);
      await pshot('glance');
      pill.act('dismiss', { what: 'glance' });
      const now = Date.now();
      pill.s.session = { started: now - 60000, last: now };
      pill.s.recent.push({ id: 901, heard: 'what\'s on my calendar tomorrow?', reply: 'Two things: the PCB review at 11 and a call with Ravi at 4.', at: now - 50000 });
      pill.s.recent.push({ id: 902, heard: 'move the call to 5', reply: 'Done, the call with Ravi is at 5 now.', at: now - 20000 });
      pill.openPeek(false);
      await pshot('peek');
      pill.act('dismiss', { what: 'peek' });
      await pause(500);
    }
  }

  const failed = report.filter((r) => !r.pass);
  for (const r of report) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}  ${r.args}\n      -> ${r.output.replace(/\n/g, '\n         ')}`);
  console.log(`\n${report.length - failed.length}/${report.length} passed. Test folder: ${real}`);
  if (!process.env.NOTCH_KEEP) fs.rmSync(real, { recursive: true, force: true });
  app.exit(failed.length ? 1 : 0);
};
