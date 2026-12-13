// Notch asking him things through the screen (the notch pill): drop some files, pick one, look at this.
// The pill does the showing (../pill.js); these tools just wait for his answer.
const P = require('./paths');

const KIND_WORDS = { images: 'photos', pdf: 'PDFs', documents: 'documents', video: 'videos', audio: 'audio files', any: 'files' };

function ui(ctx) {
  if (!ctx.ui) throw new Error('The notch pill isn\'t available on this computer right now.');
  return ctx.ui;
}

module.exports = [
  {
    name: 'ask_for_files',
    category: 'Screen',
    timeout: 200,
    description: 'Open a drop zone on his computer screen (in the notch at the top) so he can drag in the files to work on, '
      + 'and wait for him to drop them (up to 3 minutes). Use it when he asks for something on the computer that needs files '
      + 'and hasn\'t said which ones (e.g. "resize some photos", "make these a PDF", "remove the background from a picture"), '
      + 'instead of asking him to read out file names, and right away when selected_files finds nothing selected '
      + '(never tell him "nothing is selected"; just open this). Returns the full paths he dropped; then do the job with '
      + 'them. If he already named the files or has them selected in Finder/Explorer, use those instead (selected_files).',
    input_schema: {
      type: 'object',
      properties: {
        purpose: { type: 'string', description: 'What the files are for, a few words shown above the drop zone, e.g. "to resize", "to turn into one PDF"' },
        kinds: { type: 'string', enum: ['images', 'pdf', 'documents', 'video', 'audio', 'any'], description: 'What kind of files to accept (default any)' },
        multiple: { type: 'boolean', description: 'Allow several files (default true)' },
      },
    },
    summary: (a) => `Ask for ${KIND_WORDS[a.kinds] || 'files'}${a.purpose ? ` ${a.purpose}` : ''}`,
    async run(a, ctx) {
      const u = ui(ctx);
      if (u.fromVoice && u.fromVoice() && typeof ctx.event === 'function') {
        ctx.event({ event: 'notify', text: 'Drop them on your screen, boss.', emotion: 'happy' });   // the robot says where to look
      }
      const r = await u.askFiles({
        purpose: String(a.purpose || '').slice(0, 80),
        kinds: KIND_WORDS[a.kinds] ? a.kinds : 'any',
        multiple: a.multiple !== false,
        seconds: 180,
      });
      if (r.cancelled) return 'He closed the drop zone without giving any files. Don\'t do the job; just say okay.';
      if (r.timeout) return 'Nobody dropped any files within 3 minutes, so the drop zone closed. Nothing was done.';
      P.grant(r.paths);
      return `He dropped ${r.paths.length} file${r.paths.length === 1 ? '' : 's'}:\n${r.paths.join('\n')}`;
    },
  },
  {
    name: 'ask_choice',
    category: 'Screen',
    timeout: 140,
    description: 'Show a question with 2 to 6 buttons on his computer screen (in the notch) and wait for his pick (up to 2 minutes). '
      + 'Use it during a job on the computer when a quick choice is needed and buttons are easier than talking: an output size '
      + '("Half size", "1080 px", "2048 px"), a format, which of several matching files, where to save. Returns the button he picked.',
    input_schema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short question, e.g. "What size?"' },
        options: { type: 'array', items: { type: 'string' }, description: '2 to 6 short button labels' },
      },
      required: ['question', 'options'],
    },
    summary: (a) => `Ask: ${a.question || 'which one?'}`,
    async run(a, ctx) {
      const options = (Array.isArray(a.options) ? a.options : []).map((o) => String(o).slice(0, 60)).filter(Boolean).slice(0, 6);
      if (options.length < 2) throw new Error('ask_choice needs at least 2 options.');
      const r = await ui(ctx).askChoice({ question: String(a.question || 'Which one?').slice(0, 120), options, seconds: 120 });
      if (r.cancelled) return 'He dismissed the question without picking. Stop and say okay.';
      if (r.timeout) return 'He didn\'t pick anything within 2 minutes. Nothing was done.';
      return `He picked: ${r.choice}`;
    },
  },
  {
    name: 'show_on_screen',
    category: 'Screen',
    description: 'Show text on his computer screen in a small card he can read and copy (in the notch). Use it only when he asks to '
      + 'see something ("show me that", "put that on my screen", "write that down for me", "send it to my laptop"). '
      + 'Put the full text he wants (an answer, a list, a link, an address, code); he can copy it from the card.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A few words, e.g. "Wi-Fi password", "Shopping list"' },
        text: { type: 'string' },
      },
      required: ['text'],
    },
    summary: (a) => `Show "${String(a.title || a.text || '').slice(0, 40)}" on screen`,
    async run(a, ctx) {
      ui(ctx).showCard({ title: String(a.title || '').slice(0, 80), text: String(a.text || '').slice(0, 6000) });
      return 'It\'s on his screen now. Just say it\'s there; don\'t read it all out again.';
    },
  },
];
