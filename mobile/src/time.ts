// Dates and times as people say them: "now", "5 min", "Yesterday", "Tomorrow 10:00", a live "4:12" countdown.
// All times are milliseconds (connection.ts converts the server's unix seconds).
import { useEffect, useState } from 'react';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function clock(ms: number): string {
  try {
    return new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch {
    const d = new Date(ms);
    return `${d.getHours()}:${pad(d.getMinutes())}`;
  }
}

export function weekday(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, { weekday: 'short' });
  } catch {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(ms).getDay()];
  }
}

export function shortDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  } catch {
    const d = new Date(ms);
    return `${d.getDate()}/${d.getMonth() + 1}`;
  }
}

/** "Saturday, 13 December" for the label above the greeting. */
export function longDate(ms: number): string {
  try {
    return new Date(ms).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  } catch {
    return new Date(ms).toDateString();
  }
}

export type DayBucket = 'Today' | 'Yesterday' | 'This week' | 'Earlier';
export const BUCKETS: DayBucket[] = ['Today', 'Yesterday', 'This week', 'Earlier'];

export function dayBucket(ms: number, now = Date.now()): DayBucket {
  const today = startOfDay(now);
  if (ms >= today) return 'Today';
  if (ms >= today - DAY) return 'Yesterday';
  if (ms >= today - 6 * DAY) return 'This week';
  return 'Earlier';
}

/** Chat list: a time today and yesterday, a weekday this week, a date before that. */
export function listTime(ms: number, now = Date.now()): string {
  const b = dayBucket(ms, now);
  if (b === 'Today' || b === 'Yesterday') return clock(ms);
  if (b === 'This week') return weekday(ms);
  return shortDate(ms);
}

/** "Today · 2:05 PM", "Yesterday · 9:10 AM", "Mon · 8:00 PM", "12 Nov · 8:00 PM" */
export function dayAndTime(ms: number, now = Date.now()): string {
  const b = dayBucket(ms, now);
  const day = b === 'Today' || b === 'Yesterday' ? b : b === 'This week' ? weekday(ms) : shortDate(ms);
  return `${day} · ${clock(ms)}`;
}

/** How long ago, short: "now", "5 min", "3 h", "Yesterday", "Mon", "12 Nov". */
export function ago(ms: number, now = Date.now()): string {
  const d = now - ms;
  if (d < 45_000) return 'now';
  if (d < HOUR) return `${Math.max(1, Math.round(d / MIN))} min`;
  if (ms >= startOfDay(now)) return `${Math.floor(d / HOUR)} h`;
  const b = dayBucket(ms, now);
  if (b === 'Yesterday') return 'Yesterday';
  if (b === 'This week') return weekday(ms);
  return shortDate(ms);
}

/** When a reminder goes off: "in 12 min", "3:00 PM", "Tomorrow 10:00 AM", "Mon 9:00 AM", "12 Nov, 9:00 AM". */
export function when(ms: number, now = Date.now()): string {
  if (!ms) return '';
  const d = ms - now;
  if (d <= 0) return 'now';
  if (d < HOUR) return `in ${Math.max(1, Math.ceil(d / MIN))} min`;
  const today = startOfDay(now);
  if (ms < today + DAY) return clock(ms);
  if (ms < today + 2 * DAY) return `Tomorrow ${clock(ms)}`;
  if (ms < today + 7 * DAY) return `${weekday(ms)} ${clock(ms)}`;
  return `${shortDate(ms)}, ${clock(ms)}`;
}

/** "4:12" or "1:04:12" until ms. */
export function countdown(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((ms - now) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** The current time, re-rendering every `everyMs` while `on`. */
export function useNow(everyMs: number, on = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs, on]);
  return now;
}
