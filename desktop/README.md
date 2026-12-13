# Notch Desktop

Gives Notch hands on your computer. Say "Hey Notch, convert the newest photo in Downloads to JPG" or
"write a reply to this mail saying I'll send the drawings tomorrow" and it happens on the laptop.

It's a small menu-bar / system-tray app for **Mac and Windows** that connects to the Notch server, the same one the robot talks to.
The app dials out to the server, so it works whether the server runs on this laptop (`http://localhost:8765`)
or on a website later (`https://your-site`). Nothing on the laptop has to be reachable from outside.

## Run it

```bash
cd desktop
npm install
npm start
```

The Notch server must be running (`python server/server.py`). The app connects to `http://localhost:8765` by
default; change it in **Settings > Notch server**. A typed question goes to the same brain as your voice, so the
app is also the quickest way to test without the robot.

## The app

Notch lives **in the notch** at the top of the screen (a pill at the top centre on Macs without one, and on
Windows), and in the menu bar / system tray. Talking to the robot normally puts nothing on the screen. The pill
opens only when there's something to see or do:

- **Captions** when the conversation is about this computer: you mention the laptop, desktop, screen, a folder…,
  Notch uses one of its tools here, or it's a follow-up within a minute of one. You see what it heard, the steps,
  and its reply as it speaks. It tucks away again by itself.
- **Asking you through the screen**: a drop zone ("Drop photos to resize"), a few buttons ("What size?"), an
  Allow / Not now card for anything risky.
- **Results**: a card with the files it made. Drag them straight into Gmail, WhatsApp or a folder, or Show in
  Finder / Undo.
- **Something to read**: answers with a link, number, address or list leave a small dot by the eyes instead of
  popping up; "show me that" puts the last answer on a card you can copy.
- **Open it yourself**: click the eyes or press **Option+Z** (Windows: Ctrl+Alt+Space; change it in Settings). You get
  Notch's face, a line, and a box to write in. Send something and it becomes a chat showing only that conversation;
  it's still there if you open the notch again within 3 minutes of the last message, then it resets. The full
  history is in the window (the expand icon, or menu bar > Open Notch). Option+Space is left alone: that's
  ChatGPT's launcher.
- **Drop files on the eyes** to resize, convert, remove backgrounds, upscale or summarize them, or type what to do.
- **Snip and ask**: **Option+Shift+Z** (Windows: Ctrl+Alt+Shift+Space, the whole screen) lets you drag a box around
  anything on screen; the notch shows it with a box to ask about it.
- **Meeting notes** (macOS 13+): "Hey Notch, record this meeting", Home › Record a meeting, or the menu bar. It records
  the computer's sound (the other people on the call) and your microphone; a red dot sits by the eyes. Press Stop in
  the notch (or say "stop recording") and Notch writes a transcript and a summary with decisions and action items into
  `~/Documents/Notch Meetings` (with the audio), shown in Files. Needs Screen & System Audio Recording and Microphone.

Captions are "computer tasks only" by default (Settings › General › Notch on screen: always / never), go quiet in a
Zoom meeting or screen share, and the menu bar has **Quiet (no captions)**. The **window** (menu bar › Open Notch)
is the control centre. It opens by itself only the first time.

- **Sidebar**: Home, Files, Automations, then your chats (pinned replies on top, grouped Today / Yesterday / This week;
  the search box also searches inside messages), Settings at the bottom. Hide it with the button in the top bar or
  **Cmd+\** (Ctrl+\).
- **Home**: the robot (online, Wi-Fi, microphone), quick actions (Snip and ask, Record a meeting, Quiet for an hour,
  Mute the robot), a morning brief before noon, approvals, alerts you can act on (Allow / Not now, reply to WhatsApp,
  try again, snooze a reminder, dismiss), and **Keeping track of**: every reminder, timer, watched chat, note, running
  job and folder rule, each with stop (✕) or change (pencil) or an on/off switch.
- **Chats**: a conversation fills the window. Pin a reply (hover it), **Continue in Claude Code** (it picks the
  conversation up as a background job on this computer), or delete it everywhere.
- **Automations**: schedules ("weekdays at 9:30, run Start work") and triggers ("when a print finishes, open Bambu
  Studio"; "when a WhatsApp message comes from Ravi, …") that run on the server, plus routines and watched folders.
- **Settings › Alerts & quiet hours**: quiet hours (the robot only speaks for timers, reminders and printer problems)
  and which alerts you want. **Settings › General › Robot**: volume, microphone on/off, Wi-Fi, firmware, Restart.

**Add a device:** Settings › Phone & pairing › Add a device shows a code (and a QR code for the Notch iPhone app) for
a new phone or computer. To connect this computer: Settings › Phone & pairing, type the 6-digit code your robot reads
out ("Hey Notch, pair a new device") or one from Add a device on another device.

## What Notch can do here

| Area | Things you can ask |
|---|---|
| Screen (the notch) | ask you to **drop files** ("resize some photos"), a **quick choice** ("what size?"), **show something on a card** to read and copy ("show me that") |
| Apps & web | open / quit apps ("open Fusion"), open sites, files, folders; which window is in front; arrange windows ("Fusion left, Chrome right"); Apple Shortcuts; volume; screenshot |
| Reading & seeing | read files (PDF, Word, PowerPoint, Excel, text, code); look at photos or at the screen ("what's this error?"); read the page or email open in the browser / Mail |
| Files | list, find, what's selected in Finder / Explorer, move / copy / rename, new folder, Trash, organize a folder, **undo** |
| Convert & images | images (HEIC too), images to PDF, PDF pages to images, documents, audio / video; resize; **AI upscale**; **remove background** |
| Writing | paste text where your cursor is (a Gmail draft), read the selection, clipboard + **clipboard history**, **snippets** ("paste my address"), email drafts. Never presses Send. |
| Second brain | big jobs go to **Claude Code** (your Claude plan) or **Codex** (your ChatGPT plan) or Gemini CLI on this computer: research, writing, code, Fusion / KiCad changes. Live progress, follow-ups ("also make it 3 mm"), stop; Notch says the result. |
| Watched folders | rules that run by themselves: "whenever a new STL lands in Downloads, move it to 3D Models" |
| Local apps | apps on this computer with their own MCP server (Autodesk Fusion, KiCad) reached through this app, so they work even when the Notch server is on a website |
| Fusion → printer | export a body / component from Fusion as STL / 3MF / STEP and open it in Bambu Studio |
| Routines | your own workflows ("Start work") |

## Staying safe

- **Folders:** file tools only work inside the folders in Settings (Desktop, Documents, Downloads, Pictures, Movies,
  Music to start with). Hidden files (`.ssh`, `.env`, …) are always left alone.
- **Ask first / Off:** every action can be set to Allow, Ask first or Off on the "What it can do" page. Ask first
  shows a card in the app plus a notification; no answer within a minute means no. Moving to the Trash, quitting
  apps, organizing a folder and Claude jobs ask first by default.
- Nothing is ever deleted for good (Trash only), scripts and installers are never opened, and emails are never sent.
- **Undo:** moves, renames, new folders, copies and organizing can be undone ("Hey Notch, undo that", or the menu bar).
- **Pause:** the switch in Activity (or Settings › General, or the menu bar) hides every tool from Notch until you switch it back on.

## Install

- **Mac:** open `dist/Notch Desktop-<version>-arm64.dmg` and drag the app to Applications.
- **Windows:** run `dist/Notch Desktop Setup <version>.exe` (installs for your user, no admin). Until the app is
  code-signed, Windows SmartScreen says "Windows protected your PC": click **More info > Run anyway**.

On Windows, Notch opens Start-menu and Microsoft Store apps, reads the File Explorer selection, finds files through
the Windows search index, sets the volume, and pastes with Ctrl+V. Apple Shortcuts are Mac-only (use Routines).
Video/audio and Word conversion need `winget install Gyan.FFmpeg` / `winget install JohnMacFarlane.Pandoc`.

## Mac permissions (asked the first time they're needed)

- **Accessibility**: paste text into other apps, read your selection, arrange windows.
- **Automation**: Finder (selected files), System Events (window titles), your browser / Mail (the open page or email).
  Reading a browser page also needs the browser's "Allow JavaScript from Apple Events" (Chrome: View › Developer;
  Safari: Develop menu); without it Notch looks at the screen instead.
- **Screen Recording**: "what's on my screen?" and screenshots.
- **Microphone**: talking to Notch from this computer, and your side of a recorded meeting.
- **Screen & System Audio Recording** also lets meeting notes hear the other people on a call (macOS asks to quit
  and reopen Notch Desktop after you allow it).
Settings › Permissions shows each one with a button to open the right System Settings page.

While developing, macOS shows these for "Electron"; the packaged app asks as "Notch Desktop".

## Second brain, Fusion and KiCad

Install and sign in once in a terminal: Claude Code (`claude`, your Claude plan) and/or Codex (`codex`, your ChatGPT
plan). Settings › Second brain shows what's found and which one is used. Jobs run in the folder set there; API keys
in the environment are hidden from them so they always use your plan. Up to 3 jobs at a time; logs in Settings ›
About. "Let Claude use Autodesk Fusion" passes Fusion's built-in MCP server (`http://127.0.0.1:27182/mcp`; turn it on
in Fusion: Preferences › General › API › Fusion MCP Server).

Settings › Local apps can also connect Notch to Fusion and KiCad directly (quick reads and exports without a
second-brain job). KiCad has ~300 tools, so Notch sees a core set plus a tool search.

## AI upscaling

Settings > AI image upscaling:
- **Real-ESRGAN** (free, offline): download `realesrgan-ncnn-vulkan` for your system from the Real-ESRGAN GitHub
  releases, unzip, and choose the program (keep its `models` folder next to it).
- **Stability AI** (online, paid per image): paste an API key.
- Neither set up: plain high-quality resizing, and Notch says so.

Audio/video conversion uses `ffmpeg` (`brew install ffmpeg`); Word/Markdown uses `pandoc` (`brew install pandoc`).
Without them the Mac's built-in converters cover the common cases.

## Connecting to a server on a website

On the server, set `DESKTOP_TOKEN=<a long random string>` in `.env` and serve it over HTTPS (nginx must pass
WebSocket upgrades on `/desktop`). In the app, set the server address to `https://your-site` and paste the same
token. Without a token the server only lets in an app on the same computer.

Protocol and server side: [`server/desktop_bridge.py`](../server/desktop_bridge.py). Haiku sees the tools as
`desktop__open_app`, `desktop__convert_file`, … (the prefix is "Tool prefix" in Settings; use a different one per
computer, e.g. `pc` for the Windows machine).

## Develop

```bash
npm run selftest                                   # runs the tools on a throwaway folder, prints PASS/FAIL
NOTCH_SELFTEST=1 NOTCH_SERVER=http://localhost:8765 NOTCH_ASK='Which files are in {dir}?' npx electron .
npm run icons                                      # redraws assets/ (menu bar + app icon)
npm run dist:mac                                   # .dmg in dist/ (sign + notarize before selling)
npm run dist:win                                   # Windows installer, built on this Mac (scripts/build-win.sh)
NOTCH_PORTABLE=1 npm run selftest                  # same test with the Mac-only helpers off = the Windows code paths
```

Code: `src/main.js` (app, tray, window, approvals), `src/connection.js` (line to the server),
`src/tools/*.js` (one file per area; each tool has a name, description, input schema and `run`),
`src/renderer/` (the window).

npm 11 only runs install scripts for packages listed under `allowScripts` in package.json (electron and sharp are).
If `npx electron` says "Electron failed to install correctly", unzip the cached download yourself:
`ditto -x -k ~/Library/Caches/electron/*/electron-v*-darwin-arm64.zip node_modules/electron/dist` and
`printf 'Electron.app/Contents/MacOS/Electron' > node_modules/electron/path.txt`.
