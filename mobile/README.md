# Notch for iPhone

Talk to Notch from your phone: type or hold the mic, see what needs you and what Notch is keeping track of, read
every conversation (spoken to the robot or typed anywhere), and check the robot, your computers and paired devices.
It opens on Home, with tabs for Home, Chats and Settings. Built with Expo (React Native + TypeScript).
The same code also builds the web app that the Notch server serves at `/app`.

## Put it on your iPhone

You need: a Mac or PC with Node 20+, a free Expo account (expo.dev), and your paid Apple Developer Program account.
No Xcode needed; Expo builds the app in the cloud (EAS).

```bash
npm install -g eas-cli
cd mobile
npm install
eas login                 # your Expo account
```

### Option A: install from a link (quickest)

1. Register your iPhone once: `eas device:create`, open the link it shows on the iPhone and install the profile.
2. Build: `eas build -p ios --profile preview`
   - First time it asks to create an EAS project: yes.
   - When asked, sign in with your **Apple Developer** Apple ID and let EAS create the certificate and
     provisioning profile for you.
3. When the build finishes (about 15 minutes), open the build page link on the iPhone and tap **Install**.
   iOS asks you to turn on **Developer Mode** (Settings > Privacy & Security > Developer Mode) the first time.

A phone you add later needs `eas device:create` and a new preview build.

### Option B: TestFlight

```bash
eas build -p ios --profile production
eas submit -p ios --latest
```

`eas submit` signs in to App Store Connect and creates the app (bundle id `ai.kokoon.notch`) if it doesn't exist.
When Apple has processed the build (10 to 30 minutes), open App Store Connect > your app > TestFlight, add yourself
as an internal tester, and install it with the TestFlight app. Preview builds can't go to TestFlight; use
`production` for that. Build numbers count up by themselves.

## Pair it

1. Get a code: say **"Hey Notch, pair a new device"** (the robot reads out 6 digits), or open **Notch Desktop ›
   Settings › Phone & pairing › Add a device** (a QR code and the digits).
2. On the iPhone, open Notch and tap **Scan code** (or just point the iPhone Camera app at the QR; it opens Notch),
   or **Enter code** and type the 6 digits. The server address is filled in (https://notch.heynotch.in); tap Change
   only for a server of your own.
3. Allow "Local network" when iOS asks. That's how the phone reaches Notch on your Wi-Fi.

Until the Notch server is on your website, the phone must be on **the same Wi-Fi as the laptop running the
server**. Once the server has a public address (`PUBLIC_URL`), the QR includes it and the app works anywhere.
Codes are single-use and last 10 minutes. Settings > Unpair this phone forgets it (here and on the server).

## Web app

```bash
npx expo export --platform web     # writes mobile/dist, built for the /app path
```

The Notch server serves `mobile/dist` at `http(s)://<server>/app`. Opened there, the pairing screen already knows
the server address, so you only type the code. Web pairs by code (no camera), keeps its token in the browser's
storage, and connects as device `web` so it doesn't push the phone off.

## Working on it

```bash
npm run typecheck                  # tsc --noEmit
npm run export:web                 # web build in dist/
npm run mock                       # pretend Notch server on http://localhost:8799 (also serves dist/ at /app)
```

Never test against the real server on port 8765: it drives the real robot, WhatsApp and computer. The mock
(`scripts/mock-server.js`) speaks the same protocol: pairing code **TEST42**, a few history messages, answers after
1.5 s with two tool steps first, a fixed transcript for voice, devices and unpairing, pings every 20 s, and sample
conversations (one still going), alerts of every kind and tracking (a timer a few minutes out, reminders, watches,
notes, a running job). It pushes a new `alert` every 45 s and a `tracking_changed` every 20 s (`ALERT_MS`,
`TRACK_MS`; 0 turns them off).

- Open `http://localhost:8799/app/` and type `TEST42` (or use "Use local test server").
- `PORT=8797 npm run mock` if 8799 is busy; `HISTORY=0` starts with no conversations, alerts or tracking (empty
  states); messages containing "fail" get an error, "slow" takes longer, "Start work" runs four steps.
- The mock also listens on your Wi-Fi address, so a phone build can pair with it (it prints a `notch://pair` link).
- Controls (PROTOCOL.md section 3) are all in the mock: an approval that counts down and expires, WhatsApp alerts to
  reply to (a reply containing "fail" fails), a failed task to retry, reminders to snooze, quiet hours, alert types,
  schedules and triggers, the robot (Wi-Fi, mute, restart), message search, pins, deleting and handing off chats, and
  the morning brief. `COMPUTERS=1` (one computer, no picker), `BRIEF=0` / `BRIEF=morning`, `QUIET=1`.

Live development on the phone: `eas build -p ios --profile development` once, then `npx expo start` and open the
project from the development build.

`npm run icons` redraws the app icon, splash marks and favicon (`scripts/make-icons.js`, uses `sharp`).

## Layout

```
App.tsx                 pairing screen until paired, then the tabs; deep links; theme
src/theme.ts            colours, type and shapes from DESIGN.md
src/pairing.ts          notch://pair links, POST /api/pair, saved pairing
src/connection.ts       the WebSocket: hello, reconnect with backoff, ping/pong, 70 s watchdog; keeps the chat list,
                        opened conversations, alerts and tracking in its store and refetches on the server's pushes
src/steps.ts            tool activity lines -> readable step rows
src/time.ts             "5 min", "Yesterday", "Tomorrow 10:00", live countdowns, day groups
src/timeparse.ts        typed times ("18:30", "tomorrow 9", "in 20 min") and presets
src/controls.ts         PROTOCOL.md 3: cancel/edit tracking, alert actions, quiet, alert types, automations, robot,
                        pins, delete/hand off chats, brief; optimistic updates and short notices on errors
src/chatActions.ts      continue a conversation in Claude Code (pick a computer), delete one (asks first)
src/store/              settings, talk (what you send and Notch's live answers), seen (when Home's alerts were last read),
                        cache (Home and Chats for offline), local (dismissed alerts, brief), notice, sheet
src/native/             phone-only pieces with web fallbacks: storage, recorder, haptics, speech, dialogs
src/components/         Mark, TabBar, Banner, Bubble, StepRow, Composer, Sources, Group rows, Scanner, icons
src/screens/            Pair; Main (the tab bar) with Home, Chats (list + Thread: a conversation or a new chat), Settings
scripts/mock-server.js  pretend server for testing
```

- **Home**: greeting with quiet hours (the moon), robot and computers (tap the robot for Wi-Fi, firmware, uptime,
  mute and restart; "Mic off" when muted), "Message Notch", quick actions, the **morning brief** card, **Needs you**
  (alerts with Allow / Not now and a countdown, Reply, Retry, Snooze; swipe or ⋯ to dismiss; a message Notch wants
  to send in your name is shown whole), **Keeping track of** (reminders and timers, watched chats, running jobs,
  sources and folder rules, automations) and **Remembering** (what you asked Notch to remember). Swipe a row on the
  phone, long-press for all actions, ⋯ on the web. Anything that removes something asks first.
- **Offline**: Home and the chat list show what Notch last told this device (cached in the app's documents folder,
  localStorage on the web, per pairing) at once on launch and whenever Notch can't be reached, with "Offline ·
  updated 3:05 AM". Actions stay visible but greyed out; nothing is queued.
- **Chats**: pinned replies on top, then conversations grouped Today / Yesterday / This week / Earlier, with source
  icons (mic = said to the robot, laptop = typed on a computer, phone = typed on the phone or web) and search (2+
  characters also search inside messages; a result opens the conversation at that message). Swipe / ⋯ a chat to
  continue it in Claude Code or delete it; long-press one of Notch's replies to pin it. A conversation that's still
  going has a composer to carry on; "New chat" sends into the server's current conversation.
- **Settings**: connection, the robot (status, volume), alert types, automations (schedules and triggers: switch,
  run now, edit, delete, new), paired devices, appearance, voice, about, unpair.
- An older server that doesn't answer `conversations` / `alerts` / `tracking` within 8 s gets a calm note instead
  of a spinner.

## Good to know

- iOS 16 and later report the phone's name to apps as just "iPhone" (Apple needs a special entitlement for the
  real name), so the phone shows up as "iPhone" in Notch's device list.
- Voice is recorded as 16 kHz mono 16-bit WAV, up to 30 s, and sent as `ask_audio`.
