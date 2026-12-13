// Text: paste where the cursor is (writing an email in Gmail, a message, code), read the selection,
// the clipboard, and email drafts.
const { clipboard, shell, systemPreferences } = require('electron');
const sys = require('../sys');
const { frontApp } = require('./apps');

function saveClipboard() {
  const formats = clipboard.availableFormats();
  return {
    text: clipboard.readText(),
    html: formats.includes('text/html') ? clipboard.readHTML() : '',
    rtf: formats.includes('text/rtf') ? clipboard.readRTF() : '',
    image: formats.some((f) => f.startsWith('image/')) ? clipboard.readImage() : null,
  };
}

function restoreClipboard(saved) {
  const data = {};
  if (saved.text) data.text = saved.text;
  if (saved.html) data.html = saved.html;
  if (saved.rtf) data.rtf = saved.rtf;
  if (saved.image && !saved.image.isEmpty()) data.image = saved.image;
  if (Object.keys(data).length) clipboard.write(data);
  else clipboard.clear();
}

// macOS only lets an app press keys for you once it's allowed in Accessibility.
function needAccessibility() {
  if (!sys.IS_MAC) return null;
  if (systemPreferences.isTrustedAccessibilityClient(false)) return null;
  systemPreferences.isTrustedAccessibilityClient(true);       // shows the system prompt
  return 'Notch Desktop needs permission to type for him: System Settings > Privacy & Security > Accessibility, '
    + 'switch on Notch Desktop, then ask again.';
}

async function keystroke(key) {
  if (sys.IS_MAC) {
    const r = await sys.osascript(`tell application "System Events" to keystroke "${key}" using command down`);
    if (r.code !== 0) {
      throw new Error(/1002|1719|not allowed/i.test(r.stderr) ? needAccessibility() || r.stderr : r.stderr);
    }
  } else if (sys.IS_WIN) {
    await sys.powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^${key}')`);
  } else {
    throw new Error('Typing into other apps is supported on Mac and Windows.');
  }
}

module.exports = [
  {
    name: 'type_text',
    category: 'Writing',
    description: 'Paste text into the app he has in front, at his cursor (e.g. the body of a Gmail draft, a chat box, a code editor). '
      + 'Compose the complete, final text yourself first (greeting, paragraphs, and his name as the sign-off for emails). Never sends anything.',
    input_schema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'The exact text to paste' } },
      required: ['text'],
    },
    summary: (a) => `Paste ${String(a.text || '').length} characters at the cursor`,
    async run(a, ctx) {
      const text = String(a.text || '');
      if (!text) throw new Error('No text.');
      const blocked = needAccessibility();
      if (blocked) throw new Error(blocked);
      await ctx.stepAside();                        // if Notch Desktop's own window is in front, give focus back
      const target = await frontApp(ctx.selfName).catch(() => '');
      const saved = saveClipboard();
      clipboard.writeText(text);
      try {
        await sys.sleep(80);
        await keystroke('v');
        await sys.sleep(450);                      // let the app read the clipboard before restoring it
      } finally {
        restoreClipboard(saved);
      }
      return `Pasted ${text.length} characters into ${target || 'the front app'}.`;
    },
  },
  {
    name: 'selected_text',
    category: 'Writing',
    risk: 'read',
    description: 'Read the text he has selected in the front app (to rewrite, translate, summarize or answer it). Use type_text afterwards to replace it.',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'Read the selected text',
    async run(_a, ctx) {
      const blocked = needAccessibility();
      if (blocked) throw new Error(blocked);
      await ctx.stepAside();
      const saved = saveClipboard();
      const marker = `notch-${Date.now()}`;
      clipboard.writeText(marker);
      let text = '';
      try {
        await keystroke('c');
        for (let i = 0; i < 10; i++) {
          await sys.sleep(80);
          text = clipboard.readText();
          if (text !== marker) break;
        }
      } finally {
        restoreClipboard(saved);
      }
      if (!text || text === marker) return 'Nothing is selected (or that app does not allow copying).';
      return text.length > 12000 ? text.slice(0, 12000) + '\n…(cut)' : text;
    },
  },
  {
    name: 'clipboard',
    category: 'Writing',
    description: 'Read the clipboard (action read) or put text on it (action write) so he can paste it himself.',
    input_schema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['read', 'write'] }, text: { type: 'string' } },
      required: ['action'],
    },
    summary: (a) => (a.action === 'write' ? 'Copy text to the clipboard' : 'Read the clipboard'),
    async run(a) {
      if (a.action === 'write') {
        clipboard.writeText(String(a.text || ''));
        return 'Copied to the clipboard.';
      }
      const t = clipboard.readText();
      if (!t) return clipboard.availableFormats().some((f) => f.startsWith('image/')) ? 'The clipboard holds an image.' : 'The clipboard is empty.';
      return t.length > 8000 ? t.slice(0, 8000) + '\n…(cut)' : t;
    },
  },
  {
    name: 'compose_email',
    category: 'Writing',
    description: 'Open a new email draft with recipient, subject and body filled in, in Gmail (default) or his mail app. Write the full body yourself. He reviews and presses Send himself.',
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Email address(es), comma-separated' },
        cc: { type: 'string' },
        subject: { type: 'string' },
        body: { type: 'string' },
        via: { type: 'string', enum: ['gmail', 'mail_app'] },
      },
      required: ['subject', 'body'],
    },
    summary: (a) => `Open an email draft${a.to ? ' to ' + a.to : ''}: "${a.subject}"`,
    async run(a, ctx) {
      const enc = encodeURIComponent;
      let url;
      if ((a.via || 'gmail') === 'gmail') {
        const acct = ctx.settings.gmailAccount ? `authuser=${enc(ctx.settings.gmailAccount)}&` : '';
        url = `https://mail.google.com/mail/?${acct}view=cm&fs=1&to=${enc(a.to || '')}`
          + (a.cc ? `&cc=${enc(a.cc)}` : '') + `&su=${enc(a.subject || '')}&body=${enc(a.body || '')}`;
      } else {
        url = `mailto:${enc(a.to || '')}?subject=${enc(a.subject || '')}&body=${enc(a.body || '')}${a.cc ? `&cc=${enc(a.cc)}` : ''}`;
      }
      if (url.length > 7500) {
        clipboard.writeText(String(a.body || ''));
        url = url.slice(0, url.indexOf('body=') + 5);
        await shell.openExternal(url);
        return 'The body was too long for a link, so the draft opened without it and the body is on the clipboard: he can paste it with Cmd+V. Not sent.';
      }
      await shell.openExternal(url);
      return `Opened a ${(a.via || 'gmail') === 'gmail' ? 'Gmail' : 'mail'} draft${a.to ? ' to ' + a.to : ''}. Not sent: he reviews it and presses Send.`;
    },
  },
];
