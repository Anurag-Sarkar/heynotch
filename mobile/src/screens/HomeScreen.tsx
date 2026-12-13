// Home: a short greeting, the robot and your computers, a way to talk to Notch, the morning brief, what needs you,
// and what Notch is keeping track of. Alerts and tracking come from the server (connection.ts keeps them fresh).
// Quiet hours sit beside the greeting (the moon); tapping the robot opens its card (Wi-Fi, mic, restart).
import { useEffect, useState } from 'react';
import { Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Alerts } from '../components/AlertList';
import { BriefCard } from '../components/BriefCard';
import { Chip, Dot, IconButton } from '../components/Controls';
import { Icon } from '../components/Icon';
import { Mark } from '../components/Mark';
import { QuietSheet, quietText } from '../components/QuietSheet';
import { RobotSheet } from '../components/RobotSheet';
import { OFFLINE_NOTE } from '../components/SwipeRow';
import { Keeping, Remembering } from '../components/TrackList';
import { connection } from '../connection';
import { RESTART_MS, useRestartedAt } from '../controls';
import { useStore } from '../store/store';
import { clock, dayAndTime, longDate, startOfDay, useNow } from '../time';
import { page, radius, type as t, useTheme } from '../theme';

export const QUICK = ['Start work', 'Brief me', 'What did I download today?'];
const BRIEF_REFRESH_MS = 10 * 60_000;
let lastBrief = 0;

export function greeting(name: string, d = new Date()) {
  const h = d.getHours();
  const part =
    h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : h >= 17 && h < 23 ? 'Good evening' : 'Hello';
  const first = name.trim().split(/\s+/)[0];
  return first ? `${part}, ${first}` : part;
}

// ---------------- status and talking ----------------

function StatusLine({ onRobot, onQuiet, now }: { onRobot: () => void; onQuiet: () => void; now: number }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const restartAt = useRestartedAt();
  if (s.state !== 'connected') {
    // not connected (yet): say so quietly, and how fresh what's below is
    const offline = s.state === 'offline';
    const updated = s.updatedAt
      ? `updated ${s.updatedAt >= startOfDay(now) ? clock(s.updatedAt) : dayAndTime(s.updatedAt, now).replace(' · ', ' ')}`
      : '';
    const what = offline ? (updated ? 'Offline' : s.error || "Couldn't reach Notch") : 'Connecting…';
    return (
      <View style={{ marginTop: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Dot color={offline ? c.danger : c.warn} />
          <Text style={[t.small, { color: c.ink2, flexShrink: 1 }]} numberOfLines={1}>
            {updated ? `${what} · ${updated}` : what}
          </Text>
          {offline ? (
            <Pressable accessibilityRole="button" onPress={() => connection.reconnectNow()} hitSlop={10}>
              <Text style={[t.small, { color: c.ink, fontWeight: '600' }]}>Retry</Text>
            </Pressable>
          ) : null}
        </View>
        {updated && offline ? (
          <Text style={[t.small, { color: c.ink3, marginTop: 4 }]}>
            {`What Notch last told this ${Platform.OS === 'web' ? 'browser' : 'phone'}. ${OFFLINE_NOTE.replace('Needs', 'Changes need')}`}
          </Text>
        ) : null}
      </View>
    );
  }
  const online = s.robot?.online ?? s.deviceOnline;
  const muted = !!s.robot?.muted;
  const restarting = !online && now - restartAt < RESTART_MS;
  const robot = online === null ? 'Robot' : online ? 'Robot online' : restarting ? 'Robot restarting…' : 'Robot offline';
  const quiet = s.quietUntil > now;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16, rowGap: 6, marginTop: 10 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${robot}${muted ? ', mic off' : ''}. Show the robot`}
        onPress={onRobot}
        hitSlop={8}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 7, opacity: pressed ? 0.55 : 1 })}
      >
        <Dot color={online ? c.ok : restarting ? c.warn : c.ink3} />
        <Text style={[t.small, { color: c.ink2 }]}>{robot}</Text>
        {muted ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={[t.small, { color: c.ink3 }]}>·</Text>
            <Icon name="micOff" size={14} color={c.warn} strokeWidth={1.8} />
            <Text style={[t.small, { color: c.ink2 }]}>Mic off</Text>
          </View>
        ) : null}
      </Pressable>
      {s.computers.length ? (
        s.computers.map((comp) => (
          <View key={comp.name || comp.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
            <Icon name="laptop" size={15} color={c.ink3} />
            <Text style={[t.small, { color: c.ink2, flexShrink: 1 }]} numberOfLines={1}>
              {comp.label || comp.name}
            </Text>
          </View>
        ))
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon name="laptop" size={15} color={c.ink3} />
          <Text style={[t.small, { color: c.ink3 }]}>No computer connected</Text>
        </View>
      )}
      {quiet ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${quietText(s.quietUntil, now)}. Change quiet hours`}
          onPress={onQuiet}
          hitSlop={8}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 6, opacity: pressed ? 0.55 : 1 })}
        >
          <Icon name="moon" size={14} color={c.ink2} strokeWidth={1.8} />
          <Text style={[t.small, { color: c.ink2 }]}>{quietText(s.quietUntil, now)}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function TalkBar({ onType, onVoice }: { onType: () => void; onVoice: () => void }) {
  const { c, scheme } = useTheme();
  return (
    <View
      style={{
        marginTop: 24,
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: c.surface,
        borderRadius: radius.composer,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: c.line,
        minHeight: 52,
        paddingLeft: 18,
        paddingRight: 7,
        shadowColor: '#000',
        shadowOpacity: scheme === 'light' ? 0.04 : 0,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 2 },
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Message Notch"
        onPress={onType}
        style={{ flex: 1, height: 50, justifyContent: 'center' }}
      >
        <Text style={[t.body, { color: c.ink3 }]}>Message Notch</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Talk to Notch"
        onPress={onVoice}
        hitSlop={6}
        style={({ pressed }) => ({
          width: 38,
          height: 38,
          borderRadius: 19,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed ? c.surface2 : 'transparent',
        })}
      >
        <Icon name="mic" size={20} color={c.ink2} />
      </Pressable>
    </View>
  );
}

// ---------------- the screen ----------------

export function HomeScreen({
  active,
  onTalk,
  onQuick,
}: {
  active: boolean;
  onTalk: (how: 'type' | 'voice') => void;
  onQuick: (text: string) => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useStore(connection.store);
  const connected = s.state === 'connected';
  const now = useNow(60_000, active);
  const [refreshing, setRefreshing] = useState(false);
  const [robotOpen, setRobotOpen] = useState(false);
  const [quietOpen, setQuietOpen] = useState(false);
  const quiet = s.quietUntil > now;

  // the brief changes through the morning: look again when Home comes back into view
  useEffect(() => {
    if (!active || !connected) return;
    if (Date.now() - lastBrief > BRIEF_REFRESH_MS) {
      lastBrief = Date.now();
      connection.requestBrief();
    }
  }, [active, connected]);

  const refresh = () => {
    if (!connected) {
      connection.reconnectNow();
      return;
    }
    setRefreshing(true);
    connection.requestAlerts();
    connection.requestTracking();
    connection.requestConversations();
    connection.requestBrief();
    lastBrief = Date.now();
    setTimeout(() => setRefreshing(false), 700);
  };

  return (
    <>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingTop: insets.top + 18, paddingBottom: 36, paddingHorizontal: 20 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        refreshControl={
          Platform.OS === 'web' ? undefined : (
            <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.ink3} colors={[c.ink3]} />
          )
        }
      >
        <View style={page}>
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 40, marginRight: -8 }}>
            <Mark size={30} awake={connected && !!(s.robot?.online ?? s.deviceOnline) && !s.robot?.muted} />
            <View style={{ flex: 1 }} />
            {s.quietKnown ? (
              <IconButton
                name="moon"
                label={quiet ? `${quietText(s.quietUntil, now)}. Change quiet hours` : 'Quiet hours'}
                onPress={() => setQuietOpen(true)}
                size={19}
                color={quiet ? c.ink : c.ink3}
              />
            ) : null}
          </View>
          <Text style={[t.label, { color: c.ink3, marginTop: 16 }]}>{longDate(now)}</Text>
          <Text accessibilityRole="header" style={[t.greeting, { color: c.ink, marginTop: 6 }]}>
            {greeting(s.user, new Date(now))}
          </Text>
          <StatusLine onRobot={() => setRobotOpen(true)} onQuiet={() => setQuietOpen(true)} now={now} />
          <TalkBar onType={() => onTalk('type')} onVoice={() => onTalk('voice')} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
            {QUICK.map((q) => (
              <Chip key={q} label={q} onPress={() => onQuick(q)} disabled={!connected} />
            ))}
          </View>
          <BriefCard />
          <Alerts active={active} />
          <Keeping active={active} />
          <Remembering />
          {!connected && !s.updatedAt && s.tracking === null && s.alerts === null ? (
            <Text style={[t.small, { color: c.ink3, marginTop: 34, paddingHorizontal: 4 }]}>
              {`Nothing saved on this ${Platform.OS === 'web' ? 'browser' : 'phone'} yet. Home fills in as soon as Notch can be reached, and stays here when it can't.`}
            </Text>
          ) : null}
          {s.unsupported.includes('alerts') && s.unsupported.includes('tracking') ? (
            <Text style={[t.small, { color: c.ink3, marginTop: 34, paddingHorizontal: 4 }]}>
              Alerts and what Notch is keeping track of will show up here once the Notch server is updated.
            </Text>
          ) : null}
        </View>
      </ScrollView>
      <RobotSheet visible={robotOpen} onClose={() => setRobotOpen(false)} />
      <QuietSheet visible={quietOpen} onClose={() => setQuietOpen(false)} />
    </>
  );
}
