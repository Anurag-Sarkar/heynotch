# Notch client protocol

How the phone app and Notch Desktop talk to the Notch server (`server/`, port 8765 locally, later a website).
Server side: `server/desktop_bridge.py`. Clients always dial OUT to the server, so the same code works on Wi-Fi
(`http://192.168.x.x:8765`) and on the internet (`https://notch.example.com`).

## 1. Pairing (getting a token)

A device is paired once and then keeps a long-lived token (store it in the Keychain / safeStorage).

1. Something already trusted asks the server for a **pairing code**:
   - the robot: "Hey Notch, pair a new device" (the brain's `make_pairing_code` tool; it reads the 6 digits out).
     This is how the very first device pairs: owning the robot is the proof;
   - any paired device: Notch Desktop › Settings › Phone & pairing › Add a device (code + QR), the phone app ›
     Settings › Add a device (code), both with the `pair_code` message;
   - the server's website (`/devices`, admin PIN).
2. The QR code is a link: `notch://pair?c=482193&u=<url1>|<url2>` (URLs percent-encoded, `|`-separated). `u` lists the
   addresses the server can be reached at (Wi-Fi addresses, `PUBLIC_URL`). People can also type just the code: the
   apps redeem it at Notch's own address (`DEFAULT_SERVER`, https://notch.heynotch.in) unless you tap Change and
   give another one.
3. The new device redeems it:
   ```
   POST <url>/api/pair   {"code": "482193", "name": "Anurag's iPhone", "kind": "phone" | "desktop"}
   200 {"token": "<secret>", "device_id": "d_ab12…", "server": "Notch", "user": "Anurag", "url": "<url that worked>"}
   400/404 {"detail": "That code is wrong or has expired."}     (codes: 6 digits, valid 10 minutes, single use)
   429 too many wrong codes: 10 per address in 5 min, or 20 from anyone in 10 min (then every open code is cancelled)
   ```
   Try each URL from the QR in order (2 s timeout each) and keep the first that answers.
4. Connect with the token (below). A revoked token gets `error` + close code 4401: go back to the pairing screen.

**Signing in (the usual way now).** Notch Desktop and the phone app sign in with the account's email and password:
`POST /api/account/login` (or `/signup`) `{"email", "password", "name", "kind": "desktop" | "phone"}` →
`{"session", "token", "device_id", "account": {"email", "owner"}}`; the token is used exactly like a paired token.
Signing out: `POST /api/account/logout` (Bearer session) and ws `{"type":"revoke","id":<device_id>}` for itself.

Without any token, only a client on the server's own computer (not through a proxy) is let in, and only until there's
an account (or `server/fresh_start.py` ran): after that every computer signs in, the server's own included.
`DESKTOP_TOKEN` from the server's `.env` still works as a shared token.

**Starting the accounts over** (`server/fresh_start.py`, run on the server's computer, then restart the server): every
phone and computer is signed out, robots leave their accounts, and the accounts go (`--keep-accounts` keeps them and
only ends sign-ins). Backups in `data/backup-fresh-<date>/`. Notch's memory, chats and settings are kept: the next
account made is the owner of the same Notch.

## 2. The live connection

`ws(s)://<server>/client` (`/desktop` is the same endpoint). JSON text frames. First frame within 15 s:

```json
{"type": "hello", "token": "…", "device": "iphone", "label": "Anurag's iPhone", "kind": "phone",
 "platform": "ios", "version": "1.0.0", "tools": []}
```
- `device`: short prefix (a-z0-9_). A computer's tools reach Notch's brain as `<device>__<tool>`.
- `kind`: `"phone"` or `"desktop"`. Phones send `"tools": []` for now.

Server → client:
| type | fields | when |
|---|---|---|
| `welcome` | `name, user, device_online, computers: [{name, label, platform}], volume: {level, levels, db}` | after a good hello |
| `error` | `error` | bad token etc., then close (4401) |
| `ping` | `device_online, computers` | every 20 s; reply `{"type":"pong"}`. No message for 70 s = reconnect |
| `answer` | `id, emotion, text, tools: [names]` or `id, error` | reply to `ask` / `ask_audio` |
| `transcript` | `id, text` or `id, error` | `ask_audio` / `voice_end`: what was heard, before the answer |
| `activity` | `kind, time, text` | live feed: `heard`, `notch` (what Notch said, incl. briefs), `tool`, `error`, `claude`, `session` |
| `history` | `messages: [{role: "user"|"assistant", text, emotion}]` | reply to `history` |
| `pair_code` | `code, expires_in, urls, link` | reply to `pair_code` |
| `devices` | `devices: [{id, name, kind, created, last_seen, online}]` | reply to `devices` / `revoke` |
| `volume` | `level` (1-10), `levels` (10), `db` | the robot's volume: reply to `volume`, and to every client whenever it changes (website, an app, the robot, "louder") |
| `conversations` | `items: [{id, start, end, title, preview, last, count, sources, open}]` | reply to `conversations`, newest first. A conversation ends after 30 min of quiet. `title` is null until Haiku has named it (a few minutes after it ends; then `conversations_changed` comes). `sources` ⊂ `voice` (said to the robot), `computer`, `phone`, `web` (typed there). `open` = still going |
| `conversation` | `id, conversation: {…summary, messages: [{t, role: "user"\|"assistant"\|"step", text, source?, device?}]}` | reply to `conversation`. `step` = something Notch did (e.g. "Convert file"). `t` = unix seconds. `conversation` is null if unknown |
| `conversations_changed` | | something new was said, or titles were made: fetch again |
| `alerts` | `items: [{id, t, kind, title, text, …}]` | reply to `alerts`, newest first (last 300). `kind`: `approval` (waiting on a computer), `job` (second-brain job finished/failed), `printer` (print farm), `reminder` (timer/reminder went off), `whatsapp` (a direct message, or a chat he asked Notch to watch; `watched: true`), `failed` (a computer task failed) |
| `alert` | `id, t, kind, title, text, …` | a new alert, to every app, as it happens |
| `tracking` | `reminders: [{id, kind: "timer"\|"reminder", text, at}], watching: [{id, kind: "whatsapp"\|"printer"\|"folder", title, detail}], notes: [text], jobs: [{id, task, brain, status, line, computer}], saved: true` | reply to `tracking`: what Notch is keeping track of (Home). Everything listed is saved on the server (or, for folder rules, on that computer) |
| `tracking_changed` | | a reminder/note/watch changed: fetch `tracking` again |
| `call` | `id, tool, args` | desktops only: run a tool, answer with `result` |

Client → server:
| type | fields | |
|---|---|---|
| `ask` | `id, text, speak?` | typed message; same brain and conversation as the robot. `speak: true` = the robot also says the answer |
| `ask_audio` | `id, audio, format: "wav", speak?` | base64 WAV, 16 kHz mono 16-bit, ≤ 30 s. Server transcribes (same speech-to-text as the robot) |
| `voice_start` | `id` | only if `welcome.features` has `voice_stream`. The mic button pressed: the server opens a live speech-to-text stream for this message |
| `voice_chunk` | `id, pcm` | base64 16 kHz mono 16-bit PCM, sent while he talks (about every 100-250 ms) |
| `voice_end` | `id, speak?` | he let go: replies like `ask_audio` (`transcript`, then `answer`). A `transcript` with `error` containing "got lost" means the server lost the stream: send the whole recording as `ask_audio` with the same id |
| `voice_cancel` | `id` | the recording was cancelled |
| `history` | `limit` | last N messages (default 50) |
| `pair_code` | | make a pairing code (any paired device may) |
| `devices` / `revoke` | `id` (the server also accepts `revoke: id`) | list / unpair devices |
| `volume` | none, `level: 1-10`, or `step: 1 / -1`; `test: true` | read / set the robot's volume (level n = -15 + 3n dB of loudness boost). `test` = Notch says a few words at it; apps send it ~0.7 s after the last change |
| `tools` | `tools` | desktops: tool list changed |
| `result` | `id, ok, output, images?` | desktops: tool result. `images: [{media_type: "image/jpeg", data: "<base64>"}]` are shown to Notch's brain |
| `event` | `event: "job_done", job_id, task, ok, output, brain` | desktops: a second-brain job finished; Notch says the result |
| `event` | `event: "job_progress", job_id, text` | desktops: a line of progress, shown in every client's activity |
| `event` | `event: "notify", text` | desktops: something to say out loud as is (watched-folder rule fired, …) |
| `event` | `event: "alert", kind, title, text` | desktops: add an alert (e.g. `approval`: an action is waiting for his OK on this computer) |
| `event` | `event: "tracking", folders: [{id, title, detail}], jobs: [{id, task, brain, status, line}]` | desktops: this computer's watched-folder rules and running jobs, for Home. Send on connect and when they change |
| `conversations` | `limit` | the grouped chat list |
| `conversation` | `id` | one conversation's messages |
| `alerts` | `limit` | recent alerts |
| `tracking` | | reminders, timers, watches, notes, jobs |

Answers can take 2–20 s (tools). Show a quiet "thinking" state; `activity` frames of kind `tool` arriving meanwhile are
the steps (e.g. `desktop__open_app {"name": "Fusion"}`) and can be shown as progress.

## 3. Controls (added 2026-12-13)

Everything below is optional for a client: a server that doesn't know a message ignores it. Times are unix
**seconds**. After any change the server broadcasts the matching `*_changed` (or `alert_update`) to every client.

### Keeping track of: cancel and edit
Client → server `track` with an `action`; reply `track_result {action, ok, error?}` and a `tracking_changed` to all.

| action | fields | does |
|---|---|---|
| `cancel_reminder` | `id` | cancels a timer / reminder |
| `update_reminder` | `id, at?, text?` | new time and/or text |
| `stop_watch` | `id` (e.g. `"w3"`) | stops watching that WhatsApp chat |
| `update_watch` | `id, chat?, words?: [..], say_aloud?` | change a watch (`words: []` = every message) |
| `forget_note` | `index, text` | removes a "remember" note (`index` into `tracking.notes`, `text` must match) |
| `update_note` | `index, text, new_text` | rewrites a note |
| `stop_job` | `computer, id` | stops a second-brain job on that computer |
| `toggle_rule` | `computer, id, enabled` | switches a watched-folder rule on that computer |
| `source` | `source: "whatsapp_direct"\|"print_farm", enabled` | turn WhatsApp direct-message alerts / the print farm watcher on or off |

`tracking` (reply) also carries: `quiet_until` (0 = off), `alert_prefs`, `automations` (short list, see below), and each
`watching` item has `removable: true` when `stop_watch`/`source`/`toggle_rule` applies (`source` items: `id` =
`"wa-direct"` or `"farm"`; folder rules: `computer`, `rule_id`, `enabled`). `jobs` items have `computer` and `id`.

### Alerts you can act on
Alerts may carry `actions: [...]` and a `state`: `"open"` (default) / `"done"` / `"expired"`, plus a `result` line.
- `approval`: `actions: ["allow","deny"]`, `computer`, `expires`
- `whatsapp`: `actions: ["reply"]`, `chat` (name)
- `failed`: `actions: ["retry"]`
- `reminder`: `actions: ["snooze"]`
- every alert: `"dismiss"` is always allowed

- **Messages in his name** (WhatsApp): when Notch holds a send for his OK it also raises an `approval` with NO
  `computer`: `title` "Send on WhatsApp to Mom?", `text` = the exact message, `expires` ≈ 10 min. `allow` sends it
  (`alert_result.text` "Sent to Mom."), `deny` cancels; a spoken "yes" sends it too and closes the card everywhere
  (`alert_update` result "Sent (you said yes)"). Computers show it in the notch while he's using them.

Client → server `alert_action {id, action, text?, minutes?}` (`text` for `reply`, `minutes` for `snooze`).
An alert that was already answered refuses a second answer (`ok: false`, "Already answered: …"); a dismissed one
comes back with `dismissed: true` (hide it everywhere).
Reply `alert_result {id, ok, error?, text?}`; the changed alert goes to everyone as `alert_update {alert}`.

### Quiet hours and alert types
- Client → server `quiet {until}`: Do Not Disturb until that time (`0` = off). While quiet the robot says nothing
  except timers/reminders going off and print-farm errors; alerts are still kept, non-urgent ones with `quiet: true`.
- Client → server `alert_prefs {prefs}`: `{approval, job, reminder, whatsapp, failed: "on"|"off", printer: "all"|"errors"|"off"}`.
- Server → client `quiet_state {until, prefs}` on change (and in `welcome`).

### Schedules and triggers (automations on the server)
- `automations` → `automations {items: [automation]}`
- `automation_save {item}` (no `id` = new) → `automations` reply, `automations_changed` to all
- `automation_delete {id}`, `automation_run {id}` (run now) → `automations` reply / `automation_result {id, ok, text}`

```
automation = {id, kind: "schedule"|"trigger", title, enabled,
  when?: {days: [1..7] (Mon=1), time: "HH:MM"},                  // schedule
  on?: "print_finished"|"print_error"|"whatsapp", match?: "text",  // trigger (match: printer / chat name, optional)
  action: {type: "routine", name, computer?} | {type: "open", target, computer?} | {type: "say", text} | {type: "ask", text},
  last_run?: t}
```
`routine` runs a routine on a computer, `open` opens an app / site / file there, `say` makes the robot say something,
`ask` sends a question to Notch as if typed. Notch can also make these by voice ("every weekday at 9:30 start work").

### The robot
- `welcome`, `ping` and `robot` carry `robot: {online, fw, rssi, uptime, muted, ip}` (anything unknown is null).
- Client → server `robot {mute: bool}` or `robot {restart: true}` → reply `robot {robot}`.
- Server ↔ chip: chip sends `{"type":"status", fw, rssi, uptime, heap, muted, ip}` on connect and every 30 s, and
  `{"type":"muted","on":bool}` when its button unmutes it. Server sends `{"type":"mute","on":bool}`,
  `{"type":"restart"}`, and `muted` in `device_config`.

### Chats extras
- `conversations_search {q}` → `conversations_search {q, items: [{id, title, t, role, snippet}]}` (inside messages)
- `pins` → `pins {items: [{id, conversation, t, text, title}]}`; `pin {conversation, t, text}`; `unpin {id}`; `pins_changed`
- `conversation_delete {id}` → `conversation_deleted {id}` (its lines are removed from the log), `conversations_changed`
- `conversation_handoff {id, computer?}` → `handoff_result {ok, text}`: Claude Code (or Codex) on that computer
  continues the conversation as a background job; its result comes back as a `job` alert

### Morning brief
`brief` → `brief {date, show, greeting, reminders: [{text, at, kind}], printing: {printing, done, errors, ready, offline} |
null, whatsapp: {unread, from: [names]} | null, overnight: {jobs: [{title, ok}], alerts}}`. `show` is true in the
morning (05:00–12:00). Clients show it as a card on Home, dismissable for the day.

### Snip and ask, meetings (computers)
- `ask` may carry `images: [{media_type, data}]` (base64, at most 4): Notch looks at them with the question.
  A snip also carries `snip: "<path of its file>"` (the text names it too), so tools can use it ("make this a PDF").
  Without `snip`, the server tells Notch a desktop's picture isn't a file it can convert or save.
- Meetings: the computer uploads the recording in pieces: `meeting_upload {id, seq, data (base64), last, format:
  "wav"|"m4a", title?, started}`. The server answers `meeting_status {id, stage: "received"|"transcribing"|
  "summarizing"|"done"|"error", error?, title?, summary?, transcript?}` to that computer, and a `job` alert when done.

### Server → computer (forwarded from the apps)
`approval_answer {id, yes}`, `job_stop {id}`, `rule_toggle {id, enabled}`. A computer's `event: "alert"` for an
approval carries `approval_id` and `expires` so the phone can answer it.

## 4. WhatsApp on a computer (added 2026-12-13)

WhatsApp is a personal login, so it lives in Notch Desktop on the user's computer, never on the server. The
desktop app runs the WhatsApp bridge (`assets/bin/whatsapp-bridge`, data in `<userData>/whatsapp/`), shows its QR
code to link, and gives Notch these tools (named `<computer>__whatsapp_*` like its other tools):
`whatsapp_search_contacts {query}`, `whatsapp_list_chats {query?, limit?}`,
`whatsapp_list_messages {chat?, query?, limit?}`, `whatsapp_send_message {recipient, message}`,
`whatsapp_send_file {recipient, path}`. Sends always need his OK first (the server holds them and raises the
Send card, section 3).

Computer → server events:
- `whatsapp_status {linked, connected, name, jid}`: on every change and right after connecting.
- `whatsapp_message {id, chat_jid, chat_name, is_group, sender_jid, sender_name, text, media_type, time, from_me,
  offline}`: every message as it arrives (`offline: true` = caught up after the computer was asleep or off).
- `whatsapp_chats {names: [...]}`: chat names after linking, so "watch the family group" can match a name.

The server keeps the last few hundred incoming messages (`data/whatsapp_recent.json`) for alerts, watched chats,
automations, the morning brief and name lookups. The computer reporting `connected` holds WhatsApp: alert replies
go through its `whatsapp_send_message`. Once a computer has linked, `data/whatsapp_device.json` remembers it and
the server no longer starts a bridge or the WhatsApp app of its own. Only one computer should hold WhatsApp.

## 5. Setting up a new robot over Bluetooth (added 2026-12-13)

No Wi-Fi to join and no code to type: Notch Desktop (and later the phone app) finds the robot over Bluetooth LE,
gives it the Wi-Fi and a one-time ticket for the signed-in account. Firmware: `firmware/notch_voice/ble_setup.h`.
Server: `accounts.py` (tickets). Desktop: `renderer/app.js` (Bluetooth set-up section) + `main.js` (`bleScan`).

When the robot advertises `Notch-XXXXXX` with the service below:
- `wifi` mode: it has no Wi-Fi yet (the "Notch-XXXXXX" Wi-Fi set-up page works at the same time, for phones);
- `claim` mode: it's online but not in an account yet (its screen shows a 6-digit code). Bluetooth stops once it's ready.

GATT, all values UTF-8 JSON:

| characteristic | UUID | | |
|---|---|---|---|
| service | `e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630001` | | advertised |
| info | `...0002` | read | `{"serial":"NTCH-ABC123","fw":"2.1.0","mode":"wifi"\|"claim","wifi":"<joined ssid>"}` |
| control | `...0003` | write | `{"cmd":"scan"}`, `{"cmd":"join","s":ssid,"p":password,"t":ticket}`, `{"cmd":"claim","t":ticket}` |
| status | `...0004` | read, notify | `{"state":"ready\|scanning\|scanned\|joining\|joined\|failed\|claiming\|claimed","why":"..."}` |
| networks | `...0005` | read | `[{"s":ssid,"r":rssi,"l":1 if locked}]`, strongest first, at most ~500 bytes |

The app's side:
1. Get a ticket: ws `{"type":"robot_ticket"}` → `{"type":"robot_ticket","ticket":"<32 chars>","expires_in":900}` (for
   the paired device's account), or `POST /api/account/robot-ticket` with the account session. Works once, 15 minutes.
2. `wifi` mode: write `scan`, wait for `scanned`, read `networks`, ask for the password, write `join` with the ticket.
   `failed` + `why` ("Wrong password?", "Can't find it. Notch needs a 2.4 GHz Wi-Fi."): ask again. `joined`: the
   robot saves it all and restarts.
   `claim` mode: write `claim` with the ticket; `claimed` when the server has added it.
3. Wait for it: ws `{"type":"robots"}` → `{"type":"robots","robots":[{"serial","online","claimed",...}]}`.

The robot's side: the ticket travels in its first sign-in (`auth` gets `"ticket"`), or, already online, as
`{"type":"ticket","ticket":...}` while it waits. The server (`accounts.use_ticket`) adds it to the ticket's account
if that's the owner (a never-sold robot is marked sold to the owner) or the robot was sold to that account's email;
otherwise it keeps the code flow. Being within Bluetooth range is the proof the robot is in your hands.

Not yet: the iPhone app needs a real build for Bluetooth (Expo Go and Safari have none), so phones still use the
"Notch-XXXXXX" Wi-Fi page or the screen code. The Wi-Fi password crosses Bluetooth unencrypted (like most set-up flows).
