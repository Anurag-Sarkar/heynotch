/*
  Notch - step 1: push-to-talk voice -> server -> speech-to-text (Soniox) -> text

  Hold the BOOT button on the ESP32-S3, speak, release.
  Audio streams over Wi-Fi to server.py, which sends it to speech-to-text
  and prints/returns the transcript (and Haiku's reply).

  Hardware: ESP32-S3 (N16R8) + INMP441 I2S mic
    INMP441  ->  ESP32-S3
    VDD      ->  3V3
    GND      ->  GND
    L/R      ->  GND        (left channel)
    SCK      ->  GPIO 7
    WS       ->  GPIO 9
    SD       ->  GPIO 8

  OLED eyes: 1.3" I2C OLED  VCC -> 3V3, GND -> GND, SDA -> GPIO 35, SCL -> GPIO 36  (see eyes.h)

  Speaker: MAX98357A + 4-8 ohm speaker
    VIN -> 5V, GND -> GND, BCLK -> GPIO 1, LRC -> GPIO 2, DIN -> GPIO 3

  Arduino IDE setup:
    Board: "ESP32S3 Dev Module" (esp32 core by Espressif, version 3.x)
    USB CDC On Boot: Enabled      (so Serial works over the USB-C port)
    PSRAM: Disabled (the OLED uses GPIO 35/36), Flash Size: 16MB
    Libraries: "WebSockets" by Markus Sattler, "U8g2" by oliver (Library Manager)

  Wake word ("Hey Notch", detected on this chip): see wake.h. Off until you install the
  Edge Impulse library and set WAKE_WORD 1. Then saying "Hey Notch" starts a hands-free chat
  (same as h + tap) from command or hands-free mode. Serial: k = wake word on/off, d = show scores,
  + / - = Notch louder / quieter (the same volume as the website and the apps), u = microphone off/on.
*/

#include <WiFi.h>
#include <WebSocketsClient.h>
#include <ESP_I2S.h>
#include <Preferences.h>  // remembers the volume across restarts (for the boot sound)
#include "eyes.h"       // OLED eyes (needs the "U8g2" library)
#include "wake.h"       // on-device "Hey Notch"
#include "wifi_keep.h"  // Wi-Fi that reconnects calmly
#include "led.h"        // status light on the RGB LED (GPIO 48)

// ---------- your network: in secrets.h (not in git; copy secrets.example.h to secrets.h) ----------
#include "secrets.h"     // SERVER_HOST (your Notch website), optional built-in WIFI_SSID / WIFI_PASS
#include "cloud_ca.h"    // root certificates for the website (wss://SERVER_HOST)
#include "identity.h"    // this robot's serial and its own key (signs in with it)
#include "ble_setup.h"   // set-up over Bluetooth LE from Notch Desktop / the Notch app (no Wi-Fi to join, no code)
#include "wifi_setup.h"  // "Notch-XXXXXX" set-up network: Wi-Fi from a phone
// -------------------------------------------------------------------------------------------------

#define PIN_I2S_SCK  7
#define PIN_I2S_WS   9
#define PIN_I2S_SD   8
#define PIN_BUTTON   0      // BOOT button, LOW when pressed

// Speaker: MAX98357A amp  (VIN -> 5V, GND -> GND, SD -> leave unconnected, GAIN -> leave unconnected)
#define PIN_SPK_BCLK 1
#define PIN_SPK_LRC  2
#define PIN_SPK_DIN  3
#define SPK_RATE     24000  // starting rate; follows the server's TTS_SAMPLE_RATE automatically

#define SAMPLE_RATE  16000
#define FRAME        512    // samples per chunk (~32 ms)
#define MIC_GAIN     8.0f   // loudness: raise if too quiet, lower if peak often hits 32767
#define HPF_HZ       100.0f // cut rumble below this pitch (80-200)
#define MAX_SECONDS  30     // command mode limit
#define MEETING_MAX_MIN 120 // meeting mode limit

I2SClass i2s;        // mic in
I2SClass spk;        // speaker out
bool speaking = false;
uint32_t spkRate = SPK_RATE;

void speakerBegin(uint32_t rate) {
  spk.end();
  spk.setPins(PIN_SPK_BCLK, PIN_SPK_LRC, PIN_SPK_DIN);
  if (!spk.begin(I2S_MODE_STD, rate, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_MONO))
    Serial.println("Speaker I2S init failed - check wiring");
  spkRate = rate;
}
// The connection to Notch: wss://SERVER_HOST/robot (the website, through Cloudflare). See serverSetup().
WebSocketsClient wsServer;
WebSocketsClient* ws = &wsServer;
bool linked = false;     // the connection is open (signing in / waiting to be added); `connected` = Notch is ready

int32_t raw[FRAME];
int16_t pcm[FRAME];

bool connected = false;
bool recording = false;
// Modes (type the letter + Enter in Serial Monitor):
//   c = command (hold BOOT to talk)        m = meeting (tap to start/stop)
//   w = wake-word clips: say "Hey Notch" repeatedly (tap to start; stops itself at the target)
//   n = background clips for wake-word training (tap to start/stop)
//   h = hands-free chat: tap once, then just talk. Tap while Notch speaks = interrupt it;
//       tap while it's quiet = end the chat. Ends by itself after ~20 s of silence.
enum Mode { CMD, MEETING, WAKE_POS, WAKE_NEG, LIVE };
Mode mode = CMD;
const char* MODE_NAMES[] = {"command", "meeting", "wake_pos", "wake_neg", "live"};
bool wakeSession = false;           // this chat was started by "Hey Notch"
Mode modeBeforeWake = CMD;
volatile bool serverStop = false;
uint32_t speakEndMs = 0;            // when Notch last stopped talking
volatile uint32_t playUntilMs = 0;  // when the speaker will ACTUALLY go quiet (sound still queued in the chip)
uint32_t lastAudioMs = 0;           // when the last bit of Notch's voice arrived
#define ECHO_TAIL_MS 350            // room echo after the speaker goes quiet: don't send that either
#define CHIME_MUTES_MIC 1           // 1 = the mic is deaf during the "I'm listening" beep, so it isn't recorded
#define CHIME_TAIL_MS   80          // ...and only this long after it (the beep has hardly any echo)
#define WAKE_CHIME   1              // little "I'm listening" sound when it hears "Hey Notch" (0 = off)
// starting values; the website's Settings page can change these live (sent by the server on connect)
uint16_t echoTail = ECHO_TAIL_MS;
bool chimeOn = WAKE_CHIME;
volatile uint16_t echoTailMs = ECHO_TAIL_MS;   // echo wait for whatever played last
#define CHIME_VOLUME 6000           // loudness of that sound (up to ~20000)

// ---- volume ----
// Notch's volume (1-10 on the website and in the apps, or "louder" / "quieter") is a loudness boost in dB on the
// server. The voice already arrives at that loudness; the sounds this chip makes itself (the chime, the alarm, the
// boot tune) follow it here. The server sends it as "volume_db" in device_config; +6 dB = the sounds as designed.
#define VOLUME_REF_DB 6.0f
Preferences prefs;
volatile float localGain = 1.0f;
float volumeDb = VOLUME_REF_DB;
// ---- robot status and microphone mute ----
// The apps show the firmware version, Wi-Fi strength and uptime (sent every 30 s), and can mute the microphone:
// muted, Notch doesn't listen for "Hey Notch" at all (privacy) and its eyes look sleepy. Pressing the button
// turns the microphone back on. The server remembers mute and sends it again in device_config.
#define FW_VERSION "2.1.0"   // 2.1: set-up over Bluetooth (Wi-Fi + account, no code); 2.x: own key, website only
const char* fwVersion() { return FW_VERSION; }
bool micMuted = false;
uint32_t statusDue = 0;
void setMuted(bool on, bool tell);
void sendStatus();
bool serverSetupMessage(const char* p);   // signing in and set-up messages (below)

void setVolumeDb(float db, bool save) {
  volumeDb = db;
  localGain = constrain(powf(10.0f, (db - VOLUME_REF_DB) / 20.0f), 0.12f, 2.5f);
  if (save && fabsf(prefs.getFloat("vol_db", 999.0f) - db) > 0.1f) prefs.putFloat("vol_db", db);
}

// Read "key": number (or true/false) out of a JSON message from the server. Returns false if it's not there.
bool jsonNum(const char* msg, const char* key, float& out) {
  char pat[40];
  snprintf(pat, sizeof(pat), "\"%s\":", key);
  const char* p = strstr(msg, pat);
  if (!p) return false;
  p += strlen(pat);
  while (*p == ' ') p++;
  if (*p == 't') { out = 1; return true; }
  if (*p == 'f') { out = 0; return true; }
  return sscanf(p, "%f", &out) == 1;
}

// Everything that goes to the speaker goes through here, so we know exactly when the sound really ends:
// the server sends speech faster than it plays, and the chip queues it. The mic stays deaf until then.
void spkOut(const uint8_t* data, size_t bytes, bool mute = true) {
  spk.write(data, bytes);
  if (!mute) return;
  uint32_t now = millis();
  if ((int32_t)(playUntilMs - now) < 0) playUntilMs = now;
  playUntilMs += (uint32_t)((uint64_t)bytes * 1000 / (spkRate * 2));
}

// Two quick rising notes, made on the chip (no waiting for the server). Played from its own task
// so the main loop keeps reading the mic and nothing you say right after "Hey Notch" is lost.
void chimeTask(void*) {
  echoTailMs = CHIME_MUTES_MIC ? CHIME_TAIL_MS : echoTail;
  const float notes[2][2] = {{880.0f, 0.07f}, {1320.0f, 0.09f}};   // pitch (Hz), length (s)
  const float rate = spkRate, fade = rate * 0.008f;                 // 8 ms fade in/out: no clicks
  static int16_t buf[256];
  float ph = 0;
  for (auto& nt : notes) {
    int total = (int)(rate * nt[1]);
    for (int i = 0; i < total; i += 256) {
      int m = min(256, total - i);
      for (int j = 0; j < m; j++) {
        int k = i + j;
        float env = fminf(1.0f, fminf((float)k, (float)(total - k)) / fade);
        buf[j] = (int16_t)(sinf(ph) * CHIME_VOLUME * localGain * env);
        ph += 2 * PI * nt[0] / rate;
        if (ph > 2 * PI) ph -= 2 * PI;
      }
      spkOut((uint8_t*)buf, m * sizeof(int16_t), CHIME_MUTES_MIC);
    }
  }
  memset(buf, 0, sizeof(buf));
  spkOut((uint8_t*)buf, sizeof(buf), CHIME_MUTES_MIC);              // flush the last bit out
  vTaskDelete(nullptr);
}

// ---- boot sound: a short rising "power on" melody, also made on the chip ----
#define BOOT_SOUND   1              // 0 = start silently
#define BOOT_VOLUME  7000
// {pitch Hz, length s, pause after s}: E5 G5 C6 ... G6
const float BOOT_NOTES[][3] = {{659.3f, 0.09f, 0.02f}, {784.0f, 0.09f, 0.02f}, {1046.5f, 0.11f, 0.05f},
                               {1568.0f, 0.35f, 0.0f}};

// plays notes with a soft "pluck" (quick attack, gentle fade) and a touch of 2nd harmonic for warmth
void playNotes(const float (*notes)[3], int count, float volume) {
  const float rate = spkRate;
  static int16_t buf[256];
  for (int n = 0; n < count; n++) {
    float f = notes[n][0], ph = 0, ph2 = 0;
    int total = (int)(rate * notes[n][1]), attack = (int)(rate * 0.005f), gap = (int)(rate * notes[n][2]);
    float tau = rate * notes[n][1] * 0.45f;
    for (int i = 0; i < total + gap; i += 256) {
      int m = min(256, total + gap - i);
      for (int j = 0; j < m; j++) {
        int k = i + j;
        float env = k >= total ? 0 : (k < attack ? (float)k / attack : expf(-(k - attack) / tau));
        if (k < total && total - k < 64) env *= (total - k) / 64.0f;     // no click at the end
        buf[j] = (int16_t)((sinf(ph) + 0.25f * sinf(ph2)) * volume * env * 0.8f);
        ph += 2 * PI * f / rate;      if (ph > 2 * PI) ph -= 2 * PI;
        ph2 += 4 * PI * f / rate;     if (ph2 > 2 * PI) ph2 -= 2 * PI;
      }
      spkOut((uint8_t*)buf, m * sizeof(int16_t));
    }
  }
  memset(buf, 0, sizeof(buf));
  spkOut((uint8_t*)buf, sizeof(buf));
}

void bootSequence() {
  ledState = LED_BOOT;                      // rainbow while waking up
  eyesMood(MOOD_SLEEPY);                    // eyes start sleepy...
  delay(500);
  if (BOOT_SOUND) playNotes(BOOT_NOTES, sizeof(BOOT_NOTES) / sizeof(BOOT_NOTES[0]), BOOT_VOLUME * localGain);
  eyesMood(MOOD_SURPRISED, 400);            // ...pop open...
  delay(450);
  eyesMood(MOOD_HAPPY, 2000);               // ...and smile
  delay(600);
  ledState = LED_OFFLINE;                   // red until Wi-Fi and the server are connected
}

// ---- timer alarm: a chime that repeats until you stop it ----
// Stops on: a tap of the button, "Hey Notch" (said in the gaps between chimes), the server/website, or after
// ALARM_MAX_MIN minutes. The gaps between chimes are long enough for the wake word to be heard.
#define ALARM_VOLUME   9000
#define ALARM_EVERY_MS 2600         // one chime, then a gap (the mic listens for "Hey Notch" in the gap)
#define ALARM_MAX_MIN  5
const float ALARM_NOTES[][3] = {{1318.5f, 0.10f, 0.05f}, {1046.5f, 0.10f, 0.05f}, {1318.5f, 0.10f, 0.05f},
                                {1568.0f, 0.22f, 0.0f}};
volatile bool alarmOn = false, alarmBusy = false;
uint32_t alarmStart = 0, alarmNext = 0;

void alarmTask(void*) {
  playNotes(ALARM_NOTES, sizeof(ALARM_NOTES) / sizeof(ALARM_NOTES[0]), ALARM_VOLUME * localGain);
  alarmBusy = false;
  vTaskDelete(nullptr);
}

void alarmStop(const char* why) {
  if (!alarmOn) return;
  alarmOn = false;
  Serial.printf("[alarm] stopped (%s)\n", why);
  eyesMood(MOOD_HAPPY, 2000);
  if (connected) ws->sendTXT("{\"type\":\"alarm_stopped\"}");
}

void alarmTick() {
  if (!alarmOn) return;
  if (millis() - alarmStart > ALARM_MAX_MIN * 60000UL) { alarmStop("timed out"); return; }
  if (speaking || recording || alarmBusy || (int32_t)(millis() - alarmNext) < 0) return;
  alarmNext = millis() + ALARM_EVERY_MS;
  alarmBusy = true;
  eyesMood(MOOD_SURPRISED, 1500);
  xTaskCreatePinnedToCore(alarmTask, "alarm", 4096, nullptr, 1, nullptr, 0);
}

void playChime() {
  if (chimeOn && !speaking) xTaskCreatePinnedToCore(chimeTask, "chime", 4096, nullptr, 1, nullptr, 0);
}   // server asked us to stop (sample target reached)
bool lastPressed = false;
uint32_t lastEdge = 0;
uint32_t recStart = 0;
int32_t peak = 0;
// 4th-order high-pass (two biquad stages), runs on every sample, even when idle
struct Biquad {
  float b0, b1, b2, a1, a2, x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  void highpass(float fc, float q) {
    float w = 2 * PI * fc / SAMPLE_RATE, c = cosf(w), al = sinf(w) / (2 * q), a0 = 1 + al;
    b0 = (1 + c) / 2 / a0; b1 = -(1 + c) / a0; b2 = b0; a1 = -2 * c / a0; a2 = (1 - al) / a0;
  }
  float run(float x) {
    float y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    return y;
  }
};
Biquad hp1, hp2;

void onWsEvent(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED:
      linked = true;                      // signing in now: Notch is "connected" once the server says ready
      connected = false;
      Serial.println("[ws] connected to the server, signing in");
      if (speaking) {             // the connection dropped mid-sentence, so "audio_end" never came
        speaking = false;
        eyesSpeaking(false);
        playUntilMs = millis();
      }
      if (recording) {            // was mid-chat when the connection dropped: the new server knows nothing of it
        recording = false;
        if (wakeSession) { wakeSession = false; mode = modeBeforeWake; }
        Serial.println("Reset: back to waiting for \"Hey Notch\"");
      }
      break;
    case WStype_DISCONNECTED:
      connected = false;
      linked = false;
      if (speaking) {             // cut off mid-sentence: don't stay stuck "speaking" (green blinking, deaf)
        speaking = false;
        eyesSpeaking(false);
        playUntilMs = millis();
        Serial.println("[ws] dropped while speaking - reset");
      }
      Serial.println("[ws] disconnected, retrying...");
      break;
    case WStype_BIN:
      // Notch's voice: raw 16-bit PCM straight to the speaker
      if (speaking) { spkOut(payload, length); lastAudioMs = millis(); }
      break;
    case WStype_TEXT:
      if (serverSetupMessage((const char*)payload)) break;     // signing in, set-up, latency
      // server sends JSON: transcript / reply / notify / samples / stop / audio_start / audio_end / error
      if (strstr((char*)payload, "\"type\":\"audio_start\"")) {
        const char* r = strstr((char*)payload, "\"sample_rate\"");
        unsigned rate = 0;
        if (r && sscanf(r, "\"sample_rate\": %u", &rate) == 1 && rate && rate != spkRate) {
          Serial.printf("Speaker rate -> %u Hz\n", rate);
          speakerBegin(rate);                  // match whatever the server sends
        }
        echoTailMs = echoTail;
        lastAudioMs = millis();             // start the "no sound for a while" safety clock fresh
        speaking = true; eyesSpeaking(true); break;
      }
      if (strstr((char*)payload, "\"type\":\"audio_end\"")) {
        speaking = false;
        speakEndMs = millis();
        eyesSpeaking(false);
        static uint8_t silence[1024] = {0};
        spkOut(silence, sizeof(silence));      // flush so the last word isn't cut off
        break;
      }
      if (strstr((char*)payload, "\"type\":\"alarm\"")) {     // a timer went off: ring until stopped
        if (strstr((char*)payload, "true")) {
          alarmOn = true; alarmStart = millis(); alarmNext = millis();
          Serial.println("[alarm] ringing - tap the button or say \"Hey Notch\" to stop");
        } else alarmStop("server");
        break;
      }
      if (strstr((char*)payload, "\"device_config\"")) {   // settings from the website
        const char* p = (const char*)payload;
        float v;
        if (jsonNum(p, "wake_threshold", v)) wakeThreshold = v;
        if (jsonNum(p, "wake_sure", v)) wakeSure = v;
        if (jsonNum(p, "wake_hits", v)) wakeHits = (int)v;
        if (jsonNum(p, "wake_min_db", v)) wakeMinDb = v;
        if (jsonNum(p, "wake_preroll", v)) wakePreroll = v != 0;
        if (jsonNum(p, "chime", v)) chimeOn = v != 0;
        if (jsonNum(p, "echo_tail_ms", v)) echoTail = echoTailMs = (uint16_t)v;
        if (jsonNum(p, "volume_db", v)) setVolumeDb(v, true);
        if (jsonNum(p, "muted", v) && (v != 0) != micMuted) setMuted(v != 0, false);
        Serial.printf("[settings] wake %.2f x%d (instant %.2f), min %.0f dB, preroll %d, beep %d, echo %u ms, "
                      "volume %+.0f dB\n", wakeThreshold, wakeHits, wakeSure, wakeMinDb, wakePreroll, chimeOn,
                      echoTail, volumeDb);
        break;
      }
      if (strstr((char*)payload, "wake_debug")) {   // website's Wake tab opened / closed
        wakeStream = strstr((char*)payload, "true") != nullptr;
        Serial.printf("[wake] live scores to the website: %s\n", wakeStream ? "on" : "off");
        break;
      }
      Serial.printf("[server] %.*s\n", (int)length, (char*)payload);
      {  // show the emotion Haiku picked: ..."emotion": "happy"...
        const char* e = strstr((char*)payload, "\"emotion\"");
        char name[16] = {0};
        if (e && sscanf(e, "\"emotion\": \"%15[a-z]\"", name) == 1) eyesMoodByName(name, 5000);
        else if (e && sscanf(e, "\"emotion\":\"%15[a-z]\"", name) == 1) eyesMoodByName(name, 5000);
        else if (strstr((char*)payload, "\"type\":\"error\"")) eyesMood(MOOD_SAD, 2500);
      }
      if (strstr((char*)payload, "\"type\":\"stop\"")) serverStop = true;
      if (strstr((char*)payload, "\"type\":\"mute\"")) {
        setMuted(strstr((char*)payload, "true") != nullptr, false);
        break;
      }
      if (strstr((char*)payload, "\"type\":\"restart\"")) {
        Serial.println("[server] restart");
        delay(300);
        ESP.restart();
      }
      break;
    default:
      break;
  }
}

void startRecording() {
  char msg[112];
  snprintf(msg, sizeof(msg), "{\"type\":\"start\",\"mode\":\"%s\"%s}", MODE_NAMES[mode],
           !wakeSession ? "" : wakePreroll ? ",\"wake\":true,\"preroll\":true" : ",\"wake\":true,\"preroll\":false");
  ws->sendTXT(msg);
  recording = true;
  recStart = millis();
  peak = 0;
  if (mode == CMD) { Serial.println("Listening..."); eyesMood(MOOD_LISTENING); }
  else if (mode == LIVE) { Serial.println("Hands-free chat: just talk. Tap = interrupt / end."); eyesMood(MOOD_LISTENING, 3000); }
  else if (mode == WAKE_POS) Serial.println("Say \"Hey Notch\", pause ~1 s, repeat. Vary distance and tone.");
  else if (mode == WAKE_NEG) Serial.println("Recording background sound. Talk, play TV, type - just don't say the wake word.");
  else Serial.println("Meeting recording started (tap BOOT again to stop)");
}

void stopRecording() {
  recording = false;
  if (wakeSession) { wakeSession = false; mode = modeBeforeWake; }   // back to what you were in
  eyesMood(mode == CMD ? MOOD_THINKING : MOOD_NEUTRAL, mode == CMD ? 8000 : 0);
  ws->sendTXT("{\"type\":\"end\"}");
  Serial.printf(mode == CMD ? "Sent %.1f s of audio (peak level %ld). Waiting for text...\n"
                            : "Stopped after %.1f s (peak %ld).\n",
                (millis() - recStart) / 1000.0, (long)peak);
}

void sendStatus() {
  char m[220];
  snprintf(m, sizeof(m), "{\"type\":\"status\",\"fw\":\"%s\",\"rssi\":%d,\"uptime\":%lu,\"heap\":%u,\"muted\":%s,\"ip\":\"%s\"}",
           FW_VERSION, (int)WiFi.RSSI(), (unsigned long)(millis() / 1000), (unsigned)ESP.getFreeHeap(),
           micMuted ? "true" : "false", WiFi.localIP().toString().c_str());
  ws->sendTXT(m);
}

void setMuted(bool on, bool tell) {
  micMuted = on;
  if (on && recording) stopRecording();          // mid-chat: end it, nothing more goes out
  eyesMood(on ? MOOD_SLEEPY : MOOD_HAPPY, on ? 0 : 1500);
  Serial.println(on ? "Microphone OFF (muted from the app)" : "Microphone ON");
  if (tell && connected) ws->sendTXT(on ? "{\"type\":\"muted\",\"on\":true}" : "{\"type\":\"muted\",\"on\":false}");
  statusDue = 0;
}

// ---------- the server connection: the website, signed in with this robot's own key ----------
// 1. wss://SERVER_HOST/robot (certificate checked against cloud_ca.h)
// 2. the server sends a random challenge; the robot signs it (identity.h) and sends serial + public key + signature
// 3. not sold yet: the screen says so. Sold but not added to an account yet: the screen shows a 6-digit code to type in
//    the Notch app. Added: "ready", and it works as usual.
void serverSetup() {
  if (!SERVER_HOST[0]) { Serial.println("[ws] SERVER_HOST is empty in secrets.h: nowhere to connect"); return; }
  configTime(0, 0, "time.cloudflare.com", "pool.ntp.org");   // the certificate check needs today's date
  wsServer.beginSslWithCA(SERVER_HOST, 443, "/robot", CLOUD_CA);
  wsServer.onEvent(onWsEvent);
  wsServer.setReconnectInterval(5000);
  // Keep-alive: ping every 15 s; two unanswered (6 s each) = the link died silently: drop it and reconnect
  wsServer.enableHeartbeat(15000, 6000, 2);
  Serial.printf("[ws] connecting to wss://%s/robot as %s\n", SERVER_HOST, robotSerial);
}

// "key": "value" out of a JSON message (value without quotes). False if it's not there.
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

// The account ticket from Bluetooth set-up is used once: forget it after the server answered the sign-in.
void claimTicketUsed() {
  if (prefs.isKey("claim_tk")) prefs.remove("claim_tk");
}

// Bluetooth while online and not in an account yet ("claim" mode, see ble_setup.h): the app sends the ticket.
uint32_t bleOffAt = 0;
void bleClaimPoll() {
  if (bleOffAt && (int32_t)(millis() - bleOffAt) >= 0) { bleOffAt = 0; bleSetupEnd(); }
  char cmd[600];
  if (!bleOn || !bleSetupTake(cmd, sizeof(cmd))) return;
  String t;
  if (strstr(cmd, "\"scan\"")) {
    bleSetupStatus("scanning");
    bleSetupNetworks(WiFi.scanNetworks());
    bleSetupStatus("scanned");
    return;
  }
  if (!bleJsonField(cmd, "t", t) || !t.length() || t.length() > 64) { bleSetupStatus("failed", "No account ticket: sign in to the app first."); return; }
  for (size_t i = 0; i < t.length(); i++) {
    char ch = t[i];
    if (!isalnum((unsigned char)ch) && ch != '-' && ch != '_') { bleSetupStatus("failed", "That ticket isn't valid."); return; }
  }
  if (!linked) { bleSetupStatus("failed", "I'm not connected to Notch right now. Try again in a moment."); return; }
  String m = String("{\"type\":\"ticket\",\"ticket\":\"") + t + "\"}";
  ws->sendTXT(m.c_str());
  bleSetupStatus("claiming");
}

// Messages about signing in and set-up. True = handled.
bool serverSetupMessage(const char* p) {
  char v[80];
  if (strstr(p, "\"type\": \"challenge\"") || strstr(p, "\"type\":\"challenge\"")) {
    if (!jsonStr(p, "nonce", v, sizeof(v))) return true;
    char text[120], sig[160], msg[560];
    snprintf(text, sizeof(text), "%s:%s", v, robotSerial);
    if (!identitySign(text, sig, sizeof(sig))) { Serial.println("[id] couldn't sign"); return true; }
    String ticket = prefs.isKey("claim_tk") ? prefs.getString("claim_tk", "") : String();   // from Bluetooth set-up
    snprintf(msg, sizeof(msg), "{\"type\":\"auth\",\"serial\":\"%s\",\"pubkey\":\"%s\",\"sig\":\"%s\",\"fw\":\"%s\",\"ticket\":\"%s\"}",
             robotSerial, robotPubB64, sig, FW_VERSION, ticket.c_str());
    ws->sendTXT(msg);
    if (ticket.length()) Serial.println("[setup] handing the server the account ticket from Bluetooth set-up");
    return true;
  }
  if (strstr(p, "\"type\": \"rtt\"") || strstr(p, "\"type\":\"rtt\"")) {     // latency check: send it straight back
    const char* t = strstr(p, "\"t\"");
    float tv;
    if (t && jsonNum(p, "t", tv)) {
      char m[64];
      snprintf(m, sizeof(m), "{\"type\":\"rtt\",\"t\":%.1f}", tv);
      ws->sendTXT(m);
    }
    return true;
  }
  if (strstr(p, "\"type\": \"claim\"") || strstr(p, "\"type\":\"claim\"")) {
    claimTicketUsed();
    bleSetupBegin(robotSerial, "claim", WiFi.SSID().c_str());    // Notch Desktop can add it without the code
    if (jsonStr(p, "code", v, sizeof(v)) && strlen(v) == 6) {
      char shown[10];
      snprintf(shown, sizeof(shown), "%.3s %.3s", v, v + 3);
      eyesText("Add me in the app", shown, robotSerial);
      Serial.printf("[setup] in the Notch app: Settings > Add your Notch > code %s\n", v);
    }
    return true;
  }
  if (strstr(p, "\"type\": \"setup\"") || strstr(p, "\"type\":\"setup\"")) {
    claimTicketUsed();
    jsonStr(p, "state", v, sizeof(v));
    if (!strcmp(v, "pending")) bleSetupBegin(robotSerial, "claim", WiFi.SSID().c_str());
    if (!strcmp(v, "pending")) { eyesText("Not activated yet", robotSerial, "waiting for Notch"); Serial.println("[setup] this robot isn't activated on the server yet"); }
    else if (!strcmp(v, "blocked")) { eyesText("This Notch is", "blocked", robotSerial); Serial.println("[setup] blocked by the server"); }
    else if (!strcmp(v, "no_brain")) { eyesText("Added to your account", "Almost", "Notch isn't ready yet"); }
    return true;
  }
  if (strstr(p, "\"type\": \"ready\"") || strstr(p, "\"type\":\"ready\"")) {
    claimTicketUsed();
    if (bleOn) { bleSetupStatus("claimed"); bleOffAt = millis() + 1500; }   // tell the app, then free the memory
    eyesTextOff();
    eyesMood(MOOD_HAPPY, 2500);
    connected = true;
    statusDue = 0;                      // tell the server our status straight away
    Serial.println("[ws] signed in: ready");
    return true;
  }
  return false;
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  pinMode(PIN_BUTTON, INPUT_PULLUP);

  // Mic
  hp1.highpass(HPF_HZ, 0.5412f);   // Butterworth Q values for 4th order
  hp2.highpass(HPF_HZ, 1.3066f);
  i2s.setPins(PIN_I2S_SCK, PIN_I2S_WS, -1, PIN_I2S_SD);
  if (!i2s.begin(I2S_MODE_STD, SAMPLE_RATE, I2S_DATA_BIT_WIDTH_32BIT,
                 I2S_SLOT_MODE_MONO, I2S_STD_SLOT_LEFT)) {
    Serial.println("I2S init failed - check wiring");
    while (true) delay(1000);
  }

  // Status light: blue breathing = waiting, green = listening, green breathing = speaking, red = offline
  ledBegin();

  // Eyes
  eyesBegin();

  // Speaker
  speakerBegin(SPK_RATE);

  // Hello: rainbow light, eyes wake up, little start-up tune
  prefs.begin("notch", false);
  setVolumeDb(prefs.getFloat("vol_db", VOLUME_REF_DB), false);   // last volume the server sent
  bootSequence();

  // Wake word
  wakeBegin();

  // Wi-Fi: calm retries with pauses (see wifi_keep.h), wait here for the first connection
  identityBegin();                  // serial + this robot's own key (made once, on the first start)
  if (!wifiChooseNetwork()) wifiSetupPortal(robotSerial);   // no Wi-Fi known: set it up from a phone
  wifiBegin();
  uint32_t wifiStart = millis();
  while (!wifiKeep()) {
    delay(50);
    if (millis() - wifiStart > 60000) {   // a minute and still no Wi-Fi: moved house? new router? set it up again
      Serial.println("[wifi] can't join the saved Wi-Fi: opening the set-up network");
      wifiSetupPortal(robotSerial);
    }
  }

  // Server
  serverSetup();

  Serial.println("Hold BOOT and speak, release to send.");
  Serial.println("Modes: c = command, h = hands-free chat, m = meeting, w = wake-word clips, n = background clips");
  Serial.println("Type e + Enter to toggle the eyes demo. k = wake word on/off, d = wake scores.");
}

void loop() {
  wifiKeep();                       // reconnects by itself, with pauses, if Wi-Fi drops
  bleClaimPoll();                   // Bluetooth set-up while not in an account yet (see ble_setup.h)
  ledState = !connected ? LED_OFFLINE : speaking ? LED_SPEAK : recording ? LED_LISTEN : LED_IDLE;
  ws->loop();
  if (connected && (int32_t)(millis() - statusDue) >= 0) { sendStatus(); statusDue = millis() + 30000; }

  // mode letters from the Serial Monitor
  while (Serial.available()) {
    char c = tolower(Serial.read());
    if (c == 'e') { static bool demo = false; demo = !demo; eyesDemo(demo);
                    Serial.println(demo ? "Eyes demo ON (cycles every mood)" : "Eyes demo OFF"); continue; }
    if (c == 'r') { Serial.println("Forgetting the Wi-Fi: opening the set-up network"); wifiForget(); wifiSetupPortal(robotSerial); }
    if (c == 'k') { wakeOn = !wakeOn; Serial.println(wakeOn ? "Wake word ON" : "Wake word OFF"); continue; }
    if (c == 'u') { setMuted(!micMuted, true); continue; }
    if (c == '+' || c == '=' || c == '-') {       // volume: the server changes it (and says a few words at it)
      if (!connected) { Serial.println("Volume: not connected to the server"); continue; }
      ws->sendTXT(c == '-' ? "{\"type\":\"volume\",\"step\":-1,\"test\":true}"
                          : "{\"type\":\"volume\",\"step\":1,\"test\":true}");
      Serial.println(c == '-' ? "Volume: quieter" : "Volume: louder");
      continue;
    }
    if (c == 'd') {
      if (!WAKE_WORD) { Serial.println("Wake word is off: set WAKE_WORD 1 in wake.h and upload again"); continue; }
      wakeDebug = !wakeDebug; Serial.println(wakeDebug ? "Showing wake scores" : "Wake scores hidden"); continue; }
    if (recording || !strchr("cmwnh", c)) continue;
    mode = c == 'm' ? MEETING : c == 'w' ? WAKE_POS : c == 'n' ? WAKE_NEG : c == 'h' ? LIVE : CMD;
    Serial.printf("Mode: %s %s\n", MODE_NAMES[mode],
                  mode == CMD ? "(hold BOOT to talk)" : "(tap BOOT to start, tap again to stop)");
  }

  if (serverStop) {               // sample target reached
    serverStop = false;
    if (recording) stopRecording();
    if (WAKE_WORD) Serial.println("Waiting for \"Hey Notch\"...");
  }

  // "Hey Notch" heard on the chip: start a hands-free chat, with the 1.5 s before it
  bool woke = wakeHeard();
  if (woke) {
    // tell Serial and the website (Wake tab) how sure and how loud it was, and whether we act on it
    float lvl = prerollLevelDb(), sc = wakeLastScore;
    const char* why = lvl < wakeMinDb ? "too quiet / far away (TV?)" : recording ? "already recording"
                    : speaking ? "Notch is speaking" : !connected ? "not connected to the server"
                    : !(mode == CMD || mode == LIVE) ? "wrong mode (needs c or h)" : nullptr;
    Serial.printf("[wake] sure %.2f, loudness %.0f dB (min %.0f): %s\n", sc, lvl, wakeMinDb, why ? why : "waking up");
    if (connected) {
      char m[192];
      snprintf(m, sizeof(m), "{\"type\":\"wake\",\"score\":%.2f,\"db\":%.0f,\"min_db\":%.0f,\"result\":\"%s\"}",
               sc, lvl, wakeMinDb, why ? why : "ok");
      ws->sendTXT(m);
    }
    if (why) woke = false;
  }
  // live scores for the website's Wake tab (only while that page is open)
  static uint32_t lastScoreMs = 0;
  if (wakeStream && connected && millis() - lastScoreMs > 250) {
    lastScoreMs = millis();
    char m[160];
    snprintf(m, sizeof(m), "{\"type\":\"wake_score\",\"score\":%.2f,\"db\":%.0f,\"th\":%.2f,\"listening\":%s}",
             wakePeak, prerollLevelDb(5), wakeThreshold, (!recording && !speaking && wakeOn) ? "true" : "false");
    wakePeak = 0;
    ws->sendTXT(m);
  }
  // safety net: "speaking" but no sound for a while after the last word played (a lost "audio_end")
  if (speaking && (int32_t)(millis() - playUntilMs) > 4000 && millis() - lastAudioMs > 4000) {
    speaking = false;
    eyesSpeaking(false);
    Serial.println("[speaker] no end-of-speech signal - assuming it finished");
  }
  if (woke) alarmStop("Hey Notch");      // saying the wake word stops a ringing timer (and starts listening)
  alarmTick();
  if (woke) {
    Serial.println("Heard \"Hey Notch\"");
    modeBeforeWake = mode;
    mode = LIVE;
    wakeSession = true;
    startRecording();
    if (wakePreroll) prerollSend([](const int16_t* p, int n) { ws->sendBIN((uint8_t*)p, n * sizeof(int16_t)); });
    else { prerollPos = 0; prerollFull = false; }   // drop it: only what you say after the beep counts
    playChime();                          // "I'm listening" - talk after this
  }

  bool pressed = digitalRead(PIN_BUTTON) == LOW;
  bool tapped = pressed && !lastPressed && millis() - lastEdge > 300;  // debounced press
  if (pressed != lastPressed) lastEdge = millis();
  lastPressed = pressed;
  if (alarmOn && tapped) { alarmStop("button"); return; }
  if (micMuted) {                         // muted: never record; a press just turns the microphone back on
    if (tapped) setMuted(false, true);
    delay(10);                            // (the mic isn't read while muted, so don't spin)
    return;
  }

  if (mode == LIVE && recording && tapped) {
    if (speaking) {                       // tap while Notch talks: cut it off
      speaking = false;
      eyesSpeaking(false);
      playUntilMs = millis();             // stop waiting for the rest of the reply to play
      ws->sendTXT("{\"type\":\"interrupt\"}");
      Serial.println("Interrupted.");
    } else {
      stopRecording();                    // tap while quiet: end the chat
      return;
    }
  } else if (mode != CMD) {
    if (tapped && !recording && connected) startRecording();
    else if (recording && (tapped || millis() - recStart > MEETING_MAX_MIN * 60000UL)) {
      stopRecording();
      return;
    }
  } else {
    if (pressed && !recording && connected) {
      if (speaking) {                     // pressing to talk while Notch talks: cut it off first
        speaking = false;
        eyesSpeaking(false);
        speakEndMs = millis();
        playUntilMs = millis();
        ws->sendTXT("{\"type\":\"interrupt\"}");
      }
      startRecording();
    }
    if (recording && (!pressed || millis() - recStart > MAX_SECONDS * 1000)) {
      stopRecording();
      return;
    }
  }

  // Always read and filter the mic (keeps the filter settled, so recordings start clean)
  size_t got = i2s.readBytes((char*)raw, sizeof(raw));
  int n = got / sizeof(int32_t);
  for (int i = 0; i < n; i++) {
    float x = (float)(raw[i] >> 8);           // 24-bit sample
    float y = hp2.run(hp1.run(x));            // remove offset + rumble
    int32_t s = (int32_t)(y * (MIC_GAIN / 256.0f));
    if (s > 32767) s = 32767;
    if (s < -32768) s = -32768;
    pcm[i] = (int16_t)s;
    if (recording && abs(s) > peak) peak = abs(s);
  }
  // Half-duplex: while Notch is talking (and just after), the mic mostly hears Notch itself.
  // Send silence instead, so it never answers its own voice or stores it as your next question.
  // deaf while Notch talks, until its last word has really left the speaker, plus the room echo after it
  bool echo = speaking || (int32_t)(millis() - playUntilMs) < (int32_t)echoTailMs
                       || millis() - speakEndMs < echoTail;
  if (recording) {
    if (echo) memset(pcm, 0, n * sizeof(int16_t));
    ws->sendBIN((uint8_t*)pcm, n * sizeof(int16_t));
  } else if (!echo) {
    prerollAdd(pcm, n);                                        // remember the last 1.5 s
    if (!speaking && !micMuted && (mode == CMD || mode == LIVE)) wakeFeed(pcm, n);   // listen for "Hey Notch"
  }
}
