// One conversation (from Chats), or a new chat (id = null).
// A conversation shows the server's messages; if it's still going (`open`) the composer is there to carry on.
// What you send from here shows at once (store/talk.ts) and gives way to the server's copy once that arrives:
// your bubble when the server has the same words, the steps and answer when the server has Notch's reply.
// A new chat starts empty; what you send continues the server's current conversation, so it shows up in Chats too.
// Long-press one of Notch's replies to pin it (web: the pin on hover). The ⋯ in the header continues the
// conversation in Claude Code or deletes it. Opened from a search result or a pin, it scrolls to that message.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  type ScrollViewInstance,
  Share,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banner } from '../components/Banner';
import { ErrorRow, NotchText, UserBubble } from '../components/Bubble';
import { Icon } from '../components/Icon';
import { confirmDeleteConversation, continueInClaudeCode } from '../chatActions';
import { pinMessage, unpin } from '../controls';
import * as haptics from '../native/haptics';
import { openActions } from '../store/sheet';
import { Composer } from '../components/Composer';
import { Chip, IconButton } from '../components/Controls';
import { Mark } from '../components/Mark';
import { StepGroup } from '../components/StepRow';
import { ThinkingDots } from '../components/ThinkingDots';
import { type ConvMessage, type Pin, connection, useOnline } from '../connection';
import { OFFLINE_NOTE } from '../components/SwipeRow';
import type { Step } from '../steps';
import { type Exchange, OWN_SOURCE, sendAudio, sendText, useTalk } from '../store/talk';
import { useStore } from '../store/store';
import { clock, dayAndTime } from '../time';
import { nativeDriver, page, type as t, useTheme } from '../theme';
import { QUICK } from './HomeScreen';

type Item =
  | { kind: 'user'; key: string; text: string; source?: string; voice?: boolean; transcribing?: boolean; t?: number }
  | { kind: 'notch'; key: string; text: string; t?: number; ts?: number }
  | { kind: 'steps'; key: string; steps: Step[]; active: boolean }
  | { kind: 'error'; key: string; text: string };

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const stripEmotion = (s: string) => s.replace(/^\[[a-z ]{1,24}\]\s*/i, '');
const WINDOW_MS = 120_000; // a server message this long before we sent ours can't be ours

function serverItems(messages: ConvMessage[]): Item[] {
  const out: Item[] = [];
  let steps: Step[] = [];
  const flush = (i: number) => {
    if (!steps.length) return;
    out.push({ kind: 'steps', key: `ss${i}`, steps, active: false });
    steps = [];
  };
  messages.forEach((m, i) => {
    if (m.role === 'step') {
      steps.push({ key: `st${i}`, tool: m.text, label: m.text, detail: '', raw: [m.text], status: 'done' });
      return;
    }
    flush(i);
    if (m.role === 'user') out.push({ kind: 'user', key: `su${i}`, text: m.text, source: m.source, t: m.t });
    else out.push({ kind: 'notch', key: `sn${i}`, text: stripEmotion(m.text), t: m.t, ts: m.ts });
  });
  flush(messages.length);
  return out;
}

/** The server's messages, then whatever of ours the server doesn't have yet. */
function merge(messages: ConvMessage[], exchanges: Exchange[]): Item[] {
  const items = serverItems(messages);
  const claimed = new Set<number>();
  for (const ex of exchanges) {
    const since = ex.sentAt - WINDOW_MS;
    const find = (from: number, ok: (m: ConvMessage) => boolean) =>
      messages.findIndex((m, i) => i >= from && !claimed.has(i) && m.t >= since && ok(m));
    const ui = ex.text ? find(0, (m) => m.role === 'user' && norm(m.text) === norm(ex.text)) : -1;
    if (ui >= 0) claimed.add(ui);
    let ai = -1;
    if (ex.answer) {
      const want = norm(ex.answer);
      ai = find(ui + 1, (m) => m.role === 'assistant' && norm(stripEmotion(m.text)) === want);
      // the server may store the reply a little differently: any reply after our message counts once we're done
      if (ai < 0 && ex.done && ui >= 0) ai = find(ui + 1, (m) => m.role === 'assistant');
      if (ai >= 0) claimed.add(ai);
    }
    if (ui < 0) {
      items.push({
        kind: 'user',
        key: `lu${ex.askId}`,
        text: ex.text,
        voice: ex.voice,
        transcribing: ex.transcribing,
        source: ex.voice ? 'voice' : OWN_SOURCE,
      });
    }
    if (ai < 0) {
      if (ex.steps.length) items.push({ kind: 'steps', key: `ls${ex.askId}`, steps: ex.steps, active: !ex.done });
      if (ex.answer) items.push({ kind: 'notch', key: `ln${ex.askId}`, text: ex.answer });
    }
    if (ex.error) items.push({ kind: 'error', key: `le${ex.askId}`, text: ex.error });
  }
  return items;
}

function Header({ title, sub, onBack, onMore }: { title: string; sub?: string; onBack: () => void; onMore?: () => void }) {
  const { c } = useTheme();
  return (
    <View style={{ height: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 }}>
      <IconButton name="chevronLeft" label="Back to chats" onPress={onBack} size={24} color={c.ink} />
      <View style={{ flex: 1, alignItems: 'center', paddingHorizontal: 4 }}>
        <Text accessibilityRole="header" style={[t.title, { color: c.ink, fontSize: 16 }]} numberOfLines={1}>
          {title}
        </Text>
        {sub ? (
          <Text style={[t.tiny, { color: c.ink3, marginTop: 1 }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {onMore ? (
        <IconButton name="more" label="More for this conversation" onPress={onMore} size={20} color={c.ink2} />
      ) : (
        <View style={{ width: 40 }} />
      )}
    </View>
  );
}

const PIN_SLACK_MS = 1500; // a pin's time vs the message's (rounding)
const touchWeb =
  Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;

function findPin(pins: Pin[] | null, conv: string | null, it: { t?: number; text: string }): Pin | undefined {
  if (!pins || !conv) return undefined;
  return pins.find(
    (p) => p.conversation === conv && ((it.t && p.t && Math.abs(p.t - it.t) < PIN_SLACK_MS) || norm(p.text) === norm(it.text)),
  );
}

/** One of Notch's replies from the server's copy: long-press for Pin / Share; on the web a pin shows on hover. */
function NotchReply({
  text,
  pinned,
  onPin,
  highlight,
}: {
  text: string;
  pinned: boolean;
  onPin: () => void;
  highlight?: Animated.Value;
}) {
  const { c } = useTheme();
  const [hover, setHover] = useState(false);
  const online = useOnline();
  const web = Platform.OS === 'web';
  const menu = () => {
    haptics.select();
    openActions({
      message: online ? undefined : OFFLINE_NOTE,
      actions: [
        { label: pinned ? 'Unpin' : 'Pin', icon: 'pin', disabled: !online, onPress: onPin },
        { label: 'Share…', icon: 'send', onPress: () => Share.share({ message: text }).catch(() => {}) },
      ],
    });
  };
  return (
    <Pressable
      onLongPress={menu}
      delayLongPress={380}
      onHoverIn={web ? () => setHover(true) : undefined}
      onHoverOut={web ? () => setHover(false) : undefined}
      accessibilityActions={[{ name: 'pin', label: pinned ? 'Unpin' : 'Pin' }]}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === 'pin' && onPin()}
      style={{ position: 'relative' }}
    >
      {highlight ? (
        <Animated.View
          pointerEvents="none"
          style={{ position: 'absolute', left: -10, right: -10, top: 6, bottom: -2, borderRadius: 12, backgroundColor: c.surface2, opacity: highlight }}
        />
      ) : null}
      <Text selectable={web} style={[t.body, { color: c.ink, marginTop: 12, marginBottom: 4, paddingRight: web ? 28 : 0 }]}>
        {text}
      </Text>
      {pinned && !web ? (
        <View style={{ position: 'absolute', right: -14, top: 16 }} pointerEvents="none">
          <Icon name="pin" size={12} color={c.ink3} />
        </View>
      ) : null}
      {web ? (
        // always there, shown on hover (or while pinned): unmounting it on hover-out would eat the click
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={pinned ? 'Unpin' : 'Pin'}
          onPress={onPin}
          disabled={!online}
          pointerEvents={touchWeb && !pinned ? 'none' : 'auto'}
          style={({ pressed }) => ({
            position: 'absolute',
            right: -4,
            top: 10,
            width: 28,
            height: 28,
            borderRadius: 14,
            alignItems: 'center',
            justifyContent: 'center',
            opacity: hover ? 1 : pinned ? 0.7 : 0,
            backgroundColor: pressed ? c.line : hover ? c.surface2 : 'transparent',
          })}
        >
          <Icon name="pin" size={14} color={pinned ? c.ink2 : c.ink3} />
        </Pressable>
      ) : null}
    </Pressable>
  );
}

function NewChatEmpty({ onPick, disabled }: { onPick: (s: string) => void; disabled: boolean }) {
  const { c } = useTheme();
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, paddingBottom: 24 }}>
      <Mark size={44} />
      <Text style={[t.greeting, { color: c.ink, marginTop: 22, textAlign: 'center' }]}>Talk to Notch</Text>
      <Text style={[t.body, { color: c.ink2, marginTop: 8, textAlign: 'center' }]}>
        Type, or hold the mic and say it.
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 24, maxWidth: 380 }}>
        {QUICK.map((s) => (
          <Chip key={s} label={s} onPress={() => onPick(s)} disabled={disabled} />
        ))}
      </View>
    </View>
  );
}

export function ThreadScreen({
  id,
  scope,
  focus,
  focusT,
  onBack,
}: {
  id: string | null;
  scope: string;
  focus?: 'type' | 'voice';
  /** open scrolled to the message from about this time (ms) */
  focusT?: number;
  onBack: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useStore(connection.store);
  const talk = useTalk();
  const [kb, setKb] = useState(false);
  const [hint, setHint] = useState('');
  const scroll = useRef<ScrollViewInstance>(null);
  const firstScroll = useRef(true);
  const layouts = useRef<Record<string, number>>({});
  const focused = useRef(!focusT); // done scrolling to focusT (or nothing to do)
  const glow = useRef(new Animated.Value(0)).current;
  const connected = s.state === 'connected';

  // slide in from the right a little
  const enter = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(enter, { toValue: 1, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
  }, [enter]);

  const detail = id && id in s.threads ? s.threads[id] : undefined; // undefined: loading, null: unknown
  const summary = id ? s.conversations?.find((x) => x.id === id) : undefined;
  const exchanges = useMemo(() => talk.exchanges.filter((e) => e.scope === scope), [talk.exchanges, scope]);

  // fetch it, and again whenever the server says something changed or an answer of ours lands
  useEffect(() => {
    if (id && connected) connection.requestConversation(id);
  }, [id, connected]);
  useEffect(() => {
    if (!id) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refetch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => connection.requestConversation(id), 250);
    };
    const offs = [connection.on('conversationsChanged', refetch), connection.on('answer', refetch)];
    return () => {
      clearTimeout(timer);
      offs.forEach((off) => off());
    };
  }, [id]);

  useEffect(() => {
    const show = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => {
      setKb(true);
      setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 60);
    });
    const hide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  useEffect(() => {
    if (!hint) return;
    const tm = setTimeout(() => setHint(''), 4000);
    return () => clearTimeout(tm);
  }, [hint]);

  const onError = useCallback((m: string) => setHint(m), []);
  const onSend = useCallback(
    (text: string) => {
      const ok = sendText(text, scope);
      if (!ok) setHint("Notch isn't connected right now.");
      return ok;
    },
    [scope],
  );
  const onSendAudio = useCallback(
    (b64: string, liveId?: string | null) => {
      const ok = sendAudio(b64, scope, liveId);
      if (!ok) setHint("Notch isn't connected right now.");
      return ok;
    },
    [scope],
  );

  const items = useMemo(() => merge(detail?.messages ?? [], exchanges), [detail, exchanges]);
  // the message nearest focusT (search result or pin)
  const target = useMemo(() => {
    if (!focusT) return null;
    let best: { key: string; d: number } | null = null;
    for (const it of items) {
      if ((it.kind === 'user' || it.kind === 'notch') && it.t) {
        const d = Math.abs(it.t - focusT);
        if (!best || d < best.d) best = { key: it.key, d };
      }
    }
    return best?.key ?? null;
  }, [items, focusT]);

  const scrollToTarget = useCallback(() => {
    if (focused.current || !target) return false;
    const y = layouts.current[target];
    if (y === undefined) return false;
    focused.current = true;
    scroll.current?.scrollTo({ y: Math.max(0, y - 90), animated: false });
    glow.setValue(1);
    Animated.timing(glow, { toValue: 0, duration: 2200, delay: 500, easing: Easing.out(Easing.quad), useNativeDriver: nativeDriver }).start();
    return true;
  }, [target, glow]);

  const togglePin = useCallback(
    (it: { text: string; t?: number; ts?: number }) => {
      if (!id) return;
      const p = findPin(s.pins, id, it);
      if (p) unpin(p.id);
      else pinMessage(id, it.ts ?? Math.round((it.t ?? Date.now()) / 1000), it.text);
    },
    [id, s.pins],
  );
  const waiting = exchanges.some((e) => !e.done);
  const isNew = id === null;
  const open = isNew || !!(detail ? detail.open : summary?.open);
  const conv = detail ?? summary;
  const title = isNew ? 'New chat' : conv?.title || conv?.preview || 'Conversation';
  const sub = isNew ? undefined : conv ? (conv.open ? `Ongoing · started ${clock(conv.start)}` : dayAndTime(conv.start)) : undefined;
  const loading = !isNew && detail === undefined;

  const more = () => {
    if (!id) return;
    openActions({
      title,
      message: connected ? undefined : OFFLINE_NOTE,
      actions: [
        { label: 'Continue in Claude Code', icon: 'terminal', disabled: !connected, onPress: () => continueInClaudeCode(id) },
        {
          label: 'Delete conversation',
          icon: 'trash',
          destructive: true,
          disabled: !connected,
          onPress: async () => {
            if (await confirmDeleteConversation(id, title)) onBack();
          },
        },
      ],
    });
  };

  let body;
  if (loading && !exchanges.length) {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        {connected ? <ActivityIndicator color={c.ink3} /> : <Text style={[t.small, { color: c.ink3 }]}>Not connected</Text>}
      </View>
    );
  } else if (!isNew && detail === null && !exchanges.length) {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }}>
        <Text style={[t.body, { color: c.ink2, textAlign: 'center' }]}>This conversation isn't on Notch any more.</Text>
      </View>
    );
  } else if (isNew && !items.length) {
    body = <NewChatEmpty onPick={(q) => onSend(q)} disabled={!connected} />;
  } else {
    body = (
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        {items.map((it) => {
          let node;
          switch (it.kind) {
            case 'user':
              node = <UserBubble text={it.text} voice={it.voice} transcribing={it.transcribing} source={it.source} />;
              if (it.key === target) {
                node = (
                  <View>
                    <Animated.View
                      pointerEvents="none"
                      style={{ position: 'absolute', left: -10, right: -10, top: 8, bottom: -4, borderRadius: 14, backgroundColor: c.surface2, opacity: glow }}
                    />
                    {node}
                  </View>
                );
              }
              break;
            case 'notch':
              node =
                id && it.t ? (
                  <NotchReply
                    text={it.text}
                    pinned={!!findPin(s.pins, id, it)}
                    onPin={() => togglePin(it)}
                    highlight={it.key === target ? glow : undefined}
                  />
                ) : (
                  <NotchText text={it.text} />
                );
              break;
            case 'steps':
              node = <StepGroup steps={it.steps} active={it.active} />;
              break;
            case 'error':
              node = <ErrorRow text={it.text} />;
              break;
            default:
              return null;
          }
          return (
            <View
              key={it.key}
              onLayout={
                focusT
                  ? (e) => {
                      layouts.current[it.key] = e.nativeEvent.layout.y;
                      if (it.key === target) scrollToTarget();
                    }
                  : undefined
              }
            >
              {node}
            </View>
          );
        })}
        {waiting ? <ThinkingDots /> : null}
        {!isNew && conv && !open ? (
          <Text style={[t.tiny, { color: c.ink3, textAlign: 'center', marginTop: 28 }]}>{`Ended · ${clock(conv.end)}`}</Text>
        ) : null}
      </View>
    );
  }

  return (
    <Animated.View
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        backgroundColor: c.bg,
        opacity: enter,
        transform: [{ translateX: enter.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }],
      }}
    >
      <View style={{ paddingTop: insets.top }}>
        <View style={page}>
          <Header title={title} sub={sub} onBack={onBack} onMore={!isNew && conv ? more : undefined} />
        </View>
        <Banner />
      </View>

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          ref={scroll}
          style={{ flex: 1 }}
          contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 20, paddingTop: 4, paddingBottom: open ? 16 : 28 }}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          onContentSizeChange={() => {
            // opened at a message: stay there until something new is sent from here
            if (focusT && !exchanges.length) {
              scrollToTarget();
              return;
            }
            scroll.current?.scrollToEnd({ animated: !firstScroll.current });
            if (items.length) firstScroll.current = false;
          }}
        >
          <View style={[page, { flexGrow: 1 }]}>{body}</View>
        </ScrollView>

        {open ? (
          <View style={page}>
            {hint ? (
              <Text style={[t.small, { color: c.ink2, textAlign: 'center', paddingHorizontal: 24, paddingBottom: 2 }]}>
                {hint}
              </Text>
            ) : null}
            <Composer
              onSend={onSend}
              onSendAudio={onSendAudio}
              connected={connected}
              onError={onError}
              bottomInset={kb ? 8 : Math.max(insets.bottom, 10)}
              autoFocus={focus === 'type'}
              autoListen={focus === 'voice'}
            />
          </View>
        ) : (
          <View style={{ height: insets.bottom }} />
        )}
      </KeyboardAvoidingView>
    </Animated.View>
  );
}
