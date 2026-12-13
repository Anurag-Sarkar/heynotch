// Settings > Account (only when signed in with an account): your robots, adding one with the code on its screen,
// adding a computer (a code for Notch Desktop), and the account's devices.
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Text,
  TextInput,
  View,
} from "react-native";
import { Row, Section } from "./Group";
import { Dot, PrimaryButton, TextButton } from "./Controls";
import { Icon } from "./Icon";
import {
  type Me,
  claimRobot,
  computerCode,
  getMe,
  releaseRobot,
  removeDevice,
} from "../account";
import { type Pairing, loadPairing } from "../pairing";
import { confirm, notify } from "../native/confirm";
import * as haptics from "../native/haptics";
import { mono, radius, type as t, useTheme } from "../theme";

function ago(s?: number | null): string {
  if (!s) return "";
  const d = Date.now() / 1000 - s;
  if (d < 90) return "just now";
  if (d < 3600) return `${Math.round(d / 60)} min ago`;
  if (d < 86400) return `${Math.round(d / 3600)} h ago`;
  return `${Math.round(d / 86400)} days ago`;
}

export function AccountSection({ active }: { active: boolean }) {
  const { c, scheme } = useTheme();
  const [p, setP] = useState<Pairing | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pc, setPc] = useState<{
    code: string;
    until: number;
    url: string;
    computers: number;
  } | null>(null);

  useEffect(() => {
    loadPairing().then(setP);
  }, []);

  const refresh = useCallback(async () => {
    if (!p?.session) return;
    try {
      const m = await getMe(p);
      setMe(m);
      setError("");
      // the code was used: a new computer joined, so the code is gone
      setPc((cur) =>
        cur &&
        m.devices.filter((d) => d.kind === "desktop").length > cur.computers
          ? null
          : cur,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't load your account.");
    }
  }, [p]);

  useEffect(() => {
    if (!active || !p?.session) return;
    refresh();
    const t1 = setInterval(refresh, 8000);
    return () => clearInterval(t1);
  }, [active, p, refresh]);

  // the computer code counts down
  const [, tick] = useState(0);
  useEffect(() => {
    if (!pc) return;
    const t2 = setInterval(() => {
      if (Date.now() > pc.until) setPc(null);
      tick((n) => n + 1);
    }, 1000);
    return () => clearInterval(t2);
  }, [pc]);

  if (!p?.session) return null;

  const claim = async () => {
    if (!p || code.replace(/\D/g, "").length !== 6) return;
    setBusy(true);
    try {
      const r = await claimRobot(p, code);
      haptics.receive();
      setCode("");
      setAdding(false);
      notify(
        "Notch added",
        `${r.robot.serial} is in your account. It's getting ready now.`,
      );
      refresh();
    } catch (e) {
      haptics.warn();
      notify("Couldn't add it", e instanceof Error ? e.message : "Try again.");
    } finally {
      setBusy(false);
    }
  };

  const newComputerCode = async () => {
    if (!p) return;
    try {
      const r = await computerCode(p);
      setPc({
        code: r.code,
        until: Date.now() + r.expires_in * 1000,
        url: r.url,
        computers: (me?.devices || []).filter((d) => d.kind === "desktop")
          .length,
      });
    } catch (e) {
      notify(
        "Couldn't make a code",
        e instanceof Error ? e.message : "Try again.",
      );
    }
  };

  const release = async (serial: string) => {
    if (!p) return;
    const ok = await confirm(
      `Remove ${serial}?`,
      "It leaves your account. Anyone with it in hand can add it again with its code.",
      "Remove",
      true,
    );
    if (!ok) return;
    try {
      await releaseRobot(p, serial);
      refresh();
    } catch (e) {
      notify(
        "Couldn't remove it",
        e instanceof Error ? e.message : "Try again.",
      );
    }
  };

  const unpair = async (id: string, name: string) => {
    if (!p) return;
    const ok = await confirm(
      `Remove ${name}?`,
      "It stops working with Notch until it signs in again.",
      "Remove",
      true,
    );
    if (!ok) return;
    try {
      await removeDevice(p, id);
      refresh();
    } catch (e) {
      notify(
        "Couldn't remove it",
        e instanceof Error ? e.message : "Try again.",
      );
    }
  };

  const left = pc ? Math.max(0, Math.round((pc.until - Date.now()) / 1000)) : 0;

  return (
    <>
      <Section label="Account" footer={error || undefined}>
        <Row label="Signed in as" value={p.email || me?.account.email || ""} />
      </Section>

      <Section
        label="Your Notch"
        footer={
          me?.waiting.length
            ? `Bought with this email and waiting: ${me.waiting.map((w) => w.serial).join(", ")}. Turn it on and type the code on its screen.`
            : "Turn your Notch on: once it’s online its screen shows a 6-digit code. Type it here to add it."
        }
      >
        {me === null ? (
          <View key="l" style={{ padding: 16, alignItems: "flex-start" }}>
            <ActivityIndicator color={c.ink3} />
          </View>
        ) : null}
        {(me?.robots || []).map((r) => (
          <Row
            key={r.serial}
            label={r.name === "Notch" ? `Notch ${r.serial.slice(5)}` : r.name}
            sub={[
              r.online
                ? "Online"
                : r.last_seen
                  ? `Seen ${ago(r.last_seen)}`
                  : "Offline",
              r.online && r.latency_ms != null
                ? `${Math.round(r.latency_ms)} ms round trip`
                : "",
            ]
              .filter(Boolean)
              .join(" · ")}
            left={<Dot color={r.online ? c.ok : c.ink3} />}
            right={
              <TextButton
                label="Remove"
                color={c.danger}
                onPress={() => release(r.serial)}
              />
            }
          />
        ))}
        {adding ? (
          <View key="add" style={{ padding: 14, gap: 10 }}>
            <Text style={[t.small, { color: c.ink2 }]}>
              The 6-digit code on your Notch’s screen
            </Text>
            <TextInput
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, "").slice(0, 6))}
              placeholder="000000"
              placeholderTextColor={c.ink3}
              keyboardType="number-pad"
              keyboardAppearance={scheme}
              autoFocus
              onSubmitEditing={claim}
              style={[
                t.body,
                {
                  height: 50,
                  paddingHorizontal: 14,
                  borderRadius: radius.control + 2,
                  backgroundColor: c.bg,
                  borderWidth: 1,
                  borderColor: c.line,
                  color: c.ink,
                  fontFamily: mono,
                  fontSize: 22,
                  letterSpacing: 8,
                },
                Platform.OS === "web"
                  ? ({ outlineStyle: "none" } as object)
                  : null,
              ]}
            />
            <View
              style={{ flexDirection: "row", gap: 16, alignItems: "center" }}
            >
              <PrimaryButton
                label={busy ? "Adding…" : "Add"}
                onPress={claim}
                busy={busy}
                disabled={code.length !== 6}
                style={{ flex: 1 }}
              />
              <TextButton
                label="Cancel"
                color={c.ink2}
                onPress={() => {
                  setAdding(false);
                  setCode("");
                }}
              />
            </View>
          </View>
        ) : (
          <Row
            key="addrow"
            label="Add your Notch"
            left={<Icon name="plus" size={18} color={c.accent} />}
            onPress={() => setAdding(true)}
          />
        )}
      </Section>

      <Section
        label="Computers"
        footer="In Notch Desktop on the computer: Settings > Phone & pairing > Connect, then type this code. It works once, for 10 minutes."
      >
        {pc ? (
          <View key="code" style={{ padding: 16, gap: 6 }}>
            <Text
              selectable
              style={{
                fontFamily: mono,
                fontSize: 30,
                letterSpacing: 8,
                color: c.ink,
              }}
            >
              {pc.code}
            </Text>
            <Text style={[t.small, { color: c.ink3 }]}>
              Address {pc.url.replace(/^https?:\/\//, "")} ·{" "}
              {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left
            </Text>
          </View>
        ) : (
          <Row
            key="pcrow"
            label="Add a computer"
            left={<Icon name="laptop" size={18} color={c.accent} />}
            onPress={newComputerCode}
          />
        )}
        {(me?.devices || []).map((d) => (
          <Row
            key={d.id}
            label={d.name}
            sub={`${d.kind === "desktop" ? "Computer" : "Phone"} · ${d.online ? "Online" : d.last_seen ? `Seen ${ago(d.last_seen)}` : "Offline"}`}
            left={
              <View style={{ width: 22, alignItems: "center" }}>
                <Icon
                  name={d.kind === "phone" ? "phone" : "laptop"}
                  size={18}
                  color={c.ink2}
                />
              </View>
            }
            right={
              d.id === p.device_id ? (
                <Text style={[t.small, { color: c.ink3 }]}>
                  {Platform.OS === "web" ? "This browser" : "This phone"}
                </Text>
              ) : (
                <TextButton
                  label="Remove"
                  color={c.danger}
                  onPress={() => unpair(d.id, d.name)}
                />
              )
            }
          />
        ))}
      </Section>
    </>
  );
}
