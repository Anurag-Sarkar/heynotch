# Moving Notch to the Windows PC

The code comes from GitHub (https://github.com/Anurag-Sarkar/heynotch); your private things (keys, memory,
recordings, wake-word clips, voice, the robot's Wi-Fi) come in one zip. On the PC, Claude Code does the setup:
paste the prompt from [WINDOWS_SETUP_FOR_CLAUDE.md](WINDOWS_SETUP_FOR_CLAUDE.md). This page is what **you** do.

About an hour, most of it waiting for installs. Meeting recording stays on the Mac (it needs macOS).

## 1. On the Mac (5 min)
1. Finish any conversation with Notch, then **stop the server** (Ctrl+C in its Terminal window).
2. **Quit Notch Desktop** (menu bar icon › Quit).
3. Make the zip, in Terminal:
   ```bash
   cd ~/Documents/DEVELOPMENT/Notch && ./pack_for_windows.sh
   ```
   It writes `~/Desktop/heynotch-private.zip` (about 200 MB). It holds your keys, voice and recordings: copy it to
   the PC by USB stick or AirDrop-to-phone-then-cable, **never** a public folder or GitHub.

## 2. On the PC: what only you can do (15 min)
1. Install **Git for Windows** (git-scm.com) and **Node.js LTS** (nodejs.org), then in PowerShell:
   ```powershell
   npm install -g @anthropic-ai/claude-code
   ```
2. Get the code and put the zip next to it:
   ```powershell
   cd $HOME\Documents
   git clone https://github.com/Anurag-Sarkar/heynotch.git
   ```
   Copy `heynotch-private.zip` into the new `heynotch` folder.
3. Open Claude Code there (`cd heynotch`, then `claude`, sign in with your Claude account) and paste the prompt from
   `WINDOWS_SETUP_FOR_CLAUDE.md`. Say yes when it asks to install things; Windows may show admin prompts (approve
   them yourself).
4. When Windows Firewall asks about Python or Notch Desktop, choose **Private networks**.

## 3. While Claude works, or after (20 min)
1. **Fixed address for the PC:** in your router's settings, reserve the PC's IP ("DHCP reservation"). Claude tells
   you the address (e.g. 192.168.1.80).
2. **The robot:** Claude puts the PC's address into `firmware/notch_voice/secrets.h`. Flash it from the Arduino IDE
   (on the PC or the Mac): board **ESP32S3 Dev Module**, Flash Size **16MB**, Partition Scheme
   **16M Flash (3MB APP/9.9MB FATFS)**, USB CDC On Boot **Enabled**.
3. **WhatsApp:** on the Mac, Notch Desktop › Settings › WhatsApp › **Unlink**. On the PC, Notch Desktop ›
   Settings › WhatsApp › switch on and scan the code with your phone (WhatsApp › Settings › Linked devices › Link a
   device). Then remove the old Mac entries from that list. (Needs the Windows WhatsApp program: see the note in the
   Claude prompt; until it's built, WhatsApp can stay on the Mac.)
4. **Your phone:** open `http://<PC address>:8765/app` in Safari › Share › Add to Home Screen, and pair it:
   Notch Desktop on the PC › Settings › Phone & pairing › Pair, scan with the phone.
5. **The Mac as a second computer:** Notch Desktop on the Mac › Settings › Phone & pairing › Server address:
   `http://<PC address>:8765`. It keeps its files, snips and meeting notes, and Notch can use both computers.
   Don't start the server on the Mac again.

## 4. Check it works
- Say "Hey Notch, what time is it?": the robot answers (it's talking to the PC now).
- Notch Desktop on the PC shows Home with your reminders and notes.
- The phone app shows the same Home.
- Then move `heynotch-private.zip` to the Recycle Bin (and the one on the Mac's Desktop to the Trash).

## What stays Mac-only
- **Meeting notes recording** (macOS 13+): record on the Mac; the notes still come back through the PC's server.
- **Background removal** uses Apple's Vision on the Mac; on Windows it needs a Stability AI key (Settings › Files
  & images).
