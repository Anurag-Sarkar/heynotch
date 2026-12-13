// The steps Notch takes (tool calls): one quiet ink3 row each with a small status glyph. Tap a row for the details.
// Once the answer is in, a group of more than two steps folds into one "N steps" row.
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, LayoutAnimation, Platform, Pressable, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import type { Step } from '../steps';
import { mono, nativeDriver, type as t, useTheme } from '../theme';
import { Icon } from './Icon';

export function Spinner({ color }: { color: string }) {
  const spin = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const a = Animated.loop(
      Animated.timing(spin, { toValue: 1, duration: 900, easing: Easing.linear, useNativeDriver: nativeDriver }),
    );
    a.start();
    return () => a.stop();
  }, [spin]);
  const rotate = spin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });
  return (
    <Animated.View style={{ width: 12, height: 12, transform: [{ rotate }] }}>
      <Svg width={12} height={12} viewBox="0 0 12 12">
        <Circle cx="6" cy="6" r="4.5" stroke={color} strokeOpacity={0.25} strokeWidth={1.6} fill="none" />
        <Circle
          cx="6"
          cy="6"
          r="4.5"
          stroke={color}
          strokeWidth={1.6}
          fill="none"
          strokeDasharray="8 30"
          strokeLinecap="round"
        />
      </Svg>
    </Animated.View>
  );
}

function Glyph({ status }: { status: Step['status'] }) {
  const { c } = useTheme();
  if (status === 'running') return <Spinner color={c.ink3} />;
  if (status === 'failed') return <Icon name="cross" size={13} color={c.danger} strokeWidth={2} />;
  if (status === 'waiting') return <View style={{ width: 7, height: 7, borderRadius: 4, margin: 3, backgroundColor: c.warn }} />;
  return <Icon name="check" size={13} color={c.ok} strokeWidth={2} />;
}

function animate() {
  if (Platform.OS !== 'web') LayoutAnimation.configureNext(LayoutAnimation.create(180, 'easeOut', 'opacity'));
}

export function StepRow({ step }: { step: Step }) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const label = step.status === 'waiting' ? `Waiting for your OK: ${step.label.toLowerCase()}` : step.label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}${step.detail ? `, ${step.detail}` : ''}`}
      onPress={() => {
        animate();
        setOpen((o) => !o);
      }}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, paddingVertical: 3 })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 14, alignItems: 'center' }}>
          <Glyph status={step.status} />
        </View>
        <Text style={[t.small, { color: c.ink3, flexShrink: 1 }]} numberOfLines={1}>
          {label}
          {step.detail ? <Text style={{ color: c.ink3 }}>{`  ·  ${step.detail}`}</Text> : null}
        </Text>
      </View>
      {open ? (
        <Text
          selectable
          style={{ fontFamily: mono, fontSize: 11, lineHeight: 16, color: c.ink3, marginLeft: 22, marginTop: 4 }}
        >
          {step.raw.join('\n')}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function StepGroup({ steps, active }: { steps: Step[]; active: boolean }) {
  const { c } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const fold = !active && steps.length > 2 && !expanded;
  const failed = steps.filter((s) => s.status === 'failed').length;

  if (fold) {
    return (
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          animate();
          setExpanded(true);
        }}
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1, paddingVertical: 3, marginTop: 10 })}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ width: 14, alignItems: 'center' }}>
            <Glyph status={failed ? 'failed' : 'done'} />
          </View>
          <Text style={[t.small, { color: c.ink3 }]}>
            {`${steps.length} steps${failed ? `, ${failed} didn't work` : ''}`}
          </Text>
          <Icon name="chevronDown" size={13} color={c.ink3} />
        </View>
      </Pressable>
    );
  }

  return (
    <View style={{ marginTop: 10 }}>
      {steps.map((s) => (
        <StepRow key={s.key} step={s} />
      ))}
    </View>
  );
}
