// The robot at a glance: online or not, Wi-Fi strength, firmware, how long it's been up, its volume, a switch
// for the microphone and Restart. Opened from Home's status line (and Settings > Robot).
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { connection } from '../connection';
import { RESTART_MS, restartRobot, setMute, usePending, useRestartedAt } from '../controls';
import { rssiBars, rssiLabel, uptimeText } from '../format';
import { confirm } from '../native/confirm';
import { useStore } from '../store/store';
import { useNow } from '../time';
import { type as t, useTheme } from '../theme';
import { Hairline } from './Card';
import { Dot, Toggle } from './Controls';
import { Icon } from './Icon';
import { Mark } from './Mark';
import { Sheet } from './Sheet';
import { Spinner } from './StepRow';
import { VolumeRow } from './VolumeRow';

export function WifiBars({ bars, size = 14, color, dim }: { bars: number; size?: number; color: string; dim: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: size }} accessibilityLabel={`Wi-Fi ${bars} of 4`}>
      {[0, 1, 2, 3].map((i) => (
        <View
          key={i}
          style={{ width: 3.5, height: size * (0.35 + i * 0.217), borderRadius: 1.5, backgroundColor: i < bars ? color : dim }}
        />
      ))}
    </View>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 46, gap: 12 }}>
      <Text style={[t.body, { color: c.ink, flex: 1 }]}>{label}</Text>
      {children}
    </View>
  );
}

export function RobotSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { c } = useTheme();
  const s = useStore(connection.store);
  const pend = usePending();
  const now = useNow(30_000, visible);
  const r = s.robot;
  const connected = s.state === 'connected';
  const online = connected && !!(r?.online ?? s.deviceOnline);
  const muted = !!r?.muted;
  const restartAt = useRestartedAt();
  const busy = pend.robot ?? (connected && !online && Date.now() - restartAt < RESTART_MS ? 'restart' : undefined);
  const up = r?.uptime != null && online ? uptimeText(r.uptime + (now - r.at) / 1000) : null;

  const restart = async () => {
    const ok = await confirm(
      'Restart the robot?',
      'Notch goes quiet for about half a minute while it starts again.',
      'Restart',
      false,
    );
    if (ok) restartRobot();
  };

  const status = !connected ? 'Not connected' : busy === 'restart' ? 'Restarting…' : online ? 'Online' : 'Offline';

  return (
    <Sheet visible={visible} onClose={onClose} title="Robot">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingBottom: 14 }}>
        <Mark size={40} awake={online && !muted} />
        <View style={{ flex: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            {busy === 'restart' ? <Spinner color={c.ink2} /> : <Dot color={online ? c.ok : connected ? c.danger : c.ink3} />}
            <Text style={[t.body, { color: c.ink, fontWeight: '600' }]}>{status}</Text>
          </View>
          <Text style={[t.small, { color: c.ink3, marginTop: 2 }]}>
            {muted ? "Mic off: Notch can't hear you" : online ? 'Listening for “Hey Notch”' : "Notch can't hear you right now"}
          </Text>
        </View>
      </View>

      {r ? (
        <>
          <Hairline />
          <Line label="Wi-Fi">
            {r.rssi != null && online ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <WifiBars bars={rssiBars(r.rssi)} color={c.ink2} dim={c.line} />
                <Text style={[t.body, { color: c.ink2 }]}>{rssiLabel(r.rssi)}</Text>
              </View>
            ) : (
              <Text style={[t.body, { color: c.ink3 }]}>—</Text>
            )}
          </Line>
          <Hairline />
          <Line label="Firmware">
            <Text style={[t.body, { color: r.fw ? c.ink2 : c.ink3 }]}>{r.fw ?? '—'}</Text>
          </Line>
          <Hairline />
          <Line label="Up for">
            <Text style={[t.body, { color: up ? c.ink2 : c.ink3 }]}>{up ?? '—'}</Text>
          </Line>
          {r.ip ? (
            <>
              <Hairline />
              <Line label="Address">
                <Text style={[t.body, { color: c.ink2 }]} selectable>
                  {r.ip}
                </Text>
              </Line>
            </>
          ) : null}
        </>
      ) : (
        <Text style={[t.small, { color: c.ink3, paddingVertical: 10 }]}>
          Wi-Fi, firmware and the microphone switch show up here once the Notch server is updated.
        </Text>
      )}

      <Hairline />
      <View style={{ marginHorizontal: -16 }}>
        <VolumeRow v={s.volume} connected={connected} />
      </View>

      {r ? (
        <>
          <Hairline />
          <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 58, gap: 12 }}>
            <Icon name={muted ? 'micOff' : 'mic'} size={19} color={muted ? c.warn : c.ink2} />
            <View style={{ flex: 1 }}>
              <Text style={[t.body, { color: c.ink }]}>Mute microphone</Text>
              <Text style={[t.small, { color: c.ink3 }]}>
                {muted ? 'Turn it back on here or with the button on the robot.' : "Notch won't hear anything while it's on."}
              </Text>
            </View>
            <Toggle value={muted} onChange={(v) => setMute(v)} disabled={!connected} label="Mute microphone" />
          </View>
          <Hairline />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Restart robot"
            onPress={restart}
            disabled={!online || !!busy}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 52,
              opacity: !online || busy ? 0.4 : pressed ? 0.6 : 1,
            })}
          >
            <Icon name="power" size={19} color={c.ink2} />
            <Text style={[t.body, { color: c.ink }]}>Restart robot</Text>
          </Pressable>
        </>
      ) : null}
    </Sheet>
  );
}
