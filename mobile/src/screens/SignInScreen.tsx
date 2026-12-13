// The first screen: sign in with the email you bought Notch with (or create the account). Signing in also pairs this
// phone. "Pair with a code instead" keeps the old way (a code from Notch Desktop) for a server without accounts.
import { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Mark } from "../components/Mark";
import { PrimaryButton, TextButton } from "../components/Controls";
import { defaultServer, signIn } from "../account";
import type { Pairing } from "../pairing";
import * as haptics from "../native/haptics";
import { radius, type as t, useTheme } from "../theme";

type Props = {
  onSignedIn: (p: Pairing) => void;
  onPairInstead: () => void;
  notice?: string;
};

function Field(props: {
  label: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  secure?: boolean;
  email?: boolean;
  url?: boolean;
  onSubmit?: () => void;
  autoFocus?: boolean;
}) {
  const { c, scheme } = useTheme();
  const [focus, setFocus] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={[t.label, { color: c.ink3, marginLeft: 4 }]}>
        {props.label}
      </Text>
      <TextInput
        value={props.value}
        onChangeText={props.onChangeText}
        placeholder={props.placeholder}
        placeholderTextColor={c.ink3}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        secureTextEntry={props.secure}
        autoComplete={props.secure ? "password" : props.email ? "email" : "off"}
        textContentType={
          props.secure ? "password" : props.email ? "username" : "URL"
        }
        keyboardType={
          props.email ? "email-address" : props.url ? "url" : "default"
        }
        keyboardAppearance={scheme}
        returnKeyType={props.onSubmit ? "go" : "next"}
        onSubmitEditing={props.onSubmit}
        autoFocus={props.autoFocus}
        maxLength={200}
        selectionColor={c.accent}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
        style={[
          t.body,
          {
            height: 50,
            paddingHorizontal: 14,
            borderRadius: radius.control + 2,
            backgroundColor: c.surface,
            borderWidth: 1,
            borderColor: focus ? c.accent : c.line,
            color: c.ink,
          },
          Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null,
        ]}
      />
    </View>
  );
}

export function SignInScreen({ onSignedIn, onPairInstead, notice }: Props) {
  const { c } = useTheme();
  const insets = useSafeAreaInsets();
  const [create, setCreate] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [server, setServer] = useState(defaultServer());
  const [showServer, setShowServer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);

  const submit = async () => {
    if (running.current) return;
    if (!email.includes("@")) return setError("Enter your email.");
    if (password.length < (create ? 8 : 1))
      return setError(
        create
          ? "Use a password of at least 8 characters."
          : "Enter your password.",
      );
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const p = await signIn(server, email, password, create);
      haptics.receive();
      onSignedIn(p);
    } catch (e) {
      haptics.warn();
      setError(e instanceof Error ? e.message : "Couldn't sign in.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: c.bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: insets.top + 24,
          paddingBottom: insets.bottom + 20,
        }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            minHeight: 250,
            alignItems: "center",
            paddingHorizontal: 32,
          }}
        >
          <Mark size={64} />
          <Text
            accessibilityRole="header"
            style={[
              t.greeting,
              { color: c.ink, marginTop: 28, textAlign: "center" },
            ]}
          >
            {create ? "Create your account" : "Sign in to Notch"}
          </Text>
          <Text
            style={[
              t.body,
              {
                color: c.ink2,
                marginTop: 10,
                textAlign: "center",
                maxWidth: 330,
              },
            ]}
          >
            {create
              ? "Use the email you bought Notch with, so your robot is ready to add."
              : "Use the email you bought Notch with."}
          </Text>
          {notice && !error ? (
            <Text
              style={[
                t.small,
                { color: c.warn, marginTop: 14, textAlign: "center" },
              ]}
            >
              {notice}
            </Text>
          ) : null}
        </View>

        <View
          style={{
            paddingHorizontal: 24,
            gap: 12,
            width: "100%",
            maxWidth: 480,
            alignSelf: "center",
          }}
        >
          {error ? (
            <Text
              style={[
                t.small,
                { color: c.danger, textAlign: "center", marginBottom: 4 },
              ]}
            >
              {error}
            </Text>
          ) : null}
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            placeholder="you@example.com"
            email
            autoFocus={Platform.OS === "web"}
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            placeholder={create ? "At least 8 characters" : "Password"}
            secure
            onSubmit={submit}
          />
          {showServer ? (
            <Field
              label="Notch address"
              value={server}
              onChangeText={setServer}
              placeholder="notch.example.com"
              url
            />
          ) : null}
          <PrimaryButton
            label={
              busy
                ? create
                  ? "Creating…"
                  : "Signing in…"
                : create
                  ? "Create account"
                  : "Sign in"
            }
            onPress={submit}
            busy={busy}
            style={{ marginTop: 8 }}
          />
          <View
            style={{
              flexDirection: "row",
              justifyContent: "center",
              flexWrap: "wrap",
              columnGap: 22,
              rowGap: 4,
              marginTop: 4,
            }}
          >
            <TextButton
              label={create ? "I have an account" : "Create an account"}
              color={c.ink2}
              onPress={() => {
                setCreate(!create);
                setError("");
              }}
            />
            <TextButton
              label={showServer ? "Hide address" : "Notch address"}
              color={c.ink3}
              onPress={() => setShowServer(!showServer)}
            />
            <TextButton
              label="Pair with a code instead"
              color={c.ink3}
              onPress={onPairInstead}
            />
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
