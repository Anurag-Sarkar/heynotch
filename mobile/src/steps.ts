// Turns the server's `activity` lines about tools into quiet, readable step rows.
// The server writes them as (server/brain.py):
//   tool   "desktop__open_app  {"name": "Fusion"}"            started
//   tool   "set_reminder {"text": ...} -> Reminder set"        done at once
//   tool   "whatsapp__send held for your OK: {...}"            waiting for a yes
//   result "desktop__open_app -> Opened Autodesk Fusion"       finished
//   error  "desktop__open_app -> ERROR: ..."                   failed

export type StepStatus = 'running' | 'done' | 'failed' | 'waiting';

export type Step = {
  key: string;
  tool: string;      // raw tool name
  label: string;     // "Open app"
  detail: string;    // "Fusion"
  raw: string[];     // the original lines, shown when the row is opened
  status: StepStatus;
};

const KEYS = ['name', 'app', 'query', 'folder', 'path', 'file', 'url', 'site', 'to', 'title', 'text', 'task', 'message'];

export function toolLabel(name: string): string {
  const short = name.includes('__') ? name.slice(name.lastIndexOf('__') + 2) : name;
  const words = short
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!words) return 'Step';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function tidy(v: string): string {
  let s = v.replace(/\s+/g, ' ').trim();
  if (/^(~|\/|[A-Za-z]:\\)/.test(s) && /[\\/]/.test(s)) {
    const parts = s.split(/[\\/]/).filter(Boolean);
    s = parts[parts.length - 1] || s;
  }
  return s.length > 48 ? `${s.slice(0, 47)}…` : s;
}

export function argSummary(args: string): string {
  const a = args.trim();
  if (!a) return '';
  try {
    const o = JSON.parse(a);
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      for (const k of KEYS) if (typeof o[k] === 'string' && o[k].trim()) return tidy(o[k]);
      const first = Object.values(o).find((v) => typeof v === 'string' && v.trim());
      if (typeof first === 'string') return tidy(first);
      return '';
    }
  } catch {
    // shortened by the server ("…"), fall through to a looser look
  }
  const re = new RegExp(`"(?:${KEYS.join('|')})"\\s*:\\s*"([^"]{1,120})`);
  const m = re.exec(a) || /"[^"]+"\s*:\s*"([^"]{1,120})/.exec(a);
  return m ? tidy(m[1]) : '';
}

type Parsed = { tool: string; args: string; out: string | null; held: boolean };

export function parseToolLine(text: string): Parsed | null {
  const t = String(text || '').trim();
  const m = /^([A-Za-z0-9_.\-]+)([\s\S]*)$/.exec(t);
  if (!m) return null;
  const tool = m[1];
  let rest = m[2];
  let held = false;
  const h = /^\s*held for your OK:\s*/i.exec(rest);
  if (h) {
    held = true;
    rest = rest.slice(h[0].length);
  }
  const arrow = rest.indexOf(' -> ');
  const startsWithArrow = /^\s*->\s/.test(rest);
  if (startsWithArrow) return { tool, args: '', out: rest.replace(/^\s*->\s*/, ''), held };
  if (arrow >= 0) return { tool, args: rest.slice(0, arrow).trim(), out: rest.slice(arrow + 4).trim(), held };
  return { tool, args: rest.trim(), out: null, held };
}

let n = 0;

/** A new `tool` activity line -> a new step. */
export function stepFromTool(text: string): Step | null {
  const p = parseToolLine(text);
  if (!p) return null;
  const failed = p.out !== null && /^ERROR\b/i.test(p.out);
  return {
    key: `s${++n}`,
    tool: p.tool,
    label: toolLabel(p.tool),
    detail: argSummary(p.args),
    raw: [text],
    status: p.held ? 'waiting' : p.out !== null ? (failed ? 'failed' : 'done') : 'running',
  };
}

/** A `result` / `error` activity line -> update the matching running step. Returns null if nothing matched. */
export function applyResult(steps: Step[], kind: string, text: string): Step[] | null {
  const p = parseToolLine(text);
  if (!p) return null;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.tool === p.tool && (s.status === 'running' || s.status === 'waiting')) {
      const failed = kind === 'error' || /^ERROR\b/i.test(p.out || '');
      const next = steps.slice();
      next[i] = { ...s, status: failed ? 'failed' : 'done', raw: [...s.raw, text] };
      return next;
    }
  }
  return null;
}

/** When the answer arrives, anything still spinning is over. */
export function settle(steps: Step[]): Step[] {
  return steps.map((s) => (s.status === 'running' ? { ...s, status: 'done' } : s));
}

export function stepsFromNames(names: string[]): Step[] {
  return names.map((name) => ({
    key: `s${++n}`,
    tool: name,
    label: toolLabel(name),
    detail: '',
    raw: [name],
    status: 'done' as const,
  }));
}
