# Notch: switch the "ears" to Soniox (for Claude Code on the Windows PC)

Paste everything below the line into Claude Code, started in the `heynotch` folder on the Windows PC.

---

You're working on **Notch**, my desk robot. This PC runs its server (`server/`, FastAPI, started by
`start_windows.bat`, port 8765; it changes into `data/` at start). Read `README.md` and `PROTOCOL.md` (skim),
then `server/stt/`, `server/vad.py`, `server/voiceid.py`, `server/wakecheck.py` and the live-conversation loop in
`server/server.py` (search for `live = Turns(`) before changing anything.

## Rules (same as WINDOWS_SETUP_FOR_CLAUDE.md)
- `.env`, `data/` and `firmware/notch_voice/secrets.h` are private: never print or show their contents, only check
  that a key exists (e.g. `SONIOX_API_KEY` set or not). Never commit them.
- Commit code changes on `main` with clear messages, **never push** unless I say so. Run `git pull` first.
- Ask before installing software. Keep Sarvam working exactly as now: Soniox is an option I can switch to
  in Settings, and back.
- Tell me at the end what you changed and why, in plain words, and how to test it.

## What I want to feel
My problems today: Notch only understands me after I stop talking (long stories = long wait); when people around
me keep talking after I finish, Notch keeps listening and glues their words onto mine; and it doesn't know who said
what. Soniox real-time speech-to-text gives text **while I speak**, **speaker labels on every word**, end-of-turn
detection, and Hindi/English code-switching. After this change:
1. Replies come as fast after a 30-second story as after a short sentence.
2. Words from other people in the room are dropped from my sentence (shown in the log as "ignored: …").
3. My turn ends when **I** stop and sound finished, even if the room keeps talking; a mid-thought pause
   ("so then… umm…") doesn't cut me off.
4. Meetings (long Hinglish recordings) can be transcribed by Soniox too, with speaker labels.

## Soniox
- Docs: https://docs.soniox.com/stt (get started, models, real-time WebSocket, async files, speaker diarization,
  endpoint detection, language hints) and https://docs.soniox.com/api-reference. **Read them first** and use the
  current model names and message formats from there; don't guess them.
- Key: `SONIOX_API_KEY` in `.env` (I'll add it; tell me if it's missing). Audio from the robot is 16 kHz mono
  16-bit PCM, sent in 32 ms frames.
- Language hints: English and Hindi. I speak Hinglish; replies must stay English-only as now. Keep whatever the
  Sarvam path does today for script (check `STT_MODE` / transliteration in `config.py` and `stt/sarvam.py`) so the
  text Haiku and the website see looks the same as before (Latin script for Hindi words if that's what it does now).

## Build it in this order (commit after each step that works)
1. **`server/stt/soniox.py`**: a normal provider following `stt/base.py` (`transcribe` for a short clip,
   `transcribe_meeting` with speaker turns via the async file API), listed in `stt/__init__.py`. With
   `STT_PROVIDER=soniox` everything works like today, just with Soniox. Add `soniox` to the STT provider choices in
   `settings.py` (Settings website) and to `MEETING_PROVIDER`.
2. **Live streaming** (new module, e.g. `server/stt_stream.py`), used only when `STT_PROVIDER=soniox` and the new
   setting `STT_STREAM` is on:
   - When a hands-free chat starts (`live = Turns(...)`), open one Soniox real-time WebSocket; forward every audio
     frame the loop feeds to `live.feed(...)`; close it when the chat ends (every exit path in that loop:
     timeouts, "stop", voice-ID ends, wake double-check rejection, disconnects). Never leave a socket open
     (it's billed per second of audio).
   - Keep the final tokens with their speaker label and timestamps. When a sentence finishes (Turns hands one
     over, or Soniox signals the end of a turn), build its text from the tokens in that time span instead of
     uploading the clip again. Keep the current path as the fallback if the socket fails or lags (log it).
   - Measure and print the time from "you stopped talking" to "text ready" for both paths, like the existing
     timing logs.
3. **Speaker filter** (setting `SPEAKER_FILTER`, default on with streaming):
   - The **session owner** is the speaker who spoke the first sentence after "Hey Notch" (whoever woke Notch;
     friends can use it too, so don't hard-code me).
   - Only the owner's words go into a turn; other speakers' words are dropped and logged as "ignored (other
     speaker): …".
   - Use voice ID (`voiceid.score`) to confirm the owner when it's enrolled: if the owner label's audio matches my
     profile, it's me; otherwise a guest. (Permissions per person come later; just record who it is on the turn.)
   - Soniox's labels can change or merge; if the owner label becomes ambiguous, fall back to voice ID on the clip
     and don't drop anything you're unsure about.
4. **End of turn based on the owner:** when the owner's last word is followed by Soniox's end-of-turn signal (or
   ~0.8 s of only-other-speakers), finish the turn even if `Turns` still hears speech. Don't end on a pause that
   Soniox doesn't consider the end of a turn. No length limit on a turn when streaming (the 15 s `TURN_MAX_S` cap
   is for the old path).
5. **Lab tab: compare speech-to-text.** On the website's Lab tab, a button that runs the same recording through
   Sarvam and Soniox and shows both transcripts (and Soniox's speaker labels) side by side with timings. Use the
   saved recordings (`data/recordings`) and meetings (`data/meetings`).

## Settings to add (`config.py` + `settings.py` FIELDS/GROUPS/LIMITS, same style as the others)
`STT_PROVIDER` gains `soniox`; `STT_STREAM` (bool), `SPEAKER_FILTER` (bool), and whatever end-of-turn knobs
Soniox offers that are worth exposing (one or two, with sensible defaults). Group them under "Hearing you".

## Test before telling me it's done
- `py -m py_compile` on every changed file, and `node --check` on the panel JS if you touch it.
- Feed a saved recording to the streaming path in 32 ms chunks (a small script, no robot needed) and print
  the text, speaker labels and the end-of-turn timing.
- With two voices in one file (a meeting clip, or two recordings joined), check the filter keeps only the first
  speaker's words.
- Check Sarvam still works unchanged with `STT_PROVIDER=sarvam`.
- Estimate the cost per hour of open chat from Soniox's pricing page and tell me.
