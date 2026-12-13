// Notch's voice: Fish Audio voices, most popular first. Search, All / Female / Male, ▶ plays a sample (one at a
// time, stops when the sheet closes), Use makes it Notch's voice. Your own cloned voices come first.
// Same as the desktop app's voice picker (desktop/src/renderer/app.js, openVoicePicker).
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useOnline } from '../connection';
import * as haptics from '../native/haptics';
import { playSample, stopSample } from '../native/samplePlayer';
import { showNotice } from '../store/notice';
import { radius, sans, type as t, useTheme } from '../theme';
import {
  type Gender,
  type Voice,
  chooseVoice,
  loadSample,
  loadVoices,
  useVoiceNow,
  voiceNow,
  voiceSub,
} from '../voices';
import { SmallButton } from './Controls';
import { Hairline } from './Card';
import { Segmented } from './Group';
import { Icon } from './Icon';
import { Sheet } from './Sheet';

const SEARCH_DEBOUNCE_MS = 400;
const GENDERS: { value: Gender; label: string }[] = [
  { value: '', label: 'All' },
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
];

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
        placeholder="Search voices, e.g. narrator, calm"
        placeholderTextColor={c.ink3}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        keyboardAppearance={scheme}
        selectionColor={c.accent}
        accessibilityLabel="Search voices"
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

function Heading({ label }: { label: string }) {
  const { c } = useTheme();
  return <Text style={[t.label, { color: c.ink3, marginTop: 14, marginBottom: 2 }]}>{label}</Text>;
}

function VoiceItem({
  v,
  current,
  playing,
  fetching,
  using,
  online,
  onPlay,
  onUse,
}: {
  v: Voice;
  current: boolean;
  playing: boolean;
  fetching: boolean;
  using: boolean;
  online: boolean;
  onPlay: () => void;
  onUse: () => void;
}) {
  const { c } = useTheme();
  const sub = voiceSub(v);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 58, paddingVertical: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={playing ? `Stop ${v.title}` : `Play a sample of ${v.title}`}
        accessibilityState={{ disabled: !v.hasSample || !online, busy: fetching }}
        disabled={!v.hasSample || (!online && !playing)}
        onPress={onPlay}
        hitSlop={4}
        style={({ pressed }) => ({
          width: 34,
          height: 34,
          borderRadius: 17,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: c.surface2,
          opacity: !v.hasSample ? 0.35 : pressed ? 0.7 : 1,
        })}
      >
        {fetching ? (
          <ActivityIndicator size="small" color={c.ink2} />
        ) : (
          <Icon name={playing ? 'stop' : 'play'} size={playing ? 14 : 15} color={c.ink} strokeWidth={1.8} />
        )}
      </Pressable>
      <View style={{ flex: 1 }}>
        <Text style={[t.body, { color: c.ink }]} numberOfLines={1}>
          {v.title}
        </Text>
        {sub ? (
          <Text style={[t.small, { color: c.ink3 }]} numberOfLines={1}>
            {sub}
          </Text>
        ) : null}
      </View>
      {current ? (
        <View
          accessibilityLabel="In use"
          style={{ height: 26, paddingHorizontal: 10, borderRadius: radius.pill, justifyContent: 'center', backgroundColor: c.surface2 }}
        >
          <Text style={[t.tiny, { color: c.ok, fontWeight: '600' }]}>In use</Text>
        </View>
      ) : (
        <SmallButton label="Use" kind="primary" busy={using} disabled={!online} onPress={onUse} />
      )}
    </View>
  );
}

export function VoiceSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { c } = useTheme();
  const online = useOnline();
  const now = useVoiceNow();
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [gender, setGender] = useState<Gender>('');
  const [items, setItems] = useState<Voice[]>([]);
  const [mine, setMine] = useState<Voice[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState('');
  const [fetching, setFetching] = useState('');
  const [using, setUsing] = useState('');
  const want = useRef(0); // the latest list request; older answers are dropped
  const playWant = useRef('');

  const load = async (p: number, q = query, g = gender) => {
    const ticket = ++want.current;
    setBusy(true);
    setError('');
    if (p === 1) {
      setItems([]);
      setMine([]);
      setMore(false);
    }
    const r = await loadVoices(q, g, p);
    if (ticket !== want.current) return; // typed on meanwhile: that search wins
    if (!r.error && (r.query !== q || r.gender !== g)) return;
    setBusy(false);
    if (r.error) {
      setError(r.error);
      return;
    }
    setPage(p);
    setMore(r.hasMore);
    setItems((old) => (p === 1 ? r.items : [...old, ...r.items.filter((x) => !old.some((y) => y.id === x.id))]));
    if (p === 1) setMine(r.mine);
  };

  // open: the list as it was left (search and filter kept), fresh from page 1
  useEffect(() => {
    if (visible) {
      load(1);
      return;
    }
    want.current++;
    playWant.current = '';
    stopSample();
    setPlaying('');
    setFetching('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => () => stopSample(), []);

  const onType = (v: string) => {
    setTyped(v);
  };
  useEffect(() => {
    if (!visible) return;
    const q = typed.trim();
    if (q === query) return;
    const tm = setTimeout(() => {
      setQuery(q);
      load(1, q, gender);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(tm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);

  const pickGender = (g: Gender) => {
    if (g === gender) return;
    setGender(g);
    load(1, query, g);
  };

  const stop = () => {
    playWant.current = '';
    stopSample();
    setPlaying('');
    setFetching('');
  };

  const play = async (v: Voice) => {
    if (playing === v.id || fetching === v.id) {
      stop();
      return;
    }
    stop();
    haptics.tap();
    playWant.current = v.id;
    setFetching(v.id);
    const r = await loadSample(v.id);
    if (playWant.current !== v.id) return; // another one was pressed meanwhile
    setFetching('');
    if ('error' in r) {
      playWant.current = '';
      showNotice(r.error, 'error');
      return;
    }
    setPlaying(v.id);
    const ok = await playSample(r.data, r.mime, () => {
      if (playWant.current === v.id) {
        playWant.current = '';
        setPlaying('');
      }
    });
    if (!ok && playWant.current === v.id) {
      playWant.current = '';
      setPlaying('');
      showNotice("Couldn't play that sample.", 'error');
    }
  };

  const use = async (v: Voice) => {
    if (using) return;
    haptics.tap();
    setUsing(v.id);
    const r = await chooseVoice(v.id);
    setUsing('');
    if ('error' in r) {
      haptics.warn();
      showNotice(r.error, 'error');
      return;
    }
    voiceNow.set(r);
    haptics.receive();
    showNotice(`Notch's voice is now ${r.title}`);
  };

  const item = (v: Voice) => (
    <VoiceItem
      key={`${v.mine ? 'm' : 'l'}-${v.id}`}
      v={v}
      current={!!now && now.id === v.id}
      playing={playing === v.id}
      fetching={fetching === v.id}
      using={using === v.id}
      online={online}
      onPlay={() => play(v)}
      onUse={() => use(v)}
    />
  );
  const list = (vs: Voice[]) =>
    vs.map((v, i) => (
      <View key={`${v.mine ? 'm' : 'l'}-${v.id}`}>
        {i > 0 ? <Hairline inset={46} /> : null}
        {item(v)}
      </View>
    ));

  const empty = !items.length && !mine.length;

  return (
    <Sheet visible={visible} onClose={onClose} title="Notch's voice">
      <Text style={[t.small, { color: c.ink2, marginBottom: 10 }]}>
        Voices from Fish Audio, most popular first. Play a sample, then Use the one you like.
      </Text>
      <SearchBox value={typed} onChange={onType} />
      <View style={{ marginHorizontal: -8 }}>
        <Segmented options={GENDERS} value={gender} onChange={pickGender} />
      </View>
      {mine.length ? (
        <>
          <Heading label="Your voices" />
          {list(mine)}
          <Heading label="Fish Audio library" />
        </>
      ) : null}
      {list(items)}
      {error ? (
        <Text style={[t.small, { color: c.danger, paddingVertical: 16 }]}>{error}</Text>
      ) : busy ? (
        <View style={{ paddingVertical: 18, alignItems: 'center' }}>
          <ActivityIndicator size="small" color={c.ink3} />
          {empty ? <Text style={[t.small, { color: c.ink3, marginTop: 8 }]}>Loading voices…</Text> : null}
        </View>
      ) : empty ? (
        <Text style={[t.small, { color: c.ink3, paddingVertical: 16 }]}>
          {online ? 'No voices found.' : "Notch isn't connected right now."}
        </Text>
      ) : more ? (
        <View style={{ alignItems: 'center', paddingTop: 10 }}>
          <SmallButton label="Show more" onPress={() => load(page + 1)} disabled={!online} />
        </View>
      ) : null}
    </Sheet>
  );
}
