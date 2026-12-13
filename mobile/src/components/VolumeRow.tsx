// The robot's volume row (Settings): − / ten bars / +. Same 1-10 as the website and the desktop app.
import { Pressable, Text, View } from 'react-native';
import { type Volume, connection } from '../connection';
import * as haptics from '../native/haptics';
import { type as t, useTheme } from '../theme';
import { Icon } from './Icon';

export function VolumeRow({ v, connected }: { v: Volume | null; connected: boolean }) {
  const { c } = useTheme();
  const set = (change: { level?: number; step?: number }) => {
    haptics.tap();
    connection.setVolume(change);
  };
  const btn = (step: number) => (
    <Pressable
      onPress={() => set({ step })}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={step > 0 ? 'Louder' : 'Quieter'}
      style={({ pressed }) => ({
        width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center',
        backgroundColor: pressed ? c.surface2 : 'transparent',
      })}
    >
      <Icon name={step > 0 ? 'plus' : 'minus'} size={16} color={c.ink2} />
    </Pressable>
  );
  return (
    <View style={{ minHeight: 50, paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ flex: 1 }}>
        <Text style={[t.body, { color: c.ink }]}>Volume</Text>
        <Text style={[t.small, { color: c.ink3, marginTop: 1 }]} numberOfLines={1}>
          {!connected ? 'Not connected' : v ? "Robot's voice and sounds" : 'Loading…'}
        </Text>
      </View>
      {v && connected ? (
        <>
          {btn(-1)}
          <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 20 }} accessibilityLabel={`Volume ${v.level} of ${v.levels}`}>
            {Array.from({ length: v.levels }, (_, i) => (
              <Pressable key={i} onPress={() => set({ level: i + 1 })} hitSlop={{ top: 10, bottom: 10 }}>
                <View style={{ width: 6, height: 6 + i * 1.4, borderRadius: 2, backgroundColor: i < v.level ? c.ink2 : c.line }} />
              </Pressable>
            ))}
          </View>
          {btn(1)}
          <Text style={[t.small, { color: c.ink2, minWidth: 16, textAlign: 'right' }]}>{v.level}</Text>
        </>
      ) : null}
    </View>
  );
}

