// Meeting notes by voice: "Hey Notch, record this meeting" / "stop recording". The recording itself is meetings.js
// (the notch-record helper); main.js hands these tools its start / stop through ctx.meetings.
module.exports = [
  {
    name: 'record_meeting',
    category: 'Meetings',
    platforms: ['darwin'],
    timeout: 45,
    description: 'Start recording a meeting or call on his computer: the computer\'s own sound (the other people on Zoom, Meet, '
      + 'Teams, FaceTime…) and his microphone. A red dot shows in the notch while it records. When he stops it (stop_meeting_recording, '
      + 'or the Stop button in the notch), Notch writes a transcript and a summary with decisions and action items, saved as notes '
      + 'in ~/Documents/Notch Meetings and shown in Files. Use when he says "record this meeting", "take notes on this call".',
    input_schema: { type: 'object', properties: { title: { type: 'string', description: 'Optional name for the meeting, if he gave one' } } },
    summary: (a) => `Record the meeting${a.title ? `: ${a.title}` : ''}`,
    async run(a, ctx) {
      if (!ctx.meetings) throw new Error('Meeting recording isn\'t available on this computer.');
      const r = await ctx.meetings.start(String(a.title || '').slice(0, 80));
      if (!r.ok) throw new Error(r.error || 'Couldn\'t start recording.');
      return r.already ? 'It was already recording the meeting.' : 'Recording the meeting now (a red dot shows in the notch). Tell him to say "stop recording" or press Stop in the notch when it\'s over; the notes follow a minute or two later.';
    },
  },
  {
    name: 'stop_meeting_recording',
    category: 'Meetings',
    platforms: ['darwin'],
    description: 'Stop recording the meeting and have Notch write it up (transcript, summary, decisions, action items). The notes '
      + 'land in ~/Documents/Notch Meetings and in Files a minute or two later; he gets a notification.',
    input_schema: { type: 'object', properties: {} },
    summary: () => 'Stop recording the meeting',
    async run(_a, ctx) {
      if (!ctx.meetings) throw new Error('Meeting recording isn\'t available on this computer.');
      const info = ctx.meetings.info();
      if (!ctx.meetings.stop()) return info && info.stage !== 'done' && info.stage !== 'error' ? 'It already stopped; the notes are being written.' : 'Nothing is being recorded.';
      return `Stopped after ${Math.max(1, Math.round(((info && info.seconds) || 0) / 60))} min. The notes are being written and will show up in Files.`;
    },
  },
];
