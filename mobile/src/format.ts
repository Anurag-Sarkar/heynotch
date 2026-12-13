// Small ways of saying things: a computer's name, how long the robot has been up, Wi-Fi strength, a list of
// names, and what an automation does ("Weekdays at 9:30 · Runs Start work on MacBook Pro").
import type { Automation, Computer } from './connection';
import { at, parseClock } from './timeparse';
import { clock } from './time';

/** A computer as people know it: its label if we know the name, else whatever we were given. */
export function computerLabel(name: string | undefined, computers: Computer[]): string {
  if (!name) return '';
  const c = computers.find((x) => x.name === name || x.label === name);
  return c?.label || c?.name || name;
}

/** 3 days 4 h · 5 h 12 min · 12 min */
export function uptimeText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d} ${d === 1 ? 'day' : 'days'}${h ? ` ${h} h` : ''}`;
  if (h) return `${h} h${m ? ` ${m} min` : ''}`;
  return m ? `${m} min` : 'Just now';
}

/** Wi-Fi bars 0-4 from dBm. */
export function rssiBars(rssi: number | null): number {
  if (rssi == null) return 0;
  if (rssi >= -55) return 4;
  if (rssi >= -65) return 3;
  if (rssi >= -75) return 2;
  if (rssi >= -85) return 1;
  return 0;
}

export function rssiLabel(rssi: number | null): string {
  if (rssi == null) return 'Unknown';
  return ['Very weak', 'Weak', 'Fair', 'Good', 'Excellent'][rssiBars(rssi)];
}

/** "Priya", "Priya and Rahul", "Priya, Rahul and Maa", "Priya, Rahul and 3 others" */
export function listNames(names: string[], max = 3): string {
  const n = names.filter(Boolean);
  if (n.length <= 1) return n[0] ?? '';
  if (n.length <= max) return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
  const rest = n.length - (max - 1);
  return `${n.slice(0, max - 1).join(', ')} and ${rest} others`;
}

const DAY_SHORT = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function daysText(days: number[]): string {
  const d = Array.from(new Set(days)).filter((x) => x >= 1 && x <= 7).sort();
  const key = d.join('');
  if (key === '1234567') return 'Every day';
  if (key === '12345') return 'Weekdays';
  if (key === '67') return 'Weekends';
  if (!d.length) return 'No days';
  return d.map((x) => DAY_SHORT[x]).join(', ');
}

/** "HH:MM" -> "9:30 AM" in the phone's own style. */
export function clockText(hhmm: string): string {
  const c = parseClock(hhmm);
  return c ? clock(at(c[0], c[1])) : hhmm;
}

export function describeWhen(a: Automation): string {
  if (a.kind === 'schedule') {
    const w = a.when;
    if (!w) return 'On a schedule';
    return `${daysText(w.days)} at ${clockText(w.time)}`;
  }
  const m = a.match?.trim();
  switch (a.on) {
    case 'print_finished':
      return m ? `When ${m} finishes a print` : 'When a print finishes';
    case 'print_error':
      return m ? `When ${m} has a problem` : 'When a printer has a problem';
    case 'whatsapp':
      return m ? `When ${m} messages on WhatsApp` : 'When a WhatsApp message comes in';
    default:
      return a.on ? `When ${a.on.replace(/_/g, ' ')}` : 'When something happens';
  }
}

export function describeAction(a: Automation, computers: Computer[]): string {
  const x = a.action;
  const on = 'computer' in x && x.computer ? ` on ${computerLabel(x.computer, computers)}` : '';
  switch (x.type) {
    case 'routine':
      return `Runs ${x.name || 'a routine'}${on}`;
    case 'open':
      return `Opens ${x.target || 'something'}${on}`;
    case 'ask':
      return `Asks Notch “${x.text}”`;
    default:
      return `Says “${x.text}”`;
  }
}

/** The server names an unnamed automation "Weekdays at 09:30: run “Start work”". The when has its own line in the
 *  app, so show the what: "Run “Start work”". Names he gave it stay as they are. */
export function automationTitle(title: string): string {
  const m = title.match(/^(every day|daily|weekdays|weekends|mon|tue|wed|thu|fri|sat|sun|when)\b.*?:\s+(.+)$/i);
  if (!m) return title;
  return m[2].charAt(0).toUpperCase() + m[2].slice(1);
}
