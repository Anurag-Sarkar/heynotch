# Moving Notch to the Windows PC

Everything moves: the server (Notch's brain), its memory and settings, the WhatsApp login, the desktop app, and
the phone app. Only three things are tied to a computer: the robot's server address, the desktop app's install, and
the phone app's server address. One feature stays Mac-only (meeting recording, see the end).

## 0. On the Mac, before you copy
1. Make sure nobody is mid-conversation with Notch, then stop the server (close its Terminal window, or Ctrl+C).
   This also stops the WhatsApp bridge it started. If you started the bridge by hand, quit that too.
2. Quit Notch Desktop (menu bar icon › Quit), so nothing is writing to `data/` while you copy.
3. Make the bundle: in Terminal, `cd ~/Documents/DEVELOPMENT/Notch && ./pack_for_windows.sh`
   It writes **`~/Desktop/Notch-for-Windows.zip`** (about 300 MB). It contains your keys (`.env`), your WhatsApp
   login and your paired-device tokens: keep it private (USB stick or a private cloud folder), and move it to the
   Trash once the PC is running.

   What's left out on purpose: `.venv` and `node_modules` (only work on the computer they were made on; the PC makes
   its own), `archive/`, caches, build folders, and the Mac build of the WhatsApp bridge (the PC builds its own).

## 1. On the PC: install (once)
1. Unzip it to **`C:\`**. You get **`C:\Notch`** (Notch itself) and **`C:\for-windows`** (the desktop app installer
   and your desktop settings).
2. **Python 3.12 or 3.13 (64-bit)** from python.org. Tick **"Add python.exe to PATH"**.
3. Double-click **`setup_windows.bat`**. It makes `.venv` and installs everything (a few minutes). If the optional
   noise filter (`pyrnnoise`) has no Windows build, it carries on without it; Notch works the same.
4. Double-click **`start_windows.bat`**. When Windows Firewall asks about Python, allow **Private networks**
   (otherwise the robot and your phone can't reach it). The control website is at http://localhost:8765/.
5. In your router, give the PC a **fixed address** ("DHCP reservation"), so it never changes. Find the address with
   `ipconfig` › "IPv4 Address" (e.g. `192.168.1.80`).

To start Notch automatically with Windows: press Win+R, type `shell:startup`, and put a shortcut to
`start_windows.bat` in that folder.

## 2. WhatsApp (only if you use it)
WhatsApp now lives in **Notch Desktop**, not in the server, so the PC needs nothing extra for it (no Go, no
compiler). After installing Notch Desktop (step 4): Settings › **WhatsApp** › switch on › on your phone open WhatsApp ›
Settings › Linked devices › Link a device, and scan the code. Keep only one computer linked for Notch: unlink the Mac's
Notch Desktop (Settings › WhatsApp › Unlink) once the PC's works. Messages that arrive while the PC sleeps come in
when it wakes.

## 3. The robot: point it at the PC
In `firmware/notch_voice/notch_voice.ino` change
`const char* SERVER_IP = "192.168.1.70";` to the PC's address, then flash as usual (Arduino IDE, board
**ESP32S3 Dev Module**, Flash Size **16MB**, Partition Scheme **16M Flash (3MB APP/9.9MB FATFS)**). You can flash
from the Mac or install the Arduino IDE on the PC (add the esp32 boards and the "WebSockets" and "U8g2" libraries).

## 4. Notch Desktop on the PC
1. Run **`Notch Desktop Setup.exe`** from the bundle. It isn't signed yet, so Windows SmartScreen warns: click
   **More info › Run anyway**.
2. Optional, to keep your routines, folders, snippets and tool choices: before opening it the first time, copy
   `for-windows\notch-desktop-settings.json` from the bundle to **`%APPDATA%\Notch Desktop\settings.json`**
   (paste `%APPDATA%` into File Explorer's address bar; make the `Notch Desktop` folder if it isn't there).
   It's set up for the PC already (server `http://localhost:8765`, name "Windows PC"; rename it in Settings).
3. Open it. It connects to the server on the same PC by itself. The notch becomes a pill at the top centre of the
   screen; the shortcut is **Ctrl+Alt+Space**, snip and ask is **Ctrl+Alt+Shift+Space** (whole screen on Windows).
4. Second brain (Claude Code jobs): install **Node.js LTS** from nodejs.org, then in a terminal
   `npm install -g @anthropic-ai/claude-code`, run `claude` once and log in with your Claude plan.
5. Fusion: Fusion's own MCP server works the same on Windows (Preferences › General › API › Fusion MCP Server).
   KiCad: clone the KiCad MCP server again on the PC and fix its path in Settings › Local apps.
6. Grant nothing else: Windows doesn't ask for screen or accessibility permissions like macOS does.

Note: the Windows build has been built and checked on the Mac, but has not run on a real Windows PC yet. If
something misbehaves there, tell Claude what you see.

## 5. Your phone
- **Easiest:** open **http://\<PC address\>:8765/app** in Safari on the iPhone (Share › Add to Home Screen). Same
  app, no dev server needed. Pair it with a code: Notch Desktop › Settings › Phone & pairing › Pair.
- **Expo Go** (the development build) needs its dev server running on a computer: on the PC install Node.js LTS,
  then in `C:\Notch\mobile` run `npm install` once and `npx expo start --go --lan`, and scan the QR code with the
  iPhone camera. In the app, unpair (Settings) and pair again by scanning the code from Notch Desktop on the PC
  (Settings › Phone & pairing › Pair): the code carries the PC's address.

## 6. The Mac afterwards (optional)
The Mac can stay a second computer for Notch: open Notch Desktop on the Mac, Settings › Phone & pairing ›
"Pair with a code" with the PC's address and a code from the PC (http://localhost:8765/devices). Notch then has
hands on both. Keep the Mac's server and WhatsApp bridge off.

## What doesn't come along
- **Meeting notes recording**: it uses a macOS 13+ recorder. On the PC, record on the Mac (as a second computer,
  above) or not at all for now.
- **Background removal** uses Apple's Vision on the Mac; on Windows it needs a Stability AI key (Settings › Files
  & images). It's already in your settings bundle if you had one.
- Mac-only tools (Shortcuts, Finder selection, AppleScript) are replaced by their Windows versions automatically.

## Checklist
- [ ] Mac server and Notch Desktop stopped, zip made
- [ ] Python installed, `setup_windows.bat` done, `start_windows.bat` running, firewall allowed (Private)
- [ ] PC has a fixed address
- [ ] Robot flashed with the PC's address (and 1.4.0 with the 16M partition scheme)
- [ ] WhatsApp linked in Notch Desktop on the PC (and unlinked on the Mac)
- [ ] Notch Desktop installed, settings copied, Claude Code logged in
- [ ] Phone points at the PC and is paired
- [ ] Zip moved to the Trash
