// Settings: connection, the robot (volume, status, mic), alert types, automations, paired devices, appearance, voice,
// haptics, about, and Unpair at the bottom.
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Dot, TextButton, Toggle as AppToggle } from "../components/Controls";
import { RobotSheet } from "../components/RobotSheet";
import { Row, Section, Segmented } from "../components/Group";
import { Icon } from "../components/Icon";
import { VolumeRow } from "../components/VolumeRow";
import { VoiceSheet } from "../components/VoiceSheet";
import { loadVoiceNow, useVoiceNow } from "../voices";
import {
  type BrowserPermission,
  type PopupMode,
  askBrowserPermission,
  browserPermission,
  loadNotifyRules,
  setNotifyRule,
  useNotifyRules,
} from "../notify";
import { AccountSection } from "../components/AccountSection";
import { loadPairing } from "../pairing";
import {
  APP_VERSION,
  type AlertPrefs,
  type PairedDevice,
  connection,
  toMs,
} from "../connection";
import { setAlertPrefs } from "../controls";
import { AutomationsScreen } from "./AutomationsScreen";
import { confirm } from "../native/confirm";
import * as haptics from "../native/haptics";
import { stopSpeaking } from "../native/speech";
import {
  type Appearance,
  updateSettings,
  useSettings,
} from "../store/settings";
import { useStore } from "../store/store";
import { mono, page, serif, type as t, useTheme } from "../theme";

function Toggle({
  value,
  onChange,
  disabled,
  label,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <AppToggle
      value={value}
      onChange={onChange}
      disabled={disabled}
      label={label}
    />
  );
}

const ALERT_TYPES: {
  key: Exclude<keyof AlertPrefs, "printer">;
  label: string;
  sub: string;
}[] = [
  {
    key: "approval",
    label: "Approvals",
    sub: "A computer is waiting for your OK",
  },
  { key: "job", label: "Jobs", sub: "Second-brain jobs finishing or failing" },
  {
    key: "reminder",
    label: "Reminders",
    sub: "Timers and reminders going off",
  },
  {
    key: "whatsapp",
    label: "WhatsApp",
    sub: "Direct messages and chats Notch watches",
  },
  {
    key: "failed",
    label: "Didn't work",
    sub: "Something on a computer failed",
  },
];

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago" */
function seenAgo(v: number | string | null | undefined): string {
  const ms = toMs(v);
  if (!ms) return "";
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return d === 1 ? "yesterday" : `${d} days ago`;
}

function DeviceRow({
  d,
  self,
  onUnpair,
}: {
  d: PairedDevice;
  self: boolean;
  onUnpair: () => void;
}) {
  const { c } = useTheme();
  const isPhone = d.kind === "phone";
  const seen = seenAgo(d.last_seen);
  const sub = [
    isPhone ? "Phone" : d.kind === "desktop" ? "Computer" : d.kind,
    self || d.online ? "Online" : seen ? `Seen ${seen}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Row
      label={d.name}
      sub={sub}
      left={
        <View style={{ width: 22, alignItems: "center" }}>
          <Icon name={isPhone ? "phone" : "laptop"} size={20} color={c.ink2} />
        </View>
      }
      right={
        self ? (
          <Text style={[t.small, { color: c.ink3 }]}>
            {Platform.OS === "web" ? "This browser" : "This phone"}
          </Text>
        ) : (
          <TextButton label="Unpair" color={c.danger} onPress={onUnpair} />
        )
      }
    />
  );
}

export function SettingsScreen({
  active,
  onUnpair,
}: {
  active: boolean;
  onUnpair: () => void;
}) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useStore(connection.store);
  const prefs = useSettings();
  const connected = s.state === "connected";
  const [sub, setSub] = useState<"automations" | null>(null);
  const [robotOpen, setRobotOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const voice = useVoiceNow();
  useEffect(() => {
    if (active && connected) loadVoiceNow(); // once: the voice Notch speaks with (Settings > Robot > Voice)
  }, [active, connected]);
  // How Notch tells you: asked each time Settings shows (the server also pushes changes)
  const rules = useNotifyRules();
  useEffect(() => {
    if (active && connected) loadNotifyRules();
  }, [active, connected]);
  const [perm, setPerm] = useState<BrowserPermission>(browserPermission);
  useEffect(() => {
    if (active) setPerm(browserPermission());
  }, [active]);
  // signed in with an account: Settings > Account lists the devices and adds computers, so the old list hides
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    loadPairing().then((p) => setSignedIn(!!p?.session));
  }, []);
  const ap = s.alertPrefs;
  const setPref = (patch: Partial<AlertPrefs>) => {
    if (ap) setAlertPrefs({ ...ap, ...patch });
  };
  const robotOnline = connected && !!(s.robot?.online ?? s.deviceOnline);
  const robotStatus = !connected
    ? "—"
    : robotOnline
      ? s.robot?.muted
        ? "Online · Mic off"
        : "Online"
      : "Offline";

  useEffect(() => {
    if (active && connected) connection.requestDevices();
  }, [active, connected]);

  const state =
    s.state === "connected"
      ? "Connected"
      : s.state === "connecting"
        ? "Connecting…"
        : s.state === "offline"
          ? "Offline"
          : "—";
  const dot =
    s.state === "connected" ? c.ok : s.state === "offline" ? c.danger : c.warn;

  const unpairSelf = async () => {
    const ok = signedIn
      ? await confirm(
          "Sign out?",
          `This ${Platform.OS === "web" ? "browser" : "phone"} leaves your Notch account. Sign in again to use it.`,
          "Sign out",
        )
      : await confirm(
          Platform.OS === "web" ? "Unpair this browser?" : "Unpair this phone?",
          `Notch will forget this ${Platform.OS === "web" ? "browser" : "phone"}. To use it again, pair it with a new code from Notch Desktop.`,
          "Unpair",
        );
    if (ok) onUnpair();
  };

  // Add a device: a code from Notch for a new phone or computer, shown until it's used or runs out
  const [, tick] = useState(0);
  const pc = s.pairCode && s.pairCode.until > Date.now() ? s.pairCode : null;
  useEffect(() => {
    if (!pc) return;
    const id = setInterval(() => tick((n) => n + 1), 15000);
    return () => clearInterval(id);
  }, [pc]);
  useEffect(() => {
    if (pc && s.devices) connection.requestDevices(); // a new device shows up in the list once it pairs
  }, [pc?.code]); // eslint-disable-line react-hooks/exhaustive-deps

  const unpairOther = async (d: PairedDevice) => {
    const ok = await confirm(
      `Unpair ${d.name}?`,
      "It will need a new pairing code to connect to Notch again.",
      "Unpair",
    );
    if (!ok) return;
    haptics.tap();
    connection.revoke(d.id);
  };

  return (
    <View style={{ flex: 1, overflow: "hidden" }}>
      <ScrollView
        style={[{ flex: 1 }, sub ? { display: "none" } : null]}
        contentContainerStyle={{ paddingTop: insets.top, paddingBottom: 40 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={page}>
          <View
            style={{
              paddingHorizontal: 20,
              paddingTop: 12,
              height: 64,
              justifyContent: "center",
            }}
          >
            <Text
              accessibilityRole="header"
              style={{
                fontFamily: serif,
                fontSize: 30,
                lineHeight: 36,
                letterSpacing: -0.5,
                color: c.ink,
              }}
            >
              Settings
            </Text>
          </View>

          <AccountSection active={active} />

          <Section label="Connection">
            <Row label="Server" value={s.url.replace(/^https?:\/\//, "")} />
            <Row
              label="Status"
              right={
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                >
                  <Dot color={dot} />
                  <Text style={[t.body, { color: c.ink2 }]}>{state}</Text>
                </View>
              }
            />
            <Row
              label={Platform.OS === "web" ? "This browser" : "This phone"}
              value={s.phoneName}
            />
          </Section>

          <Section label="Robot">
            <Row
              label="Status"
              onPress={() => setRobotOpen(true)}
              chevron
              right={
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 6 }}
                >
                  <Dot color={robotOnline ? c.ok : c.ink3} />
                  <Text style={[t.body, { color: c.ink2 }]}>{robotStatus}</Text>
                </View>
              }
            />
            <Row
              label="Voice"
              value={
                voice?.title
                  ? `${voice.title} · Fish Audio`
                  : connected
                    ? "Fish Audio voices"
                    : "—"
              }
              onPress={connected ? () => setVoiceOpen(true) : undefined}
              chevron={connected}
            />
            <VolumeRow v={s.volume} connected={connected} />
          </Section>

          {ap ? (
            <Section
              label="Alert types"
              footer={
                connected
                  ? "What Notch tells you about, out loud and here. Quiet hours are on Home, beside the greeting."
                  : "Changes need a connection to Notch."
              }
            >
              {ALERT_TYPES.map((a) => (
                <Row
                  key={a.key}
                  label={a.label}
                  sub={a.sub}
                  right={
                    <Toggle
                      value={ap[a.key] === "on"}
                      disabled={!connected}
                      label={`${a.label}: ${ap[a.key]}`}
                      onChange={(v) => setPref({ [a.key]: v ? "on" : "off" })}
                    />
                  }
                />
              ))}
              <View key="printer">
                <Row
                  label="Print farm"
                  sub={
                    ap.printer === "all"
                      ? "Every finished print and problem"
                      : ap.printer === "errors"
                        ? "Only problems"
                        : "Nothing"
                  }
                />
                <View
                  style={{
                    marginTop: -6,
                    marginHorizontal: 8,
                    opacity: connected ? 1 : 0.4,
                  }}
                  pointerEvents={connected ? "auto" : "none"}
                >
                  <Segmented<AlertPrefs["printer"]>
                    options={[
                      { value: "all", label: "All" },
                      { value: "errors", label: "Errors" },
                      { value: "off", label: "Off" },
                    ]}
                    value={ap.printer}
                    onChange={(v) => setPref({ printer: v })}
                  />
                </View>
              </View>
            </Section>
          ) : null}

          {rules.sources && !rules.unsupported ? (
            <Section
              label="How Notch tells you"
              footer={
                "Say it: the robot says it out loud. Pop-up: all your devices, or only where you are (the computer you're using, or the phone with Notch open). Everything also lands in Alerts." +
                (connected ? "" : " Changes need a connection to Notch.")
              }
            >
              {rules.sources.map((src) => (
                <View key={src.key}>
                  <Row
                    label={src.label}
                    sub={src.sub || undefined}
                  />
                  <View
                    style={{
                      marginTop: -6,
                      opacity: connected ? 1 : 0.4,
                    }}
                    pointerEvents={connected ? "auto" : "none"}
                  >
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        paddingHorizontal: 16,
                        paddingVertical: 4,
                      }}
                    >
                      <Text style={[t.small, { color: c.ink2 }]}>Say it</Text>
                      <Toggle
                        value={src.speak}
                        disabled={!connected}
                        label={`${src.label}: say it`}
                        onChange={(v) => setNotifyRule(src.key, { speak: v })}
                      />
                    </View>
                    <View style={{ marginHorizontal: 8 }}>
                      <Segmented<PopupMode>
                        options={[
                          { value: "all", label: "All devices" },
                          { value: "active", label: "Where I am" },
                          { value: "off", label: "Off" },
                        ]}
                        value={src.popup}
                        onChange={(v) => setNotifyRule(src.key, { popup: v })}
                      />
                    </View>
                  </View>
                </View>
              ))}
              {perm !== "unsupported" ? (
                <Row
                  key="browser-popups"
                  label="Pop-ups in this browser"
                  sub={
                    perm === "denied"
                      ? "Allow them in the browser's site settings"
                      : perm === "default"
                        ? "When this tab is in the background"
                        : undefined
                  }
                  value={
                    perm === "granted"
                      ? "On"
                      : perm === "denied"
                        ? "Blocked"
                        : undefined
                  }
                  right={
                    perm === "default" ? (
                      <TextButton
                        label="Allow"
                        bold
                        onPress={async () => setPerm(await askBrowserPermission())}
                      />
                    ) : undefined
                  }
                />
              ) : null}
            </Section>
          ) : null}

          {s.unsupported.includes("automations") ? null : (
            <Section
              label="Automations"
              footer="Schedules and triggers that run on Notch. You can also just say it: “every weekday at 9:30, start work”."
            >
              <Row
                label="Schedules and triggers"
                value={s.automations ? String(s.automations.length) : undefined}
                chevron
                onPress={() => setSub("automations")}
              />
            </Section>
          )}

          {signedIn ? null : (
            <Section label="Paired devices">
              {s.devices === null ? (
                <View style={{ padding: 16, alignItems: "flex-start" }}>
                  {connected ? (
                    <ActivityIndicator color={c.ink3} />
                  ) : (
                    <Text style={[t.body, { color: c.ink3 }]}>
                      Not connected
                    </Text>
                  )}
                </View>
              ) : s.devices.length ? (
                s.devices.map((d) => (
                  <DeviceRow
                    key={d.id}
                    d={d}
                    self={!!s.deviceId && d.id === s.deviceId}
                    onUnpair={() => unpairOther(d)}
                  />
                ))
              ) : (
                <Row label="No paired devices" />
              )}
              {connected ? (
                pc ? (
                  <View
                    style={{
                      paddingHorizontal: 16,
                      paddingVertical: 14,
                      gap: 6,
                    }}
                  >
                    <Text style={[t.label, { color: c.ink3 }]}>
                      Code for the new device
                    </Text>
                    <Text
                      selectable
                      style={{
                        fontFamily: mono,
                        fontSize: 30,
                        letterSpacing: 6,
                        color: c.ink,
                      }}
                    >
                      {/^\d{6}$/.test(pc.code)
                        ? `${pc.code.slice(0, 3)} ${pc.code.slice(3)}`
                        : pc.code}
                    </Text>
                    <Text style={[t.small, { color: c.ink2 }]}>
                      Type it in Notch Desktop on the new computer, or in the
                      Notch app on the new phone. Works once, for{" "}
                      {Math.max(1, Math.round((pc.until - Date.now()) / 60000))}{" "}
                      more min.
                    </Text>
                  </View>
                ) : (
                  <Row
                    label="Add a device"
                    sub="A code for a new phone or computer"
                    onPress={() => {
                      haptics.tap();
                      connection.requestPairCode();
                    }}
                    chevron
                  />
                )
              ) : null}
            </Section>
          )}

          <Section label="Appearance">
            <Segmented<Appearance>
              options={[
                { value: "system", label: "System" },
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
              value={prefs.appearance}
              onChange={(v) => updateSettings({ appearance: v })}
            />
          </Section>

          <Section
            label="Voice"
            footer={`Read Notch's answers aloud ${Platform.OS === "web" ? "in this browser" : "on this phone"}.`}
          >
            <Row
              label="Speak replies"
              right={
                <Toggle
                  value={prefs.speakReplies}
                  onChange={(v) => {
                    if (!v) stopSpeaking();
                    updateSettings({ speakReplies: v });
                  }}
                />
              }
            />
          </Section>

          {Platform.OS !== "web" ? (
            <Section label="Feedback">
              <Row
                label="Haptics"
                right={
                  <Toggle
                    value={prefs.haptics}
                    onChange={(v) => updateSettings({ haptics: v })}
                  />
                }
              />
            </Section>
          ) : null}

          <Section label="About">
            <Row label="Version" value={APP_VERSION} />
            <Row
              label="Paired with"
              value={s.user ? `${s.serverName} · ${s.user}` : s.serverName}
            />
          </Section>

          <Section>
            <Row
              label={
                signedIn
                  ? "Sign out"
                  : Platform.OS === "web"
                    ? "Unpair this browser"
                    : "Unpair this phone"
              }
              danger
              center
              onPress={unpairSelf}
            />
          </Section>
        </View>
      </ScrollView>
      {sub === "automations" ? (
        <AutomationsScreen active={active} onBack={() => setSub(null)} />
      ) : null}
      <RobotSheet visible={robotOpen} onClose={() => setRobotOpen(false)} />
      <VoiceSheet visible={voiceOpen} onClose={() => setVoiceOpen(false)} />
    </View>
  );
}
