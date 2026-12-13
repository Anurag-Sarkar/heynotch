// Accounts: sign in with the email you bought Notch with. Signing in also pairs this phone (the server returns a
// device token), so everything else in the app works exactly as after pairing. The session is kept for account pages:
// your robots, adding a robot with the code on its screen, adding a computer.
import {
  type Pairing,
  normalizeBase,
  phoneName,
  savePairing,
  webDefaultServer,
} from "./pairing";
import { Platform } from "react-native";

export const HOSTED_SERVER = "https://notch.heynotch.in";

/** The Notch website to sign in to: the one serving this page (web app), else the hosted one. */
export function defaultServer(): string {
  return (Platform.OS === "web" && webDefaultServer()) || HOSTED_SERVER;
}

export type AccountRobot = {
  serial: string;
  name: string;
  online: boolean;
  claimed: boolean;
  last_seen?: number | null;
  latency_ms?: number | null;
  latency_avg_ms?: number | null;
};

export type AccountDevice = {
  id: string;
  name: string;
  kind: string;
  online: boolean;
  last_seen?: number | null;
};

export type Me = {
  account: { id: string; email: string; owner: boolean };
  robots: AccountRobot[];
  waiting: { serial: string; online: boolean }[];
  devices: AccountDevice[];
  notch_ready: boolean;
};

export class AccountError extends Error {}

async function call<T>(
  base: string,
  path: string,
  opts: { method?: string; body?: unknown; session?: string } = {},
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12000);
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: opts.method || (opts.body ? "POST" : "GET"),
      headers: {
        Accept: "application/json",
        ...(opts.body ? { "Content-Type": "application/json" } : {}),
        ...(opts.session ? { Authorization: `Bearer ${opts.session}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
  } catch {
    throw new AccountError(
      "Couldn't reach Notch. Check your internet connection and the address.",
    );
  } finally {
    clearTimeout(timer);
  }
  let data: Record<string, unknown> = {};
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  if (!res.ok)
    throw new AccountError(
      typeof data.detail === "string"
        ? data.detail
        : `Notch said ${res.status}.`,
    );
  return data as T;
}

/** Sign in (or create the account), and pair this phone with it. */
export async function signIn(
  server: string,
  email: string,
  password: string,
  create: boolean,
): Promise<Pairing> {
  const base = normalizeBase(server);
  if (!base) throw new AccountError("Enter the Notch address.");
  const name = phoneName();
  const data = await call<{
    session: string;
    token: string;
    device_id: string;
    user: string;
    server: string;
    url: string;
    account: { email: string };
  }>(base, create ? "/api/account/signup" : "/api/account/login", {
    body: { email: email.trim(), password, name, kind: "phone" },
  });
  const url = normalizeBase(data.url || base);
  const pairing: Pairing = {
    token: data.token,
    url: base,
    urls: [base, url].filter((u, i, a) => u && a.indexOf(u) === i),
    device_id: data.device_id,
    user: data.user || "",
    server: data.server || "Notch",
    name,
    session: data.session,
    email: data.account?.email || email.trim().toLowerCase(),
  };
  await savePairing(pairing);
  return pairing;
}

export const getMe = (p: Pairing) =>
  call<Me>(p.url, "/api/account/me", { session: p.session });

export const claimRobot = (p: Pairing, code: string) =>
  call<{ ok: boolean; robot: AccountRobot }>(p.url, "/api/account/claim", {
    session: p.session,
    body: { code: code.replace(/\D/g, "") },
  });

export const releaseRobot = (p: Pairing, serial: string) =>
  call<{ ok: boolean }>(p.url, "/api/account/release", {
    session: p.session,
    body: { serial },
  });

export const computerCode = (p: Pairing) =>
  call<{ code: string; expires_in: number; url: string }>(
    p.url,
    "/api/account/computer-code",
    {
      session: p.session,
      method: "POST",
    },
  );

export const removeDevice = (p: Pairing, id: string) =>
  call<{ ok: boolean }>(
    p.url,
    `/api/account/devices/${encodeURIComponent(id)}`,
    { session: p.session, method: "DELETE" },
  );

export async function signOut(p: Pairing) {
  try {
    await call(p.url, "/api/account/logout", {
      session: p.session,
      method: "POST",
    });
  } catch {
    // signed out locally anyway
  }
}
