/*
  Notch - the final robot: Waveshare ESP32-S3-Touch-AMOLED-1.75 + Grove Vision AI V2 camera + pan/tilt servos.

  Everything the first Notch (notch_voice) did, on the new body:
    - "Hey Notch" on the chip, hands-free chats, push-to-talk on BOOT, meetings, wake-word clip recording
    - signs in to wss://SERVER_HOST/robot with its own key; set-up over Wi-Fi from a phone or Bluetooth from the app
    - Notch's voice from the server, its own chime / boot tune / timer alarm, volume, microphone mute, status
  New:
    - fluid studio face on the round AMOLED that reacts: follows you, bounces when it talks, swells when you talk,
      jiggles when it (or you) moves, startles at a clap, dozes off when nobody is around
    - two mics with echo cancellation, so "Hey Notch" works even while Notch is talking (cuts it off)
    - which way a voice or clap came from (the two mics), to turn towards it
    - pan/tilt head: eyes lead, head follows; nods, shakes, wiggles; follows you in spells
    - camera: notices you sit down / leave, takes photos for the server (arrival, check-ins, on request)
    - touch screen: tap = boop, hold = talk, stroke = pet
  The server decides what to say and do with all of it (briefs, welcome back, good night, how you look).
  New messages both ways are listed in README.md ("Talking to the server"); an older server just ignores them.

  Arduino IDE (see README.md):
    Board "ESP32S3 Dev Module" (esp32 by Espressif 3.x), USB CDC On Boot: Enabled, Flash Size: 16MB,
    PSRAM: OPI PSRAM, Partition Scheme: "16M Flash (3MB APP/9.9MB FATFS)"
    Libraries: GFX Library for Arduino (1.6.4+), WebSockets (Markus Sattler), your Edge Impulse notch_inferencing.
*/

#include <WiFi.h>
#include <WebSocketsClient.h>
#include <Preferences.h>
#include "board.h"
#include "audio.h"
#include "screen.h"
#include "motion.h"
#include "vision.h"
#include "touch.h"
#include "life.h"         // things it does on its own: antics, dancing to music, a line of its own now and then
#include "wake.h"         // on-device "Hey Notch" (Edge Impulse)
#include "wifi_keep.h"    // Wi-Fi that reconnects calmly
#include "secrets.h"      // SERVER_HOST, optional WIFI_SSID / WIFI_PASS (not in git)
#include "cloud_ca.h"     // root certificates for wss://SERVER_HOST
#include "identity.h"     // serial + this robot's own key
#include "ble_setup.h"    // set-up over Bluetooth LE
#include "wifi_setup.h"   // "Notch-XXXXXX" set-up network
#include "mbedtls/platform.h"

// The secure connection (TLS) needs ~40 KB while it connects and keeps ~33 KB of buffers after. This core keeps all
// of that in the small fast internal memory, which the screen, audio and Wi-Fi also need: once it's broken into
// pieces the robot can't reconnect ("[ws] disconnected, retrying..." over and over). So TLS uses the 8 MB PSRAM
// instead (falls back to internal memory only if PSRAM is ever full). Same as Espressif's own "external memory" option.
static void* tlsCalloc(size_t n, size_t size) {
  void* p = heap_caps_calloc(n, size, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
  return p ? p : heap_caps_calloc(n, size, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}
static void tlsFree(void* p) { heap_caps_free(p); }

#define FW_VERSION "3.5.0"   // 3.x: the AMOLED robot (camera, servos, echo cancellation, touch); 3.1: TLS memory in PSRAM, face mouth/thinking; 3.2: talk over it; 3.3: life (antics, dancing, lines of its own); 3.4: activities, dance on request; 3.5: music detector for real songs, instant "Hey Notch" face, sad ≠ angry
const char* fwVersion() { return FW_VERSION; }
void openSetup();   // restart straight into set-up (below)

#define MAX_SECONDS      30     // command mode limit
#define MEETING_MAX_MIN  120    // meeting mode limit
#define ECHO_TAIL_MS     350    // room echo after the speaker goes quiet: not sent (unless duplex)
#define CHIME_TAIL_MS    80
#define CHIME_VOLUME     6000
#define BOOT_VOLUME      7000
#define ALARM_VOLUME     9000
#define ALARM_EVERY_MS   2600
#define ALARM_MAX_MIN    5
#define VOLUME_REF_DB    6.0f

Preferences prefs;               // "notch": Wi-Fi, identity, volume (shared with the set-up headers)
WebSocketsClient wsServer;
WebSocketsClient* ws = &wsServer;
bool linked = false, connected = false;
bool recording = false, speaking = false;
uint32_t voiceBytes = 0, voiceStartMs = 0;   // how much of Notch's voice arrived (shown in the Serial Monitor)
// thinking: from the moment the server has your words (transcript) until Notch starts talking (or answers in text,
// or says it wasn't for it). Shown as the "thinking" face plus three bouncing dots.
bool turnOpen = false; uint32_t turnAt = 0, replyAt = 0;
bool everReady = false;                       // signed in at least once since start-up (the Wi-Fi animation stops)
char speechMood[24] = "";                     // the emotion of what Notch is saying: its face until it has finished
void openTurn() { turnOpen = true; turnAt = millis(); replyAt = 0; }
void closeTurn() { turnOpen = false; replyAt = 0; }
enum Mode { CMD, MEETING, WAKE_POS, WAKE_NEG, LIVE };
Mode mode = CMD, modeBeforeWake = CMD;
const char* MODE_NAMES[] = {"command", "meeting", "wake_pos", "wake_neg", "live"};
bool wakeSession = false;
volatile bool serverStop = false;
uint32_t speakEndMs = 0, lastAudioMs = 0, recStart = 0;
int32_t peak = 0;
// settings the website can change (device_config)
uint16_t echoTail = ECHO_TAIL_MS;
volatile uint16_t echoTailMs = ECHO_TAIL_MS;
bool chimeOn = true;
bool duplex = false;             // stream the mic while Notch talks (echo-cancelled) instead of silence
bool bargeIn = true;             // "Hey Notch" while Notch talks cuts it off
bool talkOverOn = true;          // just talking over Notch (in a hands-free chat) cuts it off too
bool talkOverShow = false;       // `talkover show`: print the levels it decides on (for tuning)
float talkOverDb = 10;           // how much louder than Notch's own leftover echo your voice must be
uint32_t bargeAt = 0;            // when you last talked over it: the mic isn't muted for its echo tail then
uint32_t lastHuman = 0;          // when someone last talked to it, touched it or pressed its button (life.h)

// ======================================================================= talking over Notch
// While Notch answers in a hands-free chat the echo-cancelled mic keeps listening. Its own voice mostly cancels out,
// and what's left stays a fairly steady amount below the speaker copy. You talking makes the mic much louder than
// that: louder than Notch's leftover echo by talkOverDb for ~0.2 s = you. Then Notch stops, the last ~0.9 s of what
// the mic heard (the start of your sentence) goes to the server, and the chat carries on. Notch's own voice never
// goes to the server (it still gets silence while Notch talks), so it can't answer itself.
namespace talkover {
  const int KEEP = 16000;          // the last 1 s of mic while Notch talks (PSRAM)
  int16_t* ring = nullptr; int pos = 0; bool full = false;
  float gap = -20;                 // its leftover echo: mic minus speaker copy, in dB (learned while it talks)
  int hot = 0; uint32_t since = 0, lastShow = 0;
  float db(const int16_t* p, int n) { double q = 0; for (int i = 0; i < n; i++) q += (double)p[i] * p[i]; return 10 * log10f((float)(q / n) / 1073741824.0f + 1e-12f); }
  void reset() { hot = 0; since = 0; pos = 0; full = false; }
  // one 32 ms block of echo-cancelled mic while Notch talks; true = you're talking over it
  bool feed(const int16_t* p, int n) {
    if (!ring) ring = (int16_t*)ps_malloc(KEEP * 2);
    if (!ring) return false;
    if (!since) since = millis();
    for (int i = 0; i < n; i++) { ring[pos++] = p[i]; if (pos == KEEP) { pos = 0; full = true; } }
    float nearDb = db(p, n), refDb = audio::slotDb[audio::slotRef];
    bool settling = millis() - since < 700;          // the echo canceller adapts at the start of each reply
    float floorDb = fmaxf(refDb + gap, -50);         // what its own leftover echo sounds like right now
    float excess = nearDb - floorDb;
    if (!settling && hot == 0 && refDb > -45) gap += ((nearDb - refDb) - gap) * 0.05f;   // keep learning it
    gap = constrain(gap, -40.0f, -3.0f);
    hot = (!settling && excess > talkOverDb && nearDb > -42) ? hot + 1 : 0;
    if (talkOverShow && millis() - lastShow > 150) {
      lastShow = millis();
      Serial.printf("[talk-over] mic %5.1f dB | speaker copy %5.1f dB | its leftover echo %5.1f dB | you +%4.1f dB %s\n",
                    nearDb, refDb, floorDb, excess, settling ? "(settling)" : hot ? "<- you?" : "");
    }
    return hot >= 6;                                   // ~0.2 s in a row
  }
  // hands the last `ms` the mic heard to send(ptr, count), oldest first
  template <typename F> void sendLast(int ms, F send) {
    int have = full ? KEEP : pos, want = min(min(KEEP, ms * 16), have);
    int start = pos - want; if (start < 0) start += KEEP;
    static int16_t piece[512];
    for (int done = 0; done < want;) {
      int m = min(512, want - done);
      for (int i = 0; i < m; i++) piece[i] = ring[(start + done + i) % KEEP];
      send(piece, m); done += m;
    }
  }
}
float volumeDb = VOLUME_REF_DB;
bool micMuted = false;
uint32_t statusDue = 0;

const float BOOT_NOTES[][3] = {{659.3f, 0.09f, 0.02f}, {784.0f, 0.09f, 0.02f}, {1046.5f, 0.11f, 0.05f}, {1568.0f, 0.35f, 0.0f}};
const float ALARM_NOTES[][3] = {{1318.5f, 0.10f, 0.05f}, {1046.5f, 0.10f, 0.05f}, {1318.5f, 0.10f, 0.05f}, {1568.0f, 0.22f, 0.0f}};
bool alarmOn = false;
uint32_t alarmStart = 0, alarmNext = 0;

void setMuted(bool on, bool tell);
void sendStatus();
bool serverSetupMessage(const char* p);

// ======================================================================= small helpers
bool jsonNum(const char* msg, const char* key, float& out) {
  char pat[40];
  snprintf(pat, sizeof(pat), "\"%s\":", key);
  const char* p = strstr(msg, pat);
  if (!p) { snprintf(pat, sizeof(pat), "\"%s\" :", key); p = strstr(msg, pat); }
  if (!p) return false;
  p += strlen(pat);
  while (*p == ' ') p++;
  if (*p == 't') { out = 1; return true; }
  if (*p == 'f') { out = 0; return true; }
  return sscanf(p, "%f", &out) == 1;
}
bool jsonStr(const char* msg, const char* key, char* out, size_t n) {
  char pat[32];
  snprintf(pat, sizeof(pat), "\"%s\"", key);
  const char* p = strstr(msg, pat);
  if (!p) return false;
  p += strlen(pat);
  while (*p == ' ' || *p == ':') p++;
  if (*p != '"') return false;
  p++;
  size_t i = 0;
  while (*p && *p != '"' && i + 1 < n) out[i++] = *p++;
  out[i] = 0;
  return true;
}
// {"type":"x"} or {"type": "x"}
bool isType(const char* p, const char* t) {
  char a[48], b[48];
  snprintf(a, sizeof(a), "\"type\":\"%s\"", t); snprintf(b, sizeof(b), "\"type\": \"%s\"", t);
  return strstr(p, a) || strstr(p, b);
}
void wsSend(const char* m) { if (connected) ws->sendTXT(m); }

void setVolumeDb(float db, bool save) {
  volumeDb = db;
  audio::localGain = constrain(powf(10.0f, (db - VOLUME_REF_DB) / 20.0f), 0.12f, 2.5f);
  if (save && fabsf(prefs.getFloat("vol_db", 999.0f) - db) > 0.1f) prefs.putFloat("vol_db", db);
}

// ======================================================================= sounds the chip makes
void playChime() {
  if (!chimeOn || speaking) return;
  echoTailMs = CHIME_TAIL_MS;
  audio::chime(CHIME_VOLUME * audio::localGain);
}
// boot: the eyes pop big for a moment, then settle back to normal. Nothing else (no effects, no head move).
void bootSequence() {
  screen::base("neutral");
  audio::playNotes(BOOT_NOTES, 4, BOOT_VOLUME * audio::localGain);
  screen::mood("surprised", 450);     // "surprised" = the same round eyes, just bigger; then back to neutral
}
void alarmStop(const char* why) {
  if (!alarmOn) return;
  alarmOn = false;
  Serial.printf("[alarm] stopped (%s)\n", why);
  screen::mood("happy", 2000);
  wsSend("{\"type\":\"alarm_stopped\"}");
}
void alarmTick() {
  if (!alarmOn) return;
  if (millis() - alarmStart > ALARM_MAX_MIN * 60000UL) { alarmStop("timed out"); return; }
  if (speaking || recording || audio::busy() || (int32_t)(millis() - alarmNext) < 0) return;
  alarmNext = millis() + ALARM_EVERY_MS;
  screen::mood("surprised", 1500); motion::gesture(motion::G_WIGGLE);
  audio::playNotes(ALARM_NOTES, 4, ALARM_VOLUME * audio::localGain);
}

// Notch's voice (from the server) is playing now: not just its chime or the alarm
bool voiceOn() { return speaking || audio::voiceBusy(); }
// Notch stops talking now (button, touch, or "Hey Notch" over it)
void cutSpeech() {
  bool was = voiceOn();
  speaking = false;
  audio::clear();
  speakEndMs = millis();
  if (was) wsSend("{\"type\":\"interrupt\"}");
}

// ======================================================================= recording
// how the chat began, for the server: "Hey Notch" with the 1.5 s before it (it double-checks the wake word in that),
// "Hey Notch" without it, or no wake word at all (button, touch-and-hold)
enum StartKind { START_PLAIN, START_WAKE_PREROLL, START_WAKE };
void startRecording(StartKind kind = START_PLAIN) {
  char msg[112];
  snprintf(msg, sizeof(msg), "{\"type\":\"start\",\"mode\":\"%s\"%s}", MODE_NAMES[mode],
           kind == START_WAKE_PREROLL ? ",\"wake\":true,\"preroll\":true" : kind == START_WAKE ? ",\"wake\":true,\"preroll\":false" : "");
  ws->sendTXT(msg);
  recording = true;
  recStart = millis();
  lastHuman = recStart;
  peak = 0;
  screen::poke();
  if (mode == CMD) Serial.println("Listening...");
  else if (mode == LIVE) Serial.println("Hands-free chat: just talk. Tap = interrupt / end.");
  else if (mode == WAKE_POS) Serial.println("Say \"Hey Notch\", pause ~1 s, repeat. Vary distance and tone.");
  else if (mode == WAKE_NEG) Serial.println("Recording background sound. Talk, play TV, type - just don't say the wake word.");
  else Serial.println("Meeting recording started (tap BOOT again to stop)");
}
void stopRecording() {
  recording = false;
  // what kind of recording this was, BEFORE a hands-free chat hands the mode back (it was push-to-talk only if it
  // was CMD all along: a "Hey Notch" chat started in CMD mode is LIVE while it runs)
  bool pushToTalk = mode == CMD;
  bool chat = mode == LIVE;
  if (wakeSession) { wakeSession = false; mode = modeBeforeWake; }
  if (pushToTalk) { screen::mood("thinking", 8000); openTurn(); }   // only then is an answer on its way
  ws->sendTXT("{\"type\":\"end\"}");
  if (pushToTalk) Serial.printf("Sent %.1f s of audio (peak level %ld). Waiting for the answer...\n", (millis() - recStart) / 1000.0, (long)peak);
  else if (chat) Serial.printf("Chat ended after %.1f s.\n", (millis() - recStart) / 1000.0);
  else Serial.printf("Stopped after %.1f s (peak %ld).\n", (millis() - recStart) / 1000.0, (long)peak);
}
// a hands-free chat: after "Hey Notch" (viaWake), or touch-and-hold (no wake word)
// What you see and hear comes first: stop talking, the listening face (ears up, blue at once) and the chime, all in
// the same instant. Telling the server (and sending it the wake word audio) happens right after.
// Returns whether Notch was talking (then there's no clean wake word to send: the mic was deaf to it).
bool chatReact() {
  bool bargedIn = voiceOn();
  if (bargedIn || audio::busy()) cutSpeech();
  screen::wakeFace();
  playChime();
  return bargedIn;
}
// reacted: chatReact() already ran (its answer); -1 = not yet
void startChat(bool viaWake, int reacted = -1) {
  if (!connected || micMuted) return;
  bool bargedIn;
  if (reacted >= 0) bargedIn = reacted;
  else {
    bargedIn = voiceOn();
    if (bargedIn || audio::busy()) cutSpeech();
    if (recording) return;
    screen::wakeFace();
    playChime();
  }
  if (recording) return;
  modeBeforeWake = mode;
  mode = LIVE;
  wakeSession = true;
  bool withPreroll = viaWake && wakePreroll && !bargedIn;
  startRecording(!viaWake ? START_PLAIN : withPreroll ? START_WAKE_PREROLL : START_WAKE);
  if (withPreroll) prerollSend([](const int16_t* p, int n) { ws->sendBIN((uint8_t*)p, n * sizeof(int16_t)); });
  else { prerollPos = 0; prerollFull = false; }
}

// ======================================================================= status
void sendStatus() {
  int pct = -1; bool chg = false, usb = false;
  bool bat = board::batteryRead(pct, chg, usb);
  char m[420];
  snprintf(m, sizeof(m),
           "{\"type\":\"status\",\"fw\":\"%s\",\"hw\":\"amoled-1.75\",\"rssi\":%d,\"uptime\":%lu,\"heap\":%u,\"psram\":%u,"
           "\"muted\":%s,\"ip\":\"%s\",\"battery\":%d,\"charging\":%s,\"usb\":%s,\"camera\":%s,\"present\":%s,"
           "\"servos\":%s,\"touch\":%s,\"face_fps\":%.0f,\"cam_fps\":%.1f}",
           FW_VERSION, (int)WiFi.RSSI(), (unsigned long)(millis() / 1000), (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getFreePsram(),
           micMuted ? "true" : "false", WiFi.localIP().toString().c_str(), bat ? pct : -1, chg ? "true" : "false",
           usb ? "true" : "false", vision::found ? "true" : "false", vision::present ? "true" : "false",
           motion::enabled ? "true" : "false", touch::ok ? "true" : "false", screen::fps, vision::fps);
  ws->sendTXT(m);
}
void setMuted(bool on, bool tell) {
  micMuted = on;
  if (on && recording) stopRecording();
  if (!on) screen::mood("happy", 1500);
  Serial.println(on ? "Microphone OFF (muted)" : "Microphone ON");
  if (tell && connected) ws->sendTXT(on ? "{\"type\":\"muted\",\"on\":true}" : "{\"type\":\"muted\",\"on\":false}");
  statusDue = 0;
}

// ======================================================================= photos to the server
// ids come from the server and go back inside JSON: letters, digits, - and _ only
void safeId(char* id) { for (char* c = id; *c; c++) if (!isalnum((unsigned char)*c) && *c != '-' && *c != '_') { id[0] = 0; return; } }
void photoError(const char* id, const char* why) {
  char m[140]; snprintf(m, sizeof(m), "{\"type\":\"photo\",\"id\":\"%s\",\"error\":\"%s\"}", id, why);
  wsSend(m);
}
char* photoMsg = nullptr;
void sendPhoto() {
  if (!vision::photoBusy) return;
  if (!connected || micMuted) {                                  // muted = private: no pictures leave the robot
    if (vision::photoId[0]) photoError(vision::photoId, micMuted ? "muted" : "offline");
    vision::photoDone(); return;
  }
  size_t need = vision::photoLen + 200;
  if (!photoMsg) photoMsg = (char*)ps_malloc(vision::BUF + 256);
  if (!photoMsg || need > vision::BUF + 256) { photoError(vision::photoId, "too big"); vision::photoDone(); return; }
  int n = snprintf(photoMsg, 200, "{\"type\":\"photo\",\"reason\":\"%s\",\"id\":\"%s\",\"mime\":\"image/jpeg\",\"w\":%d,\"h\":%d,\"present\":%s,\"data\":\"",
                   vision::photoReason, vision::photoId, vision::imgW, vision::imgH, vision::present ? "true" : "false");
  memcpy(photoMsg + n, vision::photoB64, vision::photoLen);
  n += vision::photoLen;
  photoMsg[n++] = '"'; photoMsg[n++] = '}'; photoMsg[n] = 0;
  ws->sendTXT(photoMsg, n);
  Serial.printf("[cam] photo sent (%s, %u KB)\n", vision::photoReason, (unsigned)(vision::photoLen * 3 / 4 / 1024));
  vision::photoDone();
}

// ======================================================================= messages from the server
void onDeviceConfig(const char* p) {
  float v; char s[24];
  if (jsonNum(p, "wake_threshold", v)) wakeThreshold = v;
  if (jsonNum(p, "wake_sure", v)) wakeSure = v;
  if (jsonNum(p, "wake_hits", v)) wakeHits = (int)v;
  if (jsonNum(p, "wake_min_db", v)) wakeMinDb = v;
  if (jsonNum(p, "wake_preroll", v)) wakePreroll = v != 0;
  if (jsonNum(p, "chime", v)) chimeOn = v != 0;
  if (jsonNum(p, "echo_tail_ms", v)) echoTail = echoTailMs = (uint16_t)v;
  if (jsonNum(p, "volume_db", v)) setVolumeDb(v, true);
  if (jsonNum(p, "muted", v) && (v != 0) != micMuted) setMuted(v != 0, false);
  // new on this robot (an older server doesn't send them)
  if (jsonNum(p, "duplex", v)) duplex = v != 0;
  if (jsonNum(p, "barge_in", v)) bargeIn = v != 0;
  if (jsonNum(p, "talk_over", v)) talkOverOn = v != 0;
  if (jsonNum(p, "life", v)) life::on = v != 0;
  if (jsonNum(p, "life_sounds", v)) life::sounds = v != 0;
  if (jsonNum(p, "muse_min", v)) life::museMin = (int)v;
  if (jsonNum(p, "camera", v)) vision::on = v != 0;
  if (jsonNum(p, "servos", v)) motion::enabled = v != 0;
  if (jsonNum(p, "checkin_min", v)) vision::checkinMin = (int)v;
  if (jsonNum(p, "away_s", v)) vision::awayS = max(5, (int)v);
  if (jsonStr(p, "follow", s, sizeof(s))) vision::follow = !strcmp(s, "off") ? 0 : !strcmp(s, "always") ? 2 : 1;
  if (jsonNum(p, "brightness", v)) screen::brightness((int)v);
  Serial.printf("[settings] wake %.2f x%d (instant %.2f), min %.0f dB, preroll %d, beep %d, echo %u ms, volume %+.0f dB, "
                "duplex %d, barge-in %d\n", wakeThreshold, wakeHits, wakeSure, wakeMinDb, wakePreroll, chimeOn, echoTail, volumeDb,
                duplex, bargeIn);
}

void onServerText(const char* p, size_t length) {
  if (serverSetupMessage(p)) return;
  char s[48]; float v;
  if (isType(p, "audio_start")) {
    float rate = 24000;
    jsonNum(p, "sample_rate", rate);
    audio::voice.start(rate > 0 ? (uint32_t)rate : 24000);
    echoTailMs = echoTail;
    lastAudioMs = millis();
    if (!speaking) { voiceBytes = 0; voiceStartMs = millis(); Serial.printf("[speaker] Notch's voice starts (%.0f Hz)\n", rate); }
    if (turnOpen) screen::endThinking();      // talking now: not thinking any more (keeps the reply's emotion)
    speaking = true;
    screen::poke();
    return;
  }
  if (isType(p, "audio_end")) {
    if (!speaking) return;              // already cut off (the server still says "end" after an interrupt)
    Serial.printf("[speaker] Notch's voice ended: %.1f s of audio arrived%s\n", voiceBytes / 2.0f / (float)max<uint32_t>(1, audio::voice.inRate),
                  audio::ampAllowed ? "" : " (speaker amplifier is OFF: type amp on)");
    speaking = false;
    speakEndMs = millis();
    if (replyAt) closeTurn();           // the reply has been said (a quick "one sec" before it keeps thinking going)
    static int16_t silence[512] = {0};
    audio::push16k(silence, 512);       // so the last word isn't cut off
    return;
  }
  if (isType(p, "alarm")) {
    if (strstr(p, "true")) { alarmOn = true; alarmStart = millis(); alarmNext = millis(); Serial.println("[alarm] ringing - tap or say \"Hey Notch\" to stop"); }
    else alarmStop("server");
    return;
  }
  if (strstr(p, "\"device_config\"")) { onDeviceConfig(p); return; }
  if (strstr(p, "wake_debug")) { wakeStream = strstr(p, "true") != nullptr; return; }
  // ---- the body, for the server's own ideas (new) ----
  if (isType(p, "face")) {          // {"type":"face","mood":"love","anim":"Happy hop","fx":"hearts","ms":4000}
    uint32_t ms = jsonNum(p, "ms", v) ? (uint32_t)v : 5000;
    if (jsonStr(p, "mood", s, sizeof(s))) { screen::mood(s, ms); motion::moodLean(s); }
    if (jsonStr(p, "anim", s, sizeof(s))) screen::anim(s);
    if (jsonStr(p, "fx", s, sizeof(s))) screen::fx(s);
    return;
  }
  if (isType(p, "look")) {          // {"type":"look","yaw":-20,"pitch":5,"ms":3000} or {"type":"look","at":"person"|"center"}
    uint32_t ms = jsonNum(p, "ms", v) ? (uint32_t)v : 3000;
    if (jsonStr(p, "at", s, sizeof(s))) {
      if (!strcmp(s, "center")) motion::attend(motion::S_SERVER, 0, 0, ms);
      else if (!strcmp(s, "person") && vision::seen) motion::attend(motion::S_SERVER, vision::personAbsYaw, vision::personAbsPitch, ms);
    } else {
      float y = 0, pt = 0; jsonNum(p, "yaw", y); jsonNum(p, "pitch", pt);
      motion::attend(motion::S_SERVER, y, pt, ms);
    }
    return;
  }
  if (isType(p, "gesture")) { if (jsonStr(p, "name", s, sizeof(s))) motion::gestureByName(s); return; }
  if (isType(p, "photo_request")) {
    char id[40] = ""; jsonStr(p, "id", id, sizeof(id));
    safeId(id);
    if (micMuted) photoError(id, "muted");
    else if (!vision::found) photoError(id, "no camera");
    else if (!vision::requestPhoto("asked", id)) photoError(id, "busy");
    return;
  }
  if (isType(p, "sleep")) { screen::sleep(); return; }
  if (isType(p, "dance")) { float w = 30; jsonNum(p, "wait_s", w); life::requestDance((uint32_t)(constrain(w, 5.0f, 120.0f) * 1000)); return; }
  if (isType(p, "life_pack")) { char h[24] = ""; if (jsonStr(p, "hash", h, sizeof(h))) activity::serverHash(h); return; }
  if (isType(p, "activity")) { char n[32] = ""; if (jsonStr(p, "name", n, sizeof(n))) activity::start(n, millis()); return; }
  if (isType(p, "wake_up")) { screen::poke(); screen::anim("Wake up"); return; }
  if (isType(p, "face_json")) return;   // (reserved: a whole studio face from the server)

  Serial.printf("[server] %.*s\n", (int)min<size_t>(length, 300), p);
  if (isType(p, "transcript")) { lastHuman = millis(); openTurn(); screen::mood("thinking", 20000); motion::moodLean("thinking"); }
  if (isType(p, "reply")) replyAt = millis();
  if (isType(p, "ignored") || isType(p, "error") || isType(p, "stop")) closeTurn();
  {  // the emotion Haiku picked
    if (jsonStr(p, "emotion", s, sizeof(s)) && s[0]) {
      screen::mood(s, 5000); motion::moodLean(s);
      if (strcmp(s, "listening") && strcmp(s, "thinking")) strlcpy(speechMood, s, sizeof(speechMood));
    }
    else if (isType(p, "error")) screen::mood("sad", 2500);
    if (isType(p, "reply") && random(100) < 40) motion::gesture(motion::G_NOD);
  }
  if (isType(p, "stop")) serverStop = true;
  if (isType(p, "mute")) { setMuted(strstr(p, "true") != nullptr, false); return; }
  if (isType(p, "restart")) { Serial.println("[server] restart"); delay(300); ESP.restart(); }
}

void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      linked = true; connected = false;
      Serial.println("[ws] connected to the server, signing in");
      if (speaking) { speaking = false; audio::clear(); }
      if (recording) { recording = false; if (wakeSession) { wakeSession = false; mode = modeBeforeWake; }  }
      break;
    case WStype_DISCONNECTED:
      connected = false; linked = false; closeTurn();
      if (speaking) { speaking = false; Serial.println("[ws] dropped while speaking - reset"); }
      Serial.printf("[ws] disconnected, retrying... (internal memory free %u, largest piece %u, PSRAM free %u)\n",
                    (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
                    (unsigned)ESP.getFreePsram());
      break;
    case WStype_BIN:
      if (speaking) { audio::voice.bytes(payload, length); lastAudioMs = millis(); voiceBytes += length; }   // Notch's voice
      else { static uint32_t lastWarn = 0; if (millis() - lastWarn > 5000) { lastWarn = millis(); Serial.println("[speaker] voice audio arrived without audio_start: dropped"); } }
      break;
    case WStype_TEXT:
      onServerText((const char*)payload, length);
      break;
    case WStype_ERROR: Serial.printf("[ws] error: %.*s\n", (int)length, payload ? (const char*)payload : ""); break;
    default: break;
  }
}

// ======================================================================= signing in (same as notch_voice)
void serverSetup() {
  if (!SERVER_HOST[0]) { Serial.println("[ws] SERVER_HOST is empty in secrets.h: nowhere to connect"); return; }
  configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");
  wsServer.beginSslWithCA(SERVER_HOST, 443, "/robot", CLOUD_CA);
  wsServer.onEvent(onWsEvent);
  wsServer.setReconnectInterval(5000);
  wsServer.enableHeartbeat(15000, 6000, 2);
  Serial.printf("[ws] connecting to wss://%s/robot as %s\n", SERVER_HOST, robotSerial);
}
void claimTicketUsed() { if (prefs.isKey("claim_tk")) prefs.remove("claim_tk"); }
uint32_t bleOffAt = 0;
void bleClaimPoll() {
  if (bleOffAt && (int32_t)(millis() - bleOffAt) >= 0) { bleOffAt = 0; bleSetupEnd(); }
  char cmd[600];
  if (!bleOn || !bleSetupTake(cmd, sizeof(cmd))) return;
  String t;
  if (strstr(cmd, "\"scan\"")) { bleSetupStatus("scanning"); bleSetupNetworks(WiFi.scanNetworks()); bleSetupStatus("scanned"); return; }
  if (!bleJsonField(cmd, "t", t) || !t.length() || t.length() > 64) { bleSetupStatus("failed", "No account ticket: sign in to the app first."); return; }
  for (size_t i = 0; i < t.length(); i++) { char ch = t[i]; if (!isalnum((unsigned char)ch) && ch != '-' && ch != '_') { bleSetupStatus("failed", "That ticket isn't valid."); return; } }
  if (!linked) { bleSetupStatus("failed", "I'm not connected to Notch right now. Try again in a moment."); return; }
  String m = String("{\"type\":\"ticket\",\"ticket\":\"") + t + "\"}";
  ws->sendTXT(m.c_str());
  bleSetupStatus("claiming");
}
bool serverSetupMessage(const char* p) {
  char v[80];
  if (isType(p, "challenge")) {
    if (!jsonStr(p, "nonce", v, sizeof(v))) return true;
    char text[120], sig[160], msg[760];
    snprintf(text, sizeof(text), "%s:%s", v, robotSerial);
    if (!identitySign(text, sig, sizeof(sig))) { Serial.println("[id] couldn't sign"); return true; }
    String ticket = prefs.isKey("claim_tk") ? prefs.getString("claim_tk", "") : String();
    snprintf(msg, sizeof(msg), "{\"type\":\"auth\",\"serial\":\"%s\",\"pubkey\":\"%s\",\"sig\":\"%s\",\"fw\":\"%s\",\"ticket\":\"%s\","
             "\"hw\":\"amoled-1.75\",\"caps\":[\"screen\",\"touch\",\"aec\",\"doa\",\"camera\",\"servos\",\"photo\",\"presence\"]}",
             robotSerial, robotPubB64, sig, FW_VERSION, ticket.c_str());
    ws->sendTXT(msg);
    return true;
  }
  if (isType(p, "rtt")) {
    float tv;
    if (jsonNum(p, "t", tv)) { char m[64]; snprintf(m, sizeof(m), "{\"type\":\"rtt\",\"t\":%.1f}", tv); ws->sendTXT(m); }
    return true;
  }
  if (isType(p, "claim")) {
    claimTicketUsed();
    bleSetupBegin(robotSerial, "claim", WiFi.SSID().c_str());
    if (jsonStr(p, "code", v, sizeof(v)) && strlen(v) == 6) {
      char shown[10]; snprintf(shown, sizeof(shown), "%.3s %.3s", v, v + 3);
      eyesText("Add me in the app", shown, robotSerial);
      Serial.printf("[setup] in the Notch app: Settings > Add your Notch > code %s\n", v);
    }
    return true;
  }
  if (isType(p, "setup")) {
    claimTicketUsed();
    jsonStr(p, "state", v, sizeof(v));
    if (!strcmp(v, "pending")) { bleSetupBegin(robotSerial, "claim", WiFi.SSID().c_str()); eyesText("Not activated yet", robotSerial, "waiting for Notch"); }
    else if (!strcmp(v, "blocked")) eyesText("This Notch is", "blocked", robotSerial);
    else if (!strcmp(v, "no_brain")) eyesText("Added to your account", "Almost", "Notch isn't ready yet");
    return true;
  }
  if (isType(p, "ready")) {
    claimTicketUsed();
    if (bleOn) { bleSetupStatus("claimed"); bleOffAt = millis() + 1500; }
    eyesTextOff();
    screen::mood("happy", 2500); motion::gesture(motion::G_NOD);
    if (!everReady) screen::fx("sparkle");   // connected: the Wi-Fi arcs give way to a little sparkle
    everReady = true;
    connected = true;
    statusDue = 0;
    Serial.println("[ws] signed in: ready");
    return true;
  }
  return false;
}

// ======================================================================= Serial Monitor
void help() {
  Serial.println(
    "Modes: c = command (hold BOOT), h = hands-free, m = meeting, w = wake clips, n = background clips\n"
    "k = wake word on/off, d = wake scores, u = mic mute, + / - = volume, r = forget Wi-Fi (set-up network)\n"
    "status | audio | audio test | amp on|off | aec on|off | aec 1|2 | gain <0-14> | refgain <0-14> | refinput <1-4>\n"
    "slots <micA> <micB> <ref> | spacing <mm> | flip | dir (direction of the last sound) | duplex on|off | bargein on|off\n"
    "talkover on|off | talkover show (levels while it talks) | talkover db <n> (how much louder than its echo you must be)\n"
    "life | life on|off | life sounds on|off | life every <min s> <max s> | life talk <min> | life do <name|talk> | music show\n"
    "act (list activities) | act <name> (play one) | act stop | act reload | dance (wait for music and dance) | marks on|off\n"
    "face: list | mood <name> | anim <name> | fx <name> | boop | sleep | doze <s> | brightness <0-255> | face stats\n"
    "      wobble/jelly/tilt/bounce/hz/reach/stretch <n> | feel | kick | imu show|hide|flipx|flipy|swap | paste a studio JSON\n"
    "head: servo | servo on|off | servo center <pan> <tilt> | servo range <pan> <tilt> | servo flip pan|tilt\n"
    "      servo hold on|off | servo spring <hz> <damping> | servo speed <deg/s> | look <yaw> <pitch> | nod | shake | wiggle | perk | lookaround\n"
    "camera: cam | cam on|off | cam photo | cam show | cam fov <deg> | cam flip x|y | cam score <n> | cam away <s>\n"
    "        cam checkin <min> | cam follow off|spells|always | cam head on|off | cam AT+<command>\n"
    "touch: touch (print touches)");
}
bool audioCommand(const String& c) {
  auto num = [&](const char* key, int& v, int lo, int hi) { String k = String(key) + " "; if (!c.startsWith(k)) return false;
    v = constrain(c.substring(k.length()).toInt(), lo, hi); audio::setGains(); audio::savePrefs(); Serial.printf("%s %d (saved)\n", key, v); return true; };
  if (c == "audio") { audio::printStats(); return true; }
  if (c == "audio test") { audio::test(); return true; }
  if (c == "amp on" || c == "amp off") { audio::ampAllowed = c == "amp on"; if (!audio::ampAllowed) audio::ampSet(false); audio::savePrefs(); Serial.printf("speaker amplifier %s (saved)\n", audio::ampAllowed ? "allowed" : "OFF"); return true; }
  if (c == "aec on" || c == "aec off") { audio::aecOn = c == "aec on"; audio::savePrefs(); Serial.printf("echo cancellation %s\n", audio::aecOn ? "on" : "off"); return true; }
  if (c == "aec 1" || c == "aec 2") { audio::aecChans = c == "aec 1" ? 1 : 2; audio::savePrefs(); Serial.printf("echo cancellation on %d mic(s)\n", audio::aecChans); return true; }
  if (num("gain", audio::micGain, 0, 14) || num("refgain", audio::refGain, 0, 14) || num("refinput", audio::refInput, 1, 4)) return true;
  if (c.startsWith("slots ")) { int a, b, r; if (sscanf(c.c_str() + 6, "%d %d %d", &a, &b, &r) == 3 && a >= 0 && a < 4 && b >= 0 && b < 4 && r >= 0 && r < 4) {
      audio::slotA = a; audio::slotB = b; audio::slotRef = r; audio::savePrefs(); Serial.println("slots saved"); } else Serial.println("slots <micA> <micB> <ref>, each 0-3"); return true; }
  if (c.startsWith("spacing ")) { audio::spacingMm = constrain(c.substring(8).toFloat(), 5.0f, 200.0f); audio::makeDoa(); audio::savePrefs(); Serial.printf("mics %.0f mm apart\n", audio::spacingMm); return true; }
  if (c == "flip") { audio::flipDir = !audio::flipDir; audio::savePrefs(); Serial.printf("sound direction flipped: %s\n", audio::flipDir ? "yes" : "no"); return true; }
  if (c == "dir") { Serial.printf("loudest sound in the last 1.2 s: %.0f deg (90 = in front)\n", audio::direction(audio::histPos)); return true; }
  if (c == "duplex on" || c == "duplex off") { duplex = c == "duplex on"; Serial.printf("duplex %s\n", duplex ? "on" : "off"); return true; }
  if (c == "bargein on" || c == "bargein off") { bargeIn = c == "bargein on"; Serial.printf("barge-in %s\n", bargeIn ? "on" : "off"); return true; }
  if (c == "talkover on" || c == "talkover off") { talkOverOn = c == "talkover on"; Serial.printf("talking over Notch stops it: %s\n", talkOverOn ? "on" : "off"); return true; }
  if (c == "talkover show") { talkOverShow = !talkOverShow; Serial.printf("talk-over levels %s (shown while Notch talks in a chat)\n", talkOverShow ? "on" : "off"); return true; }
  if (c.startsWith("talkover db ")) { talkOverDb = constrain(c.substring(12).toFloat(), 3.0f, 30.0f); Serial.printf("talk-over: your voice must be %.0f dB above its leftover echo\n", talkOverDb); return true; }
  return false;
}
void command(String c) {
  c.trim();
  if (!c.length()) return;
  if (c.length() == 1) {
    char ch = tolower(c[0]);
    if (ch == 'r') { Serial.println("Forgetting the Wi-Fi: restarting into set-up"); wifiForget(); openSetup(); return; }
    if (ch == 'k') { wakeOn = !wakeOn; Serial.println(wakeOn ? "Wake word ON" : "Wake word OFF"); return; }
    if (ch == 'u') { setMuted(!micMuted, true); return; }
    if (ch == '+' || ch == '=' || ch == '-') {
      if (!connected) { Serial.println("Volume: not connected to the server"); return; }
      ws->sendTXT(ch == '-' ? "{\"type\":\"volume\",\"step\":-1,\"test\":true}" : "{\"type\":\"volume\",\"step\":1,\"test\":true}");
      return;
    }
    if (ch == 'd') { wakeDebug = !wakeDebug; Serial.println(wakeDebug ? "Showing wake scores" : "Wake scores hidden"); return; }
    if (strchr("cmwnh", ch)) {
      if (recording) { Serial.println("Stop the recording first"); return; }
      mode = ch == 'm' ? MEETING : ch == 'w' ? WAKE_POS : ch == 'n' ? WAKE_NEG : ch == 'h' ? LIVE : CMD;
      Serial.printf("Mode: %s %s\n", MODE_NAMES[mode], mode == CMD ? "(hold BOOT to talk)" : "(tap BOOT to start, tap again to stop)");
      return;
    }
  }
  if (c == "help" || c == "?") { help(); return; }
  if (c == "status") {
    Serial.printf("fw %s, %s, Wi-Fi %d dBm, heap %u (internal %u, biggest block %u), PSRAM %u, face %.0f fps\n", FW_VERSION,
                  connected ? "signed in" : linked ? "signing in" : "offline", (int)WiFi.RSSI(), (unsigned)ESP.getFreeHeap(),
                  (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL), (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
                  (unsigned)ESP.getFreePsram(), screen::fps);
    audio::printStats(); vision::printSettings(); motion::printSettings();
    return;
  }
  if (audioCommand(c) || screen::command(c) || motion::command(c) || vision::command(c) || touch::command(c) || life::command(c)) return;
  Serial.println("Unknown command. Type help");
}
void readSerial() {
  static String line, json; static int depth = 0;
  while (Serial.available()) {
    char ch = Serial.read();
    if (depth > 0 || (ch == '{' && line.length() == 0)) {       // a pasted studio face
      json += ch;
      if (ch == '{') depth++; else if (ch == '}') depth--;
      if (depth == 0) { Serial.printf("[face] got %u bytes of JSON\n", (unsigned)json.length()); screen::loadJson(json); json = ""; }
      continue;
    }
    if (ch == '\n' || ch == '\r') { command(line); line = ""; } else line += ch;
  }
}

// ======================================================================= the robot noticing things
// the mics are on the board, which turns with the head: a sound's direction is relative to where the head points now
// (ang: 0..180, 90 = straight ahead; `flip` swaps the ends so that + = the viewer's right like everything else)
float soundYaw(float ang) { return constrain(motion::headYaw + (ang - 90), -90.0f, 90.0f); }
uint32_t arrivalPhotoAt = 0, spellUntil = 0, nextSpell = 0, nextGlance = 0, lastImuEvent = 0;
void senses() {
  uint32_t now = millis();
  bool talkingNow = recording || speaking || audio::busy();

  // camera: presence events and photos
  vision::Ev e;
  while (vision::evQ && xQueueReceive(vision::evQ, &e, 0) == pdTRUE) {
    char m[160];
    if (e.k == vision::EV_ARRIVED) {
      snprintf(m, sizeof(m), "{\"type\":\"presence\",\"state\":\"arrived\",\"away_s\":%ld}", (long)e.a);
      wsSend(m);
      Serial.printf("[cam] someone sat down (away %ld s)\n", (long)e.a);
      screen::poke(); life::arrived(now);
      arrivalPhotoAt = now + 1500;           // once they've settled
      spellUntil = now + 30000;              // and keep an eye on them for a bit
    } else if (e.k == vision::EV_PHOTO_FAIL) {
      if (e.id[0]) photoError(e.id, e.reason);
    } else if (e.k == vision::EV_LEFT) {
      snprintf(m, sizeof(m), "{\"type\":\"presence\",\"state\":\"left\",\"stayed_s\":%ld}", (long)e.a);
      wsSend(m);
      Serial.printf("[cam] nobody here any more (stayed %ld s)\n", (long)e.a);
      life::left(now);
    }
  }
  if (arrivalPhotoAt && (int32_t)(now - arrivalPhotoAt) >= 0 && vision::requestPhoto("arrived")) arrivalPhotoAt = 0;
  sendPhoto();

  // follow the person: always, in spells, or just glances
  bool fresh = vision::seen && now - vision::lastSeenMs < 700;
  if (vision::follow == 1 && vision::present && now > nextSpell && now > spellUntil) {
    spellUntil = now + random(20000, 60000); nextSpell = spellUntil + random(30000, 120000);
  }
  bool following = fresh && (vision::follow == 2 || talkingNow || (vision::follow == 1 && now < spellUntil));
  if (fresh && !following && now > nextGlance) {        // a quick look at you now and then
    nextGlance = now + random(5000, 15000);
    following = true;
    motion::attend(motion::S_PERSON, vision::personAbsYaw, vision::personAbsPitch, random(1500, 3000));
  } else if (following) {
    motion::attend(motion::S_PERSON, vision::personAbsYaw, vision::personAbsPitch, 600);
  }
  static uint32_t lastPresentPoke = 0;
  if (vision::present && now - lastPresentPoke > 5000) { lastPresentPoke = now; screen::poke(); }   // someone's here: don't doze off

  // sounds: a sudden loud one startles it, voices make it curious
  if (audio::onsetFlag) {
    audio::onsetFlag = false;
    if (!talkingNow) {
      float ang = audio::direction(audio::onsetPos, 200);
      screen::poke();
      if (audio::onsetDb > -22) { screen::mood("surprised", 1200); screen::anim("Surprise jump"); motion::gesture(motion::G_PERK); }
      else screen::mood("curious", 1500);
      if (ang >= 0 && !fresh) motion::attend(motion::S_SOUND, soundYaw(ang), 4, 2000);
    }
  }
  if (audio::voiceFlag) {
    audio::voiceFlag = false;
    if (!talkingNow && !fresh) {
      float ang = audio::direction(audio::voicePos, 400);
      if (ang >= 0) motion::attend(motion::S_SOUND, soundYaw(ang), 3, 1500);
    }
  }

  // touch
  touch::TEv te;
  while (touch::evQ && xQueueReceive(touch::evQ, &te, 0) == pdTRUE) {
    lastHuman = now;
    if (te == touch::T_TAP) {
      screen::boop();
      if (alarmOn) alarmStop("touch");
      else if (micMuted) setMuted(false, true);
      else if (voiceOn()) { cutSpeech(); Serial.println("Interrupted (touch)."); }
      else if (mode == LIVE && recording) stopRecording();          // tap while it's quiet: end the chat
    } else if (te == touch::T_HOLD) {
      if (!recording) { Serial.println("Touch-and-hold: listening"); startChat(false); }
    } else if (te == touch::T_PET_START) {
      screen::mood("love", 4000); screen::fx("hearts"); motion::gesture(motion::G_WIGGLE);
      wsSend("{\"type\":\"event\",\"what\":\"petted\"}");
    } else if (te == touch::T_PET_END) {
      screen::mood("happy", 2500);
    }
  }
  if (touch::down) motion::attend(motion::S_FINGER, (touch::x - 233) / 233.0f * 30, -(touch::y - 233) / 233.0f * 18, 250);

  // picked up / shaken
  if (imu::event) {
    uint8_t ev = imu::event; imu::event = 0;
    if (now - lastImuEvent > 10000) { lastImuEvent = now; wsSend(ev == 2 ? "{\"type\":\"event\",\"what\":\"shaken\"}" : "{\"type\":\"event\",\"what\":\"picked_up\"}"); }
  }

  // face and head follow the voices
  bool spk = speaking || audio::busy();
  // thinking ends when it talks; a reply that came as text only (no voice) ends it after a few seconds
  if (turnOpen && (now - turnAt > 25000 || (replyAt && !spk && now - replyAt > 4000))) closeTurn();
  bool thinking = turnOpen && !spk && !micMuted;
  // the face it rests on (a mood from the server shows on top for a few seconds, then it comes back to this):
  // talking = the reply's own emotion, all the way to its last word; listening only AFTER it has finished,
  // so the "I'm listening" face means it really is listening now
  // (only its VOICE counts here: the chime or a little sound of its own must not hold the listening face back)
  static uint32_t voiceAt = 0;
  bool voiceNow = speaking || audio::voiceBusy();
  if (voiceNow) voiceAt = now;
  bool saying = voiceNow || now - voiceAt < 250;
  const char* rest = micMuted ? "sleepy" : saying ? (speechMood[0] ? speechMood : "neutral")
                   : (recording && (mode == CMD || mode == LIVE)) ? "listening" : "neutral";
  static char lastRest[24] = "";
  if (strcmp(rest, lastRest)) { strlcpy(lastRest, rest, sizeof(lastRest)); screen::base(rest); }
  if (!saying && !turnOpen) speechMood[0] = 0;
  if (thinking) motion::attend(motion::S_SERVER, sinf(now / 900.0f) * 14, 10, 300);   // pondering: up, side to side
  bool wifiDown = WiFi.status() != WL_CONNECTED;
  bool connecting = wifiDown || (!everReady && now < 60000);
  screen::overlay = connecting ? 1 : thinking ? 2 : 0;
  if (connecting) motion::attend(motion::S_SERVER, 0, 12, 400);   // eyes up at the Wi-Fi arcs, "looking for it"
  // the mouth follows Notch's voice (not its chime or alarm)
  bool voice = speaking || audio::voiceBusy() || life::humming(now);
  screen::mouthOn = voice;
  screen::mouthOpen = voice ? audio::lipOpen : 0;
  screen::mouthWide = voice ? audio::lipWide : 0;
  screen::mouthRound = voice ? audio::lipRound : 0;
  screen::talk = spk ? audio::spkEnv : motion::beatPulse * .8f;    // dancing: the eyes bounce on the beat
  // things it does on its own (not while it's busy with you)
  life::Ctx lc{now, recording || speaking || audio::voiceBusy() || turnOpen || connecting || alarmOn || touch::down,
               micMuted, connected, now - lastHuman};
  life::tick(lc);
  motion::talkBob = spk ? audio::spkEnv : 0;
  screen::listen = recording && !spk ? audio::micEnv : 0;
  motion::asleep = screen::eng.isAsleep() && !talkingNow;
  screen::statusColor = !linked ? 0xFF3B3B : micMuted ? 0xFF9F1C : 0;
}

// ======================================================================= setup / loop
// set-up runs right after a restart, before audio/camera start, so Bluetooth set-up has memory
void openSetup() {
  prefs.putBool("setup_next", true);
  delay(100);
  ESP.restart();
}

void setup() {
  Serial.setRxBufferSize(8192);       // room for a pasted face
  Serial.begin(115200);
  delay(800);
  Serial.printf("\n=== Notch %s (AMOLED) ===\n", FW_VERSION);
  if (ESP.getPsramSize()) { mbedtls_platform_set_calloc_free(tlsCalloc, tlsFree); Serial.println("[tls] secure connection memory: PSRAM"); }
  board::begin();
  board::scan();
  prefs.begin("notch", false);
  setVolumeDb(prefs.getFloat("vol_db", VOLUME_REF_DB), false);

  identityBegin();
  // Set-up (no Wi-Fi yet): only the display and Bluetooth run, so all the fast memory goes to Bluetooth.
  // It restarts once the app has given it a Wi-Fi; then everything below starts.
  bool setupNext = prefs.getBool("setup_next", false);
  if (setupNext) prefs.remove("setup_next");
  if (setupNext || !wifiChooseNetwork()) {
    Serial.println("[setup] set-up mode: Bluetooth only. The rest of Notch starts once it has a Wi-Fi.");
    screen::beginSetup();
    wifiSetupPortal(robotSerial);     // never returns (restarts when done)
  }

  screen::begin();                    // face (and the motion sensor)

  if (!audio::begin()) Serial.println("[audio] mics not working: no wake word or talking");
  motion::begin();
  touch::begin();
  vision::begin();
  life::begin();
  life::send = [](const char* m) { wsSend(m); };
  bootSequence();
  wakeBegin();

  wifiBegin();
  uint32_t wifiStart = millis();
  screen::overlay = 1;                      // connecting: Wi-Fi arcs above the eyes, eyes looking up at them
  while (!wifiKeep()) {
    motion::attend(motion::S_SERVER, 0, 12, 400);
    delay(50);
    readSerial();
    if (millis() - wifiStart > 60000) { Serial.println("[wifi] can't join the saved Wi-Fi: restarting into set-up"); openSetup(); }
  }
  serverSetup();
  Serial.println("Say \"Hey Notch\", or hold BOOT and speak. Type help for everything else.");
}

void loop() {
  wifiKeep();
  bleClaimPoll();
  ws->loop();
  if (connected && (int32_t)(millis() - statusDue) >= 0) { sendStatus(); statusDue = millis() + 30000; }
  readSerial();
  senses();

  if (serverStop) { serverStop = false; if (recording) stopRecording(); }
  // a new activity pack on the server: fetch it while nothing's going on (takes a second or two, once)
  if (connected && !recording && !speaking && !audio::busy() && activity::wantHash.length()) activity::syncIfNeeded(SERVER_HOST, CLOUD_CA);

  // half of "Hey Notch" (one check passed, the next decides): perk up already, it feels like it heard its name
  if (wakeHalfHeard() && connected && !micMuted && !recording && !voiceOn() && (mode == CMD || mode == LIVE)) screen::perkUp();
  // "Hey Notch" heard on the chip
  bool woke = wakeHeard();
  int reacted = -1;          // the face + chime already happened (chatReact's answer)
  if (woke) {
    float lvl = prerollLevelDb(), sc = wakeLastScore;
    bool over = voiceOn();
    int heardAt = audio::histPos;
    const char* why = lvl < wakeMinDb && !over ? "too quiet / far away (TV?)"
                    : over && !bargeIn ? "Notch is speaking"
                    : recording && !over ? "already recording"
                    : !connected ? "not connected to the server"
                    : !(mode == CMD || mode == LIVE) ? "wrong mode (needs c or h)" : nullptr;
    // react first (that's what you notice), then the slower bits: where the voice came from, telling the server
    if (!why && !micMuted) {
      if (recording) { cutSpeech(); screen::wakeFace(); playChime(); }   // already in a chat: stop talking and listen
      else reacted = chatReact();
    }
    float ang = audio::direction(heardAt);
    if (!isfinite(ang)) ang = -1;
    Serial.printf("[wake] sure %.2f, loudness %.0f dB, from %.0f deg: %s\n", sc, lvl, ang, why ? why : over ? "cutting in" : "waking up");
    if (connected) {
      char m[220];
      snprintf(m, sizeof(m), "{\"type\":\"wake\",\"score\":%.2f,\"db\":%.0f,\"min_db\":%.0f,\"result\":\"%s\",\"doa\":%.0f,\"barge_in\":%s}",
               sc, lvl, wakeMinDb, why ? why : "ok", ang, over ? "true" : "false");
      ws->sendTXT(m);
    }
    if (why) woke = false;
    else {
      screen::poke();
      if (!(vision::seen && millis() - vision::lastSeenMs < 1000) && ang >= 0)
        motion::attend(motion::S_SOUND, soundYaw(ang), 5, 2500);
    }
  }
  static uint32_t lastScoreMs = 0;
  if (wakeStream && connected && millis() - lastScoreMs > 250) {
    lastScoreMs = millis();
    char m[160];
    snprintf(m, sizeof(m), "{\"type\":\"wake_score\",\"score\":%.2f,\"db\":%.0f,\"th\":%.2f,\"listening\":%s}",
             wakePeak, prerollLevelDb(5), wakeThreshold, (!recording && !speaking && wakeOn) ? "true" : "false");
    wakePeak = 0;
    ws->sendTXT(m);
  }
  // safety net: "speaking" but nothing played for a while (a lost audio_end)
  if (speaking && !audio::voiceBusy() && millis() - lastAudioMs > 4000) { speaking = false; Serial.println("[speaker] no end-of-speech signal - assuming it finished"); }
  if (woke) alarmStop("Hey Notch");
  alarmTick();
  if (woke) {
    Serial.println("Heard \"Hey Notch\"");
    if (reacted >= 0) startChat(true, reacted);           // (in a chat already it just stopped talking, above)
  }

  // BOOT button
  static bool lastPressed = false; static uint32_t lastEdge = 0;
  bool pressed = digitalRead(PIN_BUTTON) == LOW;
  bool tapped = pressed && !lastPressed && millis() - lastEdge > 300;
  if (pressed != lastPressed) lastEdge = millis();
  lastPressed = pressed;
  if (tapped) { screen::poke(); lastHuman = millis(); }
  if (alarmOn && tapped) { alarmStop("button"); return; }

  // microphone audio: 32 ms blocks from the mic task (echo-cancelled, both mics)
  static int16_t pcm[512];
  bool gotAudio = false;
  while (audio::micStream && xStreamBufferReceive(audio::micStream, pcm, audio::blk * 2, gotAudio ? 0 : pdMS_TO_TICKS(5)) == (size_t)audio::blk * 2) {
    gotAudio = true;
    int n = audio::blk;
    if (micMuted) continue;
    // deaf while Notch talks (and its room echo just after), unless duplex: then the echo-cancelled mic goes out
    bool spk = speaking || audio::busy();
    bool echo = !duplex && (spk || millis() - audio::lastSoundMs < (uint32_t)echoTailMs + 100 || millis() - speakEndMs < echoTail);
    if (millis() - bargeAt < 2500 && !spk) echo = false;   // just talked over it: the echo canceller handles the tail
    // talking over Notch: it stops, and your words so far go to the server
    if (spk && recording && mode == LIVE && talkOverOn && audio::aecOn && !duplex && voiceOn()) {
      if (talkover::feed(pcm, n)) {
        Serial.println("[talk-over] you talked over Notch: it stops and listens");
        cutSpeech();
        bargeAt = millis();
        screen::poke();
        talkover::sendLast(900, [](const int16_t* p, int m) { ws->sendBIN((uint8_t*)p, m * sizeof(int16_t)); });
        talkover::reset();
        continue;                           // this block was in what just went out
      }
    } else talkover::reset();
    if (recording) {
      for (int i = 0; i < n; i++) if (abs(pcm[i]) > peak) peak = abs(pcm[i]);
      if (echo) memset(pcm, 0, n * sizeof(int16_t));
      ws->sendBIN((uint8_t*)pcm, n * sizeof(int16_t));
    } else if (!echo) prerollAdd(pcm, n);
    // listen for "Hey Notch": when quiet, and also over Notch's own voice when echo cancellation lets it (barge-in)
    bool canWake = !micMuted && (mode == CMD || mode == LIVE) && (!recording || spk);
    wakeStrict = spk;                     // over its own voice: be surer (it often says "Notch" itself)
    if (canWake && (!echo || (bargeIn && audio::aecOn && spk))) wakeFeed(pcm, n);
  }

  if (micMuted) { if (tapped) setMuted(false, true); return; }

  if (mode == LIVE && recording && tapped) {
    if (voiceOn()) { cutSpeech(); Serial.println("Interrupted."); }
    else { stopRecording(); return; }
  } else if (mode != CMD) {
    if (tapped && !recording && connected) startRecording();
    else if (recording && (tapped || millis() - recStart > MEETING_MAX_MIN * 60000UL)) { stopRecording(); return; }
  } else {
    if (pressed && !recording && connected) { if (voiceOn()) cutSpeech(); startRecording(); }
    if (recording && (!pressed || millis() - recStart > MAX_SECONDS * 1000)) { stopRecording(); return; }
  }
}
