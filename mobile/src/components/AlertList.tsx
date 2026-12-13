// Home's "Needs you": alerts, newest first (approvals still waiting go to the top), each with what you can do
// about it right there: Allow / Deny (with where and how long it waits), Reply to a WhatsApp message, Retry
// something that failed, Snooze a reminder. Swipe (or ⋯ on the web) to dismiss. Done and expired ones say so quietly.
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, Text, View } from 'react-native';
import { type NotchAlert, connection, useOnline } from '../connection';
import { alertAction, alertResults, dismissAlert, usePending } from '../controls';
import { computerLabel } from '../format';
import { alertsSeen, markAlertsSeen } from '../store/seen';
import { useStore } from '../store/store';
import { ago, clock, countdown, useNow, when } from '../time';
import { minutesUntil, tomorrowAt9 } from '../timeparse';
import { type Colors, type as t, useTheme } from '../theme';
import { Card, Field, Hairline, SectionHead } from './Card';
import { Choice, Dot, SmallButton } from './Controls';
import { Icon, type IconName } from './Icon';
import { Spinner } from './StepRow';
import { type RowAction, SwipeRow } from './SwipeRow';

const PREVIEW = 5;                    // alerts shown before "See all"
const FIRST_RUN_MS = 12 * 3_600_000;  // never looked at Home before: the last 12 hours count as new

const ALERT: Record<string, { icon: IconName; tone?: keyof Colors; label: string }> = {
  approval: { icon: 'approval', tone: 'warn', label: 'Waiting for your OK' },
  job: { icon: 'sparkle', label: 'Job' },
  printer: { icon: 'printer', label: 'Print farm' },
  reminder: { icon: 'bell', label: 'Reminder' },
  whatsapp: { icon: 'whatsapp', label: 'WhatsApp' },
  failed: { icon: 'alert', tone: 'danger', label: "Didn't work" },
};

const BUSY: Record<string, string> = {
  allow: 'Allowing…',
  deny: 'Denying…',
  reply: 'Sending…',
  retry: 'Trying again…',
  snooze: 'Snoozing…',
};

const ACTION: Record<string, { label: string; icon?: IconName }> = {
  allow: { label: 'Allow', icon: 'check' },
  deny: { label: 'Not now', icon: 'close' },
  reply: { label: 'Reply', icon: 'reply' },
  retry: { label: 'Retry', icon: 'refresh' },
  snooze: { label: 'Snooze', icon: 'clock' },
};

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const isExpired = (a: NotchAlert, now: number) =>
  a.state === 'expired' || (a.state === 'open' && a.expires > 0 && a.expires <= now);
const isWaiting = (a: NotchAlert, now: number) =>
  a.kind === 'approval' && a.state === 'open' && a.actions.length > 0 && !isExpired(a, now);

function snoozes(now: number) {
  const tomorrow = tomorrowAt9(now);
  return [
    { label: '10 min', minutes: 10 },
    { label: '1 h', minutes: 60 },
    { label: `Tomorrow ${clock(tomorrow)}`, minutes: minutesUntil(tomorrow, now) },
  ];
}

/** What to show: an approval titled "Waiting for your OK on Test Mac" shows the request itself instead (where it
 *  waits is already on its own line). One Notch raised itself (no computer) shows its text whole, as a quote:
 *  it's the exact message being approved. */
function view(a: NotchAlert): { title: string; text: string; quote: boolean } {
  if (a.kind === 'approval' && a.text && /^waiting for your ok/i.test(a.title)) return { title: a.text, text: '', quote: false };
  return { title: a.title, text: a.text, quote: a.kind === 'approval' && !a.computer && !!a.text };
}

function AlertRow({ a, unread, now }: { a: NotchAlert; unread: boolean; now: number }) {
  const v = view(a);
  const { c } = useTheme();
  const s = useStore(connection.store);
  const pend = usePending();
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'idle' | 'reply' | 'snooze'>('idle');
  const [reply, setReply] = useState('');
  const k = ALERT[a.kind] ?? { icon: 'bell' as IconName, label: '' };
  const tone = k.tone ? c[k.tone] : c.ink2;
  const busy = pend[`alert:${a.id}`];
  const expired = isExpired(a, now);
  // "Not sent", "Not allowed", "Dismissed": done, but nothing happened, so no green tick
  const declined = a.state === 'done' && /^(not\b|no\b|denied|declined|dismissed|cancel)/i.test(a.result);
  const live = a.state === 'open' && !expired;
  const actions = live ? a.actions : [];
  const where = computerLabel(a.computer, s.computers);

  // done or expired while the reply box was open: close it
  useEffect(() => {
    if (!live) setMode('idle');
  }, [live]);

  // a reply stays in its box until Notch says it went (a failed one can be sent again as it is)
  const wasBusy = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (wasBusy.current === 'reply' && !busy && alertResults.get()[a.id]) {
      setReply('');
      setMode('idle');
    }
    wasBusy.current = busy;
  }, [busy, a.id]);

  const act = (action: string) => {
    if (action === 'reply') {
      setMode((m) => (m === 'reply' ? 'idle' : 'reply'));
      return;
    }
    if (action === 'snooze') {
      setMode((m) => (m === 'snooze' ? 'idle' : 'snooze'));
      return;
    }
    alertAction(a, action);
  };

  const sendReply = () => {
    const text = reply.trim();
    if (text) alertAction(a, 'reply', { text });
  };

  const snooze = (minutes: number) => {
    if (alertAction(a, 'snooze', { minutes })) setMode('idle');
  };

  const menu: RowAction[] = [
    ...actions
      .filter((x) => x !== 'reply' && x !== 'snooze')
      .map((x) => ({ key: x, label: ACTION[x]?.label ?? cap(x), icon: ACTION[x]?.icon, onPress: () => act(x) })),
    ...(actions.includes('reply') ? [{ key: 'reply', label: 'Reply', icon: 'reply' as IconName, onPress: () => setMode('reply') }] : []),
    ...(actions.includes('snooze')
      ? snoozes(now).map((o) => ({ key: `snooze-${o.minutes}`, label: `Snooze ${o.label}`, icon: 'clock' as IconName, onPress: () => snooze(o.minutes) }))
      : []),
    { key: 'dismiss', label: 'Dismiss', icon: 'close', onPress: () => dismissAlert(a) },
  ];

  // approvals: where it waits and for how long
  let meta = '';
  if (a.kind === 'approval' && live) {
    const left = a.expires ? a.expires - now : 0;
    const wait = !a.expires ? '' : left < 3_600_000 ? `${countdown(a.expires, now)} left` : `until ${when(a.expires, now)}`;
    // from a computer: where it waits; raised by Notch itself (e.g. a WhatsApp message to send): "From Notch"
    meta = [where ? `On ${where}` : 'From Notch', wait].filter(Boolean).join(' · ');
  } else if (a.kind === 'whatsapp' && a.chat && live && a.chat !== a.title) {
    meta = a.chat;
  }
  const urgent = a.kind === 'approval' && live && a.expires > 0 && a.expires - now < 60_000;

  return (
    <SwipeRow
      actions={menu}
      swipe={[menu[menu.length - 1]]}
      title={v.title}
      onPress={v.text && !v.quote ? () => setOpen((o) => !o) : undefined}
      label={`${unread ? 'New. ' : ''}${k.label ? `${k.label}: ` : ''}${v.title}. ${v.text}`}
    >
      <View style={{ flexDirection: 'row', gap: 12, paddingLeft: 14, paddingRight: 12, paddingVertical: 11 }}>
        <View
          style={{
            width: 32,
            height: 32,
            borderRadius: 16,
            backgroundColor: c.surface2,
            alignItems: 'center',
            justifyContent: 'center',
            marginTop: 1,
          }}
        >
          <Icon name={k.icon} size={17} color={live || a.kind !== 'approval' ? tone : c.ink3} />
        </View>
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Text
              style={[
                t.body,
                { fontSize: 15, lineHeight: 20, color: live ? c.ink : c.ink2, flex: 1, fontWeight: unread ? '600' : '400' },
              ]}
              numberOfLines={open ? 3 : v.quote ? 2 : 1}
            >
              {v.title}
            </Text>
            {unread ? <Dot color={c.accent} size={7} /> : null}
            {a.quiet ? <Icon name="moon" size={12} color={c.ink3} /> : null}
            <Text style={[t.tiny, { color: c.ink3, fontVariant: ['tabular-nums'] }]}>{ago(a.t, now)}</Text>
          </View>
          {v.quote ? (
            // the exact words being approved, whole, in a quiet bubble
            <View style={{ alignSelf: 'flex-start', maxWidth: '100%', marginTop: 6, backgroundColor: c.surface2, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8 }}>
              <Text selectable style={[t.body, { fontSize: 15, lineHeight: 21, color: c.ink }]}>
                {v.text}
              </Text>
            </View>
          ) : v.text ? (
            <Text style={[t.small, { color: c.ink2, marginTop: 2 }]} numberOfLines={open ? undefined : 2} selectable={open}>
              {v.text}
            </Text>
          ) : null}
          {meta ? (
            <Text
              style={[t.tiny, { color: urgent ? c.warn : c.ink3, marginTop: 4, fontVariant: ['tabular-nums'] }]}
              numberOfLines={1}
            >
              {meta}
            </Text>
          ) : null}

          {a.state === 'done' || expired ? (
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 6 }}>
              <View style={{ paddingTop: 1 }}>
                <Icon
                  name={expired ? 'clock' : declined ? 'close' : 'check'}
                  size={13}
                  color={expired || declined ? c.ink3 : c.ok}
                  strokeWidth={expired ? 1.7 : 2}
                />
              </View>
              <Text style={[t.small, { color: c.ink3, flex: 1 }]} numberOfLines={open ? undefined : 2}>
                {expired ? (a.result ? `Expired · ${a.result}` : 'Expired') : a.result || 'Done'}
              </Text>
            </View>
          ) : a.result ? (
            <Text style={[t.small, { color: c.ink3, marginTop: 4 }]} numberOfLines={2}>
              {a.result}
            </Text>
          ) : null}

          {busy ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, height: 32 }}>
              <Spinner color={c.ink2} />
              <Text style={[t.small, { color: c.ink2 }]}>{BUSY[busy] ?? 'One moment…'}</Text>
            </View>
          ) : actions.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
              {(a.kind === 'approval' ? [...actions].sort((x, y) => (x === 'allow' ? 1 : y === 'allow' ? -1 : 0)) : actions).map((x) => (
                <SmallButton
                  key={x}
                  label={ACTION[x]?.label ?? cap(x)}
                  icon={x === 'allow' || x === 'deny' ? undefined : ACTION[x]?.icon}
                  kind={x === 'allow' ? 'primary' : 'quiet'}
                  disabled={!online}
                  onPress={() => act(x)}
                />
              ))}
            </View>
          ) : null}

          {mode === 'snooze' && live && !busy ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
              {snoozes(now).map((o) => (
                <Choice key={o.label} label={o.label} disabled={!online} onPress={() => snooze(o.minutes)} />
              ))}
            </View>
          ) : null}

          {mode === 'reply' && live && !busy ? (
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, marginTop: 10 }}>
              <Field
                value={reply}
                onChangeText={setReply}
                placeholder={a.chat ? `Reply to ${a.chat}` : 'Reply'}
                accessibilityLabel={a.chat ? `Reply to ${a.chat}` : 'Reply'}
                autoFocus
                multiline
                onSubmitEditing={sendReply}
                blurOnSubmit
                returnKeyType="send"
                style={{ flex: 1, minHeight: 40, maxHeight: 120, paddingVertical: 9, fontSize: 15, lineHeight: 20 }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Send reply"
                onPress={sendReply}
                disabled={!reply.trim() || !online}
                style={({ pressed }) => ({
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  backgroundColor: c.ink,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: !reply.trim() || !online ? 0.35 : pressed ? 0.8 : 1,
                })}
              >
                <Icon name="send" size={18} color={c.onInk} strokeWidth={2} />
              </Pressable>
            </View>
          ) : null}
        </View>
      </View>
    </SwipeRow>
  );
}

export function Alerts({ active }: { active: boolean }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const [all, setAll] = useState(false);
  // what counted as "seen" when Home came into view; rows newer than this get a dot until the next visit
  const [baseline, setBaseline] = useState<number | null>(null);
  const alerts = s.alerts ?? [];
  // a live countdown while an approval is waiting
  const ticking = alerts.some((a) => a.kind === 'approval' && a.state === 'open' && a.expires > Date.now());
  const now = useNow(ticking ? 1000 : 30_000, active);

  useEffect(() => {
    if (!active) return;
    const base = (seen: number | null) => setBaseline(seen ?? Date.now() - FIRST_RUN_MS);
    base(alertsSeen.get());
    // back from the background: what came in while away is new (it was marked seen, but nobody looked)
    let away: number | null | undefined;
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') {
        if (away === undefined) away = alertsSeen.get();
      } else if (away !== undefined) {
        base(away);
        away = undefined;
      }
    });
    return () => sub.remove();
  }, [active]);

  const newest = alerts.length ? Math.max(...alerts.map((a) => a.t)) : 0;
  useEffect(() => {
    if (active && newest) markAlertsSeen(newest);
  }, [active, newest]);

  // approvals still waiting first, then everything newest first
  const ordered = useMemo(() => {
    const waiting = alerts.filter((a) => isWaiting(a, now));
    return [...waiting, ...alerts.filter((a) => !waiting.includes(a))];
  }, [alerts, now]);

  if (s.unsupported.includes('alerts') || (s.alerts === null && s.state !== 'connected')) return null;

  const isNew = (a: NotchAlert) => baseline !== null && a.t > baseline;
  const unread = alerts.filter(isNew).length;
  const shown = all ? ordered : ordered.slice(0, PREVIEW);

  return (
    <View style={{ marginTop: 34 }}>
      <SectionHead
        label="Needs you"
        extra={
          unread ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Dot color={c.accent} />
              <Text style={[t.tiny, { color: c.accent, fontWeight: '600' }]}>{`${unread} new`}</Text>
            </View>
          ) : null
        }
        right={
          alerts.length > PREVIEW ? (
            <Pressable accessibilityRole="button" onPress={() => setAll((v) => !v)} hitSlop={10}>
              <Text style={[t.small, { color: c.ink2, fontWeight: '500' }]}>
                {all ? 'Show less' : `See all ${alerts.length}`}
              </Text>
            </Pressable>
          ) : null
        }
      />
      {s.alerts === null ? (
        <Card>
          <View style={{ padding: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Spinner color={c.ink3} />
            <Text style={[t.small, { color: c.ink3 }]}>Loading alerts…</Text>
          </View>
        </Card>
      ) : alerts.length ? (
        <Card>
          {shown.map((a, i) => (
            <View key={a.id}>
              {i > 0 ? <Hairline inset={58} /> : null}
              <AlertRow a={a} unread={isNew(a)} now={now} />
            </View>
          ))}
        </Card>
      ) : (
        <Text style={[t.small, { color: c.ink3, paddingHorizontal: 4 }]}>Nothing needs you right now.</Text>
      )}
    </View>
  );
}

