// Chats: every conversation with Notch (said to the robot, typed on a computer, the phone or the web app), grouped
// by day, with a search box. Tap one to read it (and carry on if it's still going), or start a new chat.
// Pinned replies sit at the top. Searching 2+ characters also looks inside messages. Swipe a chat (or long-press,
// or ⋯ on the web) to continue it in Claude Code or delete it.
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Banner } from '../components/Banner';
import { Dot, IconButton, SecondaryButton } from '../components/Controls';
import { Icon, type IconName } from '../components/Icon';
import { sourceIcon, sourceLabel } from '../components/Sources';
import { Spinner } from '../components/StepRow';
import { type RowAction, SwipeRow } from '../components/SwipeRow';
import { confirmDeleteConversation, continueInClaudeCode } from '../chatActions';
import { type ConvSummary, type Pin, type SearchHit, connection } from '../connection';
import { unpin } from '../controls';
import { useStore } from '../store/store';
import { BUCKETS, type DayBucket, dayBucket, listTime, useNow } from '../time';
import { page, radius, sans, serif, type as t, useTheme } from '../theme';
import { ThreadScreen } from './ThreadScreen';

export type ChatView =
  | { kind: 'list' }
  | { kind: 'thread'; id: string; scope: string; focusT?: number }
  | { kind: 'new'; scope: string; focus?: 'type' | 'voice' };

const PINS_PREVIEW = 3;
const GROUP_GAP = 26; // above each day label (rows bring their own space below it)
const SEARCH_DEBOUNCE_MS = 250;

function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const { c, scheme } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        height: 36,
        paddingHorizontal: 11,
        borderRadius: radius.control,
        backgroundColor: c.surface2,
      }}
    >
      <Icon name="search" size={15} color={c.ink3} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder="Search chats"
        placeholderTextColor={c.ink3}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        keyboardAppearance={scheme}
        selectionColor={c.accent}
        accessibilityLabel="Search chats"
        style={[
          t.body,
          { flex: 1, height: 36, fontSize: 15, color: c.ink, fontFamily: sans, paddingVertical: 0 },
          Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : null,
        ]}
      />
      {value ? (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => onChange('')} hitSlop={10}>
          <Icon name="close" size={15} color={c.ink3} />
        </Pressable>
      ) : null}
    </View>
  );
}

// Rows breathe: generous padding, no lines between them, one quiet line under the title.
const ROW = { paddingHorizontal: 20, paddingVertical: 14 } as const;
const TITLE = { fontSize: 15, lineHeight: 20, fontWeight: '600' as const, letterSpacing: -0.1 };

/** The one source worth showing: said to the robot, else typed on a computer, else on the phone / web. */
function mainSource(sources: string[]): IconName | null {
  for (const s of ['voice', 'computer', 'desktop', 'phone', 'web']) if (sources.includes(s)) return sourceIcon(s);
  return null;
}

function convTitle(conv: ConvSummary) {
  return conv.title || conv.preview || 'Conversation';
}

function ConvRow({ conv, now, onPress }: { conv: ConvSummary; now: number; onPress: () => void }) {
  const { c } = useTheme();
  const title = convTitle(conv);
  // a named conversation shows how it ended; an unnamed one is already titled by how it began
  const sub = conv.title ? conv.last || conv.preview : conv.last && norm(conv.last) !== norm(conv.preview) ? conv.last : '';
  const icon = mainSource(conv.sources);
  const cont: RowAction = { key: 'continue', label: 'Continue in Claude Code', icon: 'terminal', onPress: () => continueInClaudeCode(conv.id) };
  const del: RowAction = {
    key: 'delete',
    label: 'Delete',
    icon: 'trash',
    destructive: true,
    onPress: () => {
      confirmDeleteConversation(conv.id, title);
    },
  };
  return (
    <SwipeRow
      actions={[cont, del]}
      swipe={[{ ...cont, label: 'Continue' }, del]}
      title={title}
      onPress={onPress}
      bg={c.bg}
      label={`${title}${conv.open ? ', ongoing' : `, ${listTime(conv.end, now)}`}`}
    >
      <View style={ROW}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Text style={[t.body, TITLE, { color: c.ink, flex: 1 }]} numberOfLines={1}>
            {title}
          </Text>
          {conv.open ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Dot color={c.ok} />
              <Text style={[t.tiny, { color: c.ink2 }]}>Now</Text>
            </View>
          ) : (
            <Text style={[t.tiny, { color: c.ink3, fontVariant: ['tabular-nums'] }]}>{listTime(conv.end, now)}</Text>
          )}
          {icon ? (
            <View accessibilityLabel={conv.sources.map(sourceLabel).filter(Boolean).join(', ')}>
              <Icon name={icon} size={13} color={c.ink3} strokeWidth={1.8} />
            </View>
          ) : null}
        </View>
        {sub ? (
          <Text style={[t.small, { color: c.ink3, marginTop: 5 }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
    </SwipeRow>
  );
}

function PinRow({ pin, now, onPress }: { pin: Pin; now: number; onPress: () => void }) {
  const { c } = useTheme();
  const act: RowAction = { key: 'unpin', label: 'Unpin', icon: 'pin', onPress: () => unpin(pin.id) };
  return (
    <SwipeRow actions={[act]} title={pin.text} onPress={onPress} bg={c.bg} label={`Pinned: ${pin.text}`}>
      <View style={[ROW, { flexDirection: 'row', gap: 12 }]}>
        <View style={{ paddingTop: 3 }}>
          <Icon name="pin" size={14} color={c.ink3} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[t.body, { fontSize: 15, lineHeight: 21, color: c.ink }]} numberOfLines={2}>
            {pin.text}
          </Text>
          <Text style={[t.tiny, { color: c.ink3, marginTop: 5 }]} numberOfLines={1}>
            {[pin.title, pin.t ? listTime(pin.t, now) : ''].filter(Boolean).join(' · ')}
          </Text>
        </View>
      </View>
    </SwipeRow>
  );
}

/** The snippet with what you searched for in ink. */
function Highlighted({ text, q }: { text: string; q: string }) {
  const { c } = useTheme();
  const needle = q.trim().toLowerCase();
  if (!needle) return <>{text}</>;
  const out: ReactNode[] = [];
  const lower = text.toLowerCase();
  let i = 0;
  let k = 0;
  while (i < text.length) {
    const j = lower.indexOf(needle, i);
    if (j < 0) {
      out.push(text.slice(i));
      break;
    }
    if (j > i) out.push(text.slice(i, j));
    out.push(
      <Text key={k++} style={{ color: c.ink, fontWeight: '600' }}>
        {text.slice(j, j + needle.length)}
      </Text>,
    );
    i = j + needle.length;
  }
  return <>{out}</>;
}

function HitRow({ hit, q, now, onPress }: { hit: SearchHit; q: string; now: number; onPress: () => void }) {
  const { c } = useTheme();
  const who = hit.role === 'user' ? 'You' : hit.role === 'assistant' ? 'Notch' : '';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${hit.title}. ${who ? `${who}: ` : ''}${hit.snippet}`}
      onPress={onPress}
      style={({ pressed }) => ({ ...ROW, backgroundColor: pressed ? c.surface2 : 'transparent' })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Text style={[t.small, { color: c.ink2, flex: 1, fontWeight: '500' }]} numberOfLines={1}>
          {hit.title || 'Conversation'}
        </Text>
        {hit.t ? <Text style={[t.tiny, { color: c.ink3, fontVariant: ['tabular-nums'] }]}>{listTime(hit.t, now)}</Text> : null}
      </View>
      <Text style={[t.body, { fontSize: 15, lineHeight: 21, color: c.ink2, marginTop: 5 }]} numberOfLines={2}>
        {who ? <Text style={{ color: c.ink3 }}>{`${who}: `}</Text> : null}
        <Highlighted text={hit.snippet} q={q} />
      </Text>
    </Pressable>
  );
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

function Calm({ text, action, onAction }: { text: string; action?: string; onAction?: () => void }) {
  const { c } = useTheme();
  return (
    <View style={{ paddingHorizontal: 32, paddingTop: 72, alignItems: 'center', gap: 20 }}>
      <Text style={[t.body, { color: c.ink2, textAlign: 'center' }]}>{text}</Text>
      {action && onAction ? <SecondaryButton label={action} icon="compose" onPress={onAction} style={{ paddingHorizontal: 22, height: 46 }} /> : null}
    </View>
  );
}

function Label({ children }: { children: string }) {
  const { c } = useTheme();
  return (
    <Text accessibilityRole="header" style={[t.label, { color: c.ink3, paddingHorizontal: 20, marginBottom: 0 }]}>
      {children}
    </Text>
  );
}

function Rows<T>({ items, keyOf, render }: { items: T[]; keyOf: (x: T) => string; render: (x: T) => ReactNode }) {
  return (
    <>
      {items.map((x) => (
        <View key={keyOf(x)}>{render(x)}</View>
      ))}
    </>
  );
}

function ChatList({
  active,
  onOpen,
  onNew,
}: {
  active: boolean;
  onOpen: (id: string, focusT?: number) => void;
  onNew: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useStore(connection.store);
  const [q, setQ] = useState('');
  const [allPins, setAllPins] = useState(false);
  const now = useNow(60_000, active);
  const connected = s.state === 'connected';
  const query = q.trim();
  const deep = query.length >= 2;

  // freshen up whenever the list comes into view
  useEffect(() => {
    if (active && connected) {
      connection.requestConversations();
      connection.requestPins();
    }
  }, [active, connected]);

  // inside messages too, once there are 2+ characters
  useEffect(() => {
    const tm = setTimeout(() => connection.search(deep && connected ? query : ''), deep ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(tm);
  }, [query, deep, connected]);

  const groups = useMemo(() => {
    const needle = norm(q);
    const list = (s.conversations ?? []).filter(
      (cv) => !needle || norm(`${cv.title ?? ''} ${cv.preview} ${cv.last}`).includes(needle),
    );
    const by = new Map<DayBucket, ConvSummary[]>();
    for (const cv of list) {
      const b = cv.open ? 'Today' : dayBucket(cv.end, now);
      by.set(b, [...(by.get(b) ?? []), cv]);
    }
    return BUCKETS.filter((b) => by.has(b)).map((b) => ({ bucket: b, items: by.get(b)! }));
  }, [s.conversations, q, now]);

  const pins = useMemo(() => {
    const needle = norm(q);
    return (s.pins ?? []).filter((p) => !needle || norm(`${p.text} ${p.title}`).includes(needle));
  }, [s.pins, q]);

  const hits = deep && s.search && norm(s.search.q) === norm(query) ? s.search.items : null;
  const searching = deep && connected && !hits && !s.unsupported.includes('conversations');

  let content;
  if (s.unsupported.includes('conversations')) {
    content = (
      <Calm
        text="Your chats will show up here once the Notch server is updated. You can still talk to Notch."
        action="Talk to Notch"
        onAction={onNew}
      />
    );
  } else if (s.conversations === null) {
    content = (
      <View style={{ paddingTop: 72, alignItems: 'center' }}>
        {connected ? <ActivityIndicator color={c.ink3} /> : <Text style={[t.body, { color: c.ink3 }]}>Not connected</Text>}
      </View>
    );
  } else if (!s.conversations.length && !pins.length) {
    content = (
      <Calm
        text="No chats yet. Whatever you say to Notch, on the robot, a computer or here, shows up here."
        action="Talk to Notch"
        onAction={onNew}
      />
    );
  } else {
    const shownPins = allPins || query ? pins : pins.slice(0, PINS_PREVIEW);
    const nothing = !groups.length && !pins.length && !(hits && hits.length) && !searching;
    content = nothing ? (
      <Calm text={`No chats match “${query}”.`} />
    ) : (
      <>
        {pins.length ? (
          <View style={{ marginTop: GROUP_GAP }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 20 }}>
              <View style={{ flex: 1 }}>
                <Label>Pinned</Label>
              </View>
              {!query && pins.length > PINS_PREVIEW ? (
                <Pressable accessibilityRole="button" onPress={() => setAllPins((v) => !v)} hitSlop={10} style={{ marginBottom: 4 }}>
                  <Text style={[t.small, { color: c.ink2, fontWeight: '500' }]}>{allPins ? 'Show less' : `All ${pins.length}`}</Text>
                </Pressable>
              ) : null}
            </View>
            <Rows
              items={shownPins}
              keyOf={(p) => p.id}
              render={(p) => <PinRow pin={p} now={now} onPress={() => onOpen(p.conversation, p.t || undefined)} />}
            />
          </View>
        ) : null}
        {groups.map((g) => (
          <View key={g.bucket} style={{ marginTop: GROUP_GAP }}>
            <Label>{g.bucket}</Label>
            <Rows
              items={g.items}
              keyOf={(cv) => cv.id}
              render={(cv) => <ConvRow conv={cv} now={now} onPress={() => onOpen(cv.id)} />}
            />
          </View>
        ))}
        {deep && (connected || hits) ? (
          <View style={{ marginTop: GROUP_GAP }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingRight: 20 }}>
              <View style={{ flex: 1 }}>
                <Label>In messages</Label>
              </View>
              {searching ? (
                <View style={{ marginBottom: 4 }}>
                  <Spinner color={c.ink3} />
                </View>
              ) : null}
            </View>
            {hits && hits.length ? (
              <Rows
                items={hits}
                keyOf={(h) => `${h.id}-${h.t}-${h.role}`}
                render={(h) => <HitRow hit={h} q={query} now={now} onPress={() => onOpen(h.id, h.t || undefined)} />}
              />
            ) : hits ? (
              <Text style={[t.small, { color: c.ink3, paddingHorizontal: 20, paddingTop: 4 }]}>
                {`Nothing said matches “${query}”.`}
              </Text>
            ) : null}
          </View>
        ) : null}
      </>
    );
  }

  return (
    <View style={{ flex: 1, paddingTop: insets.top }}>
      <View style={page}>
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 20, paddingRight: 10, paddingTop: 12, height: 64 }}>
          <Text
            accessibilityRole="header"
            style={{ flex: 1, fontFamily: serif, fontSize: 30, lineHeight: 36, letterSpacing: -0.5, color: c.ink }}
          >
            Chats
          </Text>
          <IconButton name="compose" label="New chat" onPress={onNew} size={22} color={c.ink} />
        </View>
      </View>
      <Banner />
      {s.unsupported.includes('conversations') || (s.conversations?.length === 0 && !s.pins?.length) ? null : (
        <View style={[page, { paddingHorizontal: 16, paddingTop: 6, paddingBottom: 4 }]}>
          <SearchBox value={q} onChange={setQ} />
        </View>
      )}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 24 }}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={page}>{content}</View>
      </ScrollView>
    </View>
  );
}

export function ChatsScreen({
  active,
  view,
  onOpen,
  onNew,
  onBack,
}: {
  active: boolean;
  view: ChatView;
  onOpen: (id: string, focusT?: number) => void;
  onNew: () => void;
  onBack: () => void;
}) {
  return (
    <View style={{ flex: 1, overflow: 'hidden' }}>
      <View style={[{ flex: 1 }, view.kind !== 'list' ? { display: 'none' } : null]}>
        <ChatList active={active && view.kind === 'list'} onOpen={onOpen} onNew={onNew} />
      </View>
      {view.kind === 'thread' ? (
        <ThreadScreen key={view.scope} id={view.id} scope={view.scope} focusT={view.focusT} onBack={onBack} />
      ) : null}
      {view.kind === 'new' ? (
        <ThreadScreen key={view.scope} id={null} scope={view.scope} focus={view.focus} onBack={onBack} />
      ) : null}
    </View>
  );
}
