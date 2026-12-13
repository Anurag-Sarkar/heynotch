// Reading a time someone typed ("18:30", "9am", "tomorrow 9", "in 20 min", "2026-12-14 09:00", "14/12 9:30") and
// the handful of preset times the app offers (+10 min, +1 h, tomorrow 9:00). All times are milliseconds.
import { startOfDay } from './time';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** Today (or `daysAhead`) at h:m, local time. */
export function at(h: number, m = 0, daysAhead = 0, now = Date.now()): number {
  const d = new Date(startOfDay(now) + daysAhead * DAY + 2 * HOUR); // +2 h: safe across a DST change
  d.setHours(h, m, 0, 0);
  return d.getTime();
}

/** Tomorrow at 9:00. */
export const tomorrowAt9 = (now = Date.now()) => at(9, 0, 1, now);

/** "Tomorrow morning": 9:00 today if it's still the small hours, else tomorrow at 9:00. */
export function nextMorning(now = Date.now()): number {
  return new Date(now).getHours() < 5 ? at(9, 0, 0, now) : at(9, 0, 1, now);
}

/** "HH:MM" -> [h, m] (24 h, also "9:30 pm", "9pm", "930"). */
export function parseClock(s: string): [number, number] | null {
  const m = s
    .trim()
    .toLowerCase()
    .match(/^(\d{1,2})(?:[:.h]?(\d{2}))?\s*(am|pm|a|p)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3];
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith('p') && h < 12) h += 12;
    if (ap.startsWith('a') && h === 12) h = 0;
  } else if (h > 23) {
    return null;
  }
  return [h, min];
}

/** A typed time -> ms, or null if it can't be read. A bare clock time means its next occurrence. */
export function parseWhen(input: string, now = Date.now()): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;

  // in 20 min / 20m / in 2 h / +1h
  let m = s.match(/^(?:in |\+)?(\d+(?:\.\d+)?) ?(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/);
  if (m) {
    const n = Number(m[1]);
    return now + Math.round(n * (m[2].startsWith('h') ? HOUR : MIN));
  }

  // 2026-12-14T09:30 (the web's datetime-local) or 2026-12-14 09:30
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[t ](.+))?$/);
  if (m) {
    const c = m[4] ? parseClock(m[4]) : [9, 0];
    if (!c) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), c[0], c[1], 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : null;
  }

  // 14/12 9:30 or 14.12.2026 18:00 (day first)
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))? (.+)$/);
  if (m) {
    const c = parseClock(m[4]);
    if (!c) return null;
    const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : new Date(now).getFullYear();
    let d = new Date(year, Number(m[2]) - 1, Number(m[1]), c[0], c[1], 0, 0);
    if (!m[3] && d.getTime() < now - DAY) d = new Date(year + 1, Number(m[2]) - 1, Number(m[1]), c[0], c[1], 0, 0);
    return Number.isFinite(d.getTime()) ? d.getTime() : null;
  }

  // today 18:00 / tomorrow 9 / tonight 9
  m = s.match(/^(today|tonight|tomorrow|tmrw|tom) (?:at )?(.+)$/);
  if (m) {
    const c = parseClock(m[2]);
    if (!c) return null;
    let [h] = c;
    if (m[1] === 'tonight' && h < 12) h += 12;
    return at(h, c[1], m[1] === 'today' || m[1] === 'tonight' ? 0 : 1, now);
  }

  // a clock time on its own: the next time it comes round
  const c = parseClock(s);
  if (c) {
    const t = at(c[0], c[1], 0, now);
    return t > now ? t : at(c[0], c[1], 1, now);
  }
  return null;
}

/** ms -> "YYYY-MM-DDTHH:MM" for the web's <input type="datetime-local">. */
export function toLocalInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Minutes from now until ms, at least 1. */
export const minutesUntil = (ms: number, now = Date.now()) => Math.max(1, Math.round((ms - now) / MIN));

export { MIN, HOUR, DAY };
