// The morning brief on Home (05:00-12:00, when the server says `show`): today's reminders, the print farm,
// unread WhatsApp messages and what finished overnight. Empty parts are left out. Put away for the day with ×.
import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { type Brief, type BriefCount, connection } from '../connection';
import { dismissBrief } from '../controls';
import { listNames } from '../format';
import { useBriefDismissed } from '../store/local';
import { useStore } from '../store/store';
import { clock } from '../time';
import { type as t, useTheme } from '../theme';
import { Card, Hairline } from './Card';
import { IconButton } from './Controls';
import { Icon, type IconName } from './Icon';

const MAX_LINES = 4;

function Part({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 12, paddingVertical: 11 }}>
      <View style={{ width: 22, alignItems: 'center', paddingTop: 1 }}>
        <Icon name={icon} size={18} color={c.ink2} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[t.tiny, { color: c.ink3 }]}>{label}</Text>
        {children}
      </View>
    </View>
  );
}

function LineText({ children, tone, sub }: { children: ReactNode; tone?: string; sub?: boolean }) {
  const { c } = useTheme();
  return (
    <Text style={[sub ? t.small : t.body, { fontSize: sub ? 13 : 15, lineHeight: sub ? 18 : 21, color: tone ?? (sub ? c.ink2 : c.ink) }]} numberOfLines={2}>
      {children}
    </Text>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function printingParts(p: NonNullable<Brief['printing']>): { summary: string; lines: { label: string; names: string[]; bad?: boolean }[] } {
  const bits: string[] = [];
  const add = (b: BriefCount, text: string) => {
    if (b.n > 0) bits.push(text);
  };
  add(p.printing, `${p.printing.n} printing`);
  add(p.done, `${p.done.n} done`);
  add(p.errors, plural(p.errors.n, 'needs you', 'need you'));
  add(p.ready, `${p.ready.n} ready`);
  add(p.offline, `${p.offline.n} offline`);
  const lines = [
    { label: 'Printing', names: p.printing.names },
    { label: 'Done', names: p.done.names },
    { label: 'Needs you', names: p.errors.names, bad: true },
  ].filter((l) => l.names.length);
  return { summary: bits.join(' · '), lines };
}

export function BriefCard() {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const dismissed = useBriefDismissed();
  const b = s.brief;
  if (!b || !b.show) return null;
  // a brief kept from earlier (offline): only while it's still that morning
  const d = new Date();
  if (s.state !== 'connected' && (!s.briefAt || new Date(s.briefAt).toDateString() !== d.toDateString() || d.getHours() >= 12)) {
    return null;
  }
  if (dismissed && dismissed === (b.date || new Date().toDateString())) return null;

  const parts: ReactNode[] = [];
  const reminders = b.reminders.slice().sort((x, y) => (x.at || Infinity) - (y.at || Infinity));
  if (reminders.length) {
    parts.push(
      <Part key="rem" icon="bell" label="Today">
        {reminders.slice(0, MAX_LINES).map((r, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
            <View style={{ flex: 1 }}>
              <LineText>{r.text}</LineText>
            </View>
            {r.at ? (
              <Text style={[t.small, { color: c.ink3, fontVariant: ['tabular-nums'] }]}>{clock(r.at)}</Text>
            ) : null}
          </View>
        ))}
        {reminders.length > MAX_LINES ? <LineText sub>{`and ${reminders.length - MAX_LINES} more`}</LineText> : null}
      </Part>,
    );
  }
  if (b.printing) {
    const { summary, lines } = printingParts(b.printing);
    if (summary || lines.length) {
      parts.push(
        <Part key="print" icon="printer" label="Print farm">
          {summary ? <LineText>{summary}</LineText> : null}
          {lines.map((l) => (
            <LineText key={l.label} sub tone={l.bad ? c.danger : undefined}>
              {`${l.label}: ${l.names.slice(0, 3).join(', ')}${l.names.length > 3 ? ` and ${l.names.length - 3} more` : ''}`}
            </LineText>
          ))}
        </Part>,
      );
    }
  }
  if (b.whatsapp && b.whatsapp.unread > 0) {
    parts.push(
      <Part key="wa" icon="whatsapp" label="WhatsApp">
        <LineText>
          {`${plural(b.whatsapp.unread, 'unread message')}${b.whatsapp.from.length ? ` from ${listNames(b.whatsapp.from)}` : ''}`}
        </LineText>
      </Part>,
    );
  }
  const jobs = b.overnight.jobs;
  const nightAlerts = b.overnight.alerts.n;
  if (jobs.length || nightAlerts) {
    parts.push(
      <Part key="night" icon="moon" label="Overnight">
        {jobs.slice(0, MAX_LINES).map((j, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Icon name={j.ok ? 'check' : 'cross'} size={14} color={j.ok ? c.ok : c.danger} strokeWidth={2} />
            <View style={{ flex: 1 }}>
              <LineText>{j.title}</LineText>
            </View>
          </View>
        ))}
        {nightAlerts ? <LineText sub>{`${plural(nightAlerts, 'alert')} came in`}</LineText> : null}
      </Part>,
    );
  }
  // Home already says "Good morning, Anurag" in big type: keep only what comes after it
  const rest = b.greeting
    .replace(/^(good (morning|afternoon|evening)|morning|hello|hi)\b[^.!?]*([.!?]\s*|$)/i, '')
    .trim();
  const lead = rest ? rest.charAt(0).toUpperCase() + rest.slice(1) : '';
  if (!parts.length && !lead) return null;

  return (
    <View style={{ marginTop: 28 }}>
      <Card>
        <View style={{ paddingLeft: 16, paddingRight: 6, paddingTop: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40 }}>
            <Icon name="sun" size={16} color={c.accent} />
            <Text accessibilityRole="header" style={[t.label, { color: c.ink3, flex: 1 }]}>
              This morning
            </Text>
            <IconButton name="close" label="Put the brief away for today" onPress={() => dismissBrief(b.date)} size={16} color={c.ink3} />
          </View>
          {lead ? (
            <Text style={[t.body, { color: c.ink, paddingRight: 10, marginBottom: parts.length ? 4 : 14 }]}>{lead}</Text>
          ) : null}
        </View>
        {parts.length ? (
          <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
            {parts.map((p, i) => (
              <View key={i}>
                {i > 0 || lead ? <Hairline /> : null}
                {p}
              </View>
            ))}
          </View>
        ) : null}
      </Card>
    </View>
  );
}
