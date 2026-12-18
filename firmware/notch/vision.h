/*
  vision.h - Notch's camera: a Seeed Grove Vision AI V2 running a person-detection model, over UART.

  The module does the seeing itself (its own AI chip); this side only asks "what do you see?" a few times a second
  (AT+INVOKE=1,0,1 -> boxes) and, when a photo is wanted, once with the picture (AT+INVOKE=1,0,0 -> boxes + JPEG).
  Protocol: commands "AT+...\r\n", answers are JSON between "\r" and "\n": {"type":0|1,"name":"INVOKE","code":0,"data":{...}}
  with data.boxes = [[x, y, w, h, score, target], ...] (x, y = centre, in the image's pixels; score 0-100).

  What it gives the robot:
    - where the person is (an angle left/right and up/down from the camera's middle), for the eyes and head
    - presence: "arrived" (someone sat down and stayed a moment) and "left" (nobody for a while), with how long they
      were away; the sketch tells the server, which decides what to say (morning brief, welcome back, good night)
    - photos as base64 JPEG: on arrival, now and then while you're there (so the server can see how you're doing),
      and whenever the server asks
  Nothing is decided here about WHO it is: the server does that with the photo.

  Wiring (Grove Vision AI V2's XIAO-style pins): 3V3 -> 3V3, GND -> GND, its TX and RX -> header GPIO 44 and 43.
  Which wire goes where doesn't matter: it tries both ways round at start-up (921600 baud).
  Serial: `cam` (status), `cam on|off`, `cam fov <deg>`, `cam flip x|y`, `cam score <0-100>`, `cam away <s>`,
          `cam checkin <min>` (0 = never), `cam follow off|spells|always`, `cam head on|off` (camera turns with the head),
          `cam res 240|480|640` (photo size; bigger = clearer photos, slower), `cam photo`, `cam show` (print every result),
          `cam AT+...` (send any command to the module and print the answer).
*/
#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include "board.h"
#include "motion.h"          // where the head pointed when each picture was taken

namespace vision {

HardwareSerial& port = Serial1;
const uint32_t BAUD = 921600;
Preferences prefs;

// ---- settings (saved in "notchcam") ----
bool on = true;
float fov = 62;                 // camera's field of view across the picture (degrees)
bool flipX = false, flipY = false;
int minScore = 55;              // 0..100
int targetClass = 0;            // the model's class for "person"
int awayS = 90;                 // nobody seen this long = left
int arriveMs = 2500;            // seen this long without a break = arrived (sat down, not walking past)
int checkinMin = 30;            // a photo every ~this many minutes while you're there (0 = never)
int follow = 1;                 // 0 = only glances, 1 = follows in spells, 2 = always follows
bool onHead = true;             // the camera turns with the head (on the pan/tilt) rather than sitting on the base
int sensorOpt = -1;             // picture size asked for at start-up: -1 = leave the module's, 0 = 240x240, 1 = 480x480, 2 = 640x480

// ---- state (read by the sketch) ----
volatile bool found = false;
volatile bool seen = false;               // a person in the latest picture
volatile float personYaw = 0, personPitch = 0, personSize = 0;   // degrees from the camera's middle; size 0..1
// where the person is relative to the BODY (degrees; + = towards the viewer's right / up): the camera angle plus where
// the head pointed when that picture was taken (if the camera rides on the head). Use these to aim the head.
volatile float personAbsYaw = 0, personAbsPitch = 0;
float shotYaw = 0, shotPitch = 0;
volatile uint32_t lastSeenMs = 0;
volatile bool present = false;
volatile uint32_t presentSince = 0;
uint32_t leftAt = 0;                      // when the last person left (0 = nobody since start-up)
volatile float fps = 0;
bool showAll = false;
int imgW = 240, imgH = 240;

// events for the sketch
enum EvKind : uint8_t { EV_ARRIVED, EV_LEFT, EV_PHOTO, EV_PHOTO_FAIL };
struct Ev { EvKind k; int32_t a; int32_t b; char reason[16]; char id[40]; };
QueueHandle_t evQ;

// a finished photo, for the sketch to send: owned by the sketch until it calls photoDone()
char* photoB64 = nullptr; volatile size_t photoLen = 0; volatile bool photoBusy = false;
char photoReason[16] = "", photoId[40] = "";
volatile bool photoWanted = false;
char wantReason[16] = "", wantId[40] = "";
uint32_t nextCheckin = 0;

// raw command from the Serial Monitor
char rawCmd[200] = ""; volatile bool rawPending = false; bool echoRaw = false;
int photoTries = 0;

// ---- receiving: JSON objects between "\r" and "\n", collected by counting braces ----
const size_t BUF = 200 * 1024;          // a 640x480 JPEG in base64 fits
char* buf = nullptr; size_t blen = 0; int depth = 0; bool inStr = false, esc = false, collecting = false;
bool overflow = false;

void loadPrefs() {
  prefs.begin("notchcam", true);
  on = prefs.getBool("on", on); fov = prefs.getFloat("fov", fov); flipX = prefs.getBool("fx", flipX); flipY = prefs.getBool("fy", flipY);
  minScore = prefs.getInt("sc", minScore); targetClass = prefs.getInt("tc", targetClass); awayS = prefs.getInt("aw", awayS);
  arriveMs = prefs.getInt("ar", arriveMs); checkinMin = prefs.getInt("ci", checkinMin); follow = prefs.getInt("fo", follow);
  onHead = prefs.getBool("oh", onHead); sensorOpt = prefs.getInt("so", sensorOpt);
  prefs.end();
}
void savePrefs() {
  prefs.begin("notchcam", false);
  prefs.putBool("on", on); prefs.putFloat("fov", fov); prefs.putBool("fx", flipX); prefs.putBool("fy", flipY);
  prefs.putInt("sc", minScore); prefs.putInt("tc", targetClass); prefs.putInt("aw", awayS);
  prefs.putInt("ar", arriveMs); prefs.putInt("ci", checkinMin); prefs.putInt("fo", follow);
  prefs.putBool("oh", onHead); prefs.putInt("so", sensorOpt);
  prefs.end();
}

// "key": -> pointer just after the colon (and spaces), or nullptr
static const char* after(const char* s, const char* end, const char* key) {
  size_t kl = strlen(key);
  for (const char* p = s; p + kl + 2 < end; p++) {
    if (*p == '"' && !strncmp(p + 1, key, kl) && p[kl + 1] == '"') {
      p += kl + 2;
      while (p < end && (*p == ' ' || *p == ':')) p++;
      return p;
    }
  }
  return nullptr;
}

void atSend(const char* cmd) { port.print("AT+"); port.print(cmd); port.print("\r\n"); }

// one complete JSON message from the module
int lastType = -1; char lastName[24] = ""; int lastCode = -1;
void handle(char* j, size_t n) {
  const char* end = j + n;
  const char* p;
  lastType = (p = after(j, end, "type")) ? atoi(p) : -1;
  lastCode = (p = after(j, end, "code")) ? atoi(p) : -1;
  lastName[0] = 0;
  if ((p = after(j, end, "name")) && *p == '"') { p++; int i = 0; while (p < end && *p != '"' && i < 23) lastName[i++] = *p++; lastName[i] = 0; }
  if (echoRaw) Serial.printf("[cam] %.*s%s\n", (int)min<size_t>(n, 600), j, n > 600 ? " ..." : "");   // answer to a typed command
  // the size of the picture, if the module says it (e.g. from AT+SENSOR?: "240x240")
  if ((p = after(j, end, "resolution")) && *p == '[') { imgW = max(1, atoi(p + 1)); const char* q = strchr(p, ','); if (q) imgH = max(1, atoi(q + 1)); }
  if ((p = after(j, end, "opt_detail")) && *p == '"') { int w, h; if (sscanf(p + 1, "%dx%d", &w, &h) == 2 && w > 0 && h > 0) { imgW = w; imgH = h; } }
  if (strcmp(lastName, "INVOKE") || lastType != 1) return;

  // boxes: [[x,y,w,h,score,target],...]: keep the biggest person
  bool any = false; float bestArea = 0, bx = 0, by = 0, bw = 0, bh = 0;
  if ((p = after(j, end, "boxes")) && *p == '[') {
    p++;
    while (p < end && *p != ']') {
      while (p < end && *p != '[' && *p != ']') p++;
      if (p >= end || *p == ']') break;
      float v[6] = {0}; int k = 0; p++;
      while (p < end && *p != ']' && k < 6) { v[k++] = strtof(p, (char**)&p); while (p < end && (*p == ',' || *p == ' ')) p++; }
      while (p < end && *p != ']') p++;
      if (p < end) p++;
      if ((int)v[5] == targetClass && v[4] >= minScore && v[2] * v[3] > bestArea) { any = true; bestArea = v[2] * v[3]; bx = v[0]; by = v[1]; bw = v[2]; bh = v[3]; }
      while (p < end && (*p == ',' || *p == ' ')) p++;
    }
  }
  uint32_t now = millis();
  if (any) {
    float nx = bx / imgW - 0.5f, ny = by / imgH - 0.5f;           // -0.5 .. 0.5 from the middle
    if (flipX) nx = -nx;
    if (flipY) ny = -ny;
    // the camera faces you: its right side (image +x) is YOUR left. + yaw = towards the viewer's right, like the eyes
    personYaw = -nx * fov; personPitch = -ny * fov * imgH / imgW;
    personAbsYaw = (onHead ? shotYaw : 0) + personYaw; personAbsPitch = (onHead ? shotPitch : 0) + personPitch;
    personSize = sqrtf(bw * bh) / imgW;
    lastSeenMs = now;
  }
  seen = any;
  if (showAll) Serial.printf("[cam] %s yaw %+.0f pitch %+.0f size %.2f\n", any ? "person" : "nobody", personYaw, personPitch, personSize);

  // the picture, if this answer carries one
  if ((p = after(j, end, "image")) && *p == '"' && photoWanted && !photoBusy) {
    p++;
    const char* q = (const char*)memchr(p, '"', end - p);
    if (q && q - p > 100) {
      size_t len = q - p;
      if (!photoB64) photoB64 = (char*)ps_malloc(BUF);
      if (photoB64 && len < BUF) {
        memcpy(photoB64, p, len); photoB64[len] = 0; photoLen = len;
        strlcpy(photoReason, wantReason, sizeof(photoReason)); strlcpy(photoId, wantId, sizeof(photoId));
        photoWanted = false; photoBusy = true;
        Ev e{EV_PHOTO, (int32_t)len, 0, {0}, {0}}; strlcpy(e.reason, photoReason, 16); strlcpy(e.id, photoId, 40);
        xQueueSend(evQ, &e, 0);
      }
    }
  }
}

void resetParser() { collecting = false; depth = 0; inStr = false; esc = false; blen = 0; overflow = false; }
void feed(char c) {
  // every answer starts with "\r" and JSON never contains a raw "\r": a lost byte costs only that one answer
  if (c == '\r') { resetParser(); return; }
  if (!collecting) {
    if (c == '{') { collecting = true; blen = 0; depth = 0; inStr = false; esc = false; overflow = false; }
    else return;
  }
  if (blen < BUF - 1) buf[blen++] = c; else { resetParser(); return; }
  if (inStr) { if (esc) esc = false; else if (c == '\\') esc = true; else if (c == '"') inStr = false; return; }
  if (c == '"') inStr = true;
  else if (c == '{') depth++;
  else if (c == '}' && --depth == 0) {
    collecting = false;
    if (!overflow) { buf[blen] = 0; handle(buf, blen); }
  }
}
// read whatever arrived; true when an answer named `name` (type 0 or 1, per `type`) came within `ms`
bool waitFor(const char* name, int type, uint32_t ms) {
  uint32_t t0 = millis();
  lastName[0] = 0; lastType = -1;
  static uint8_t tmp[1024];
  while (millis() - t0 < ms) {
    int n = port.available();
    if (!n) { vTaskDelay(pdMS_TO_TICKS(2)); continue; }
    n = port.read(tmp, min(n, (int)sizeof(tmp)));
    for (int i = 0; i < n; i++) {
      feed((char)tmp[i]);
      if (!collecting && lastName[0] && !strncmp(lastName, name, strlen(name)) && (type < 0 || lastType == type)) {
        for (int k = i + 1; k < n; k++) feed((char)tmp[k]);   // keep whatever came after it
        return true;
      }
    }
  }
  return false;
}
void drain(uint32_t ms) {
  static uint8_t tmp[512];
  uint32_t t0 = millis();
  while (millis() - t0 < ms) {
    int n;
    while ((n = port.available()) > 0) { n = port.read(tmp, min(n, (int)sizeof(tmp))); for (int i = 0; i < n; i++) feed((char)tmp[i]); }
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

bool probe(int rx, int tx) {
  resetParser();
  port.end();
  port.setRxBufferSize(8192);       // internal RAM is precious (TLS needs it); read in bulk, often, at a high priority
  port.begin(BAUD, SERIAL_8N1, rx, tx);
  delay(50);
  for (int i = 0; i < 2; i++) {
    atSend("BREAK"); drain(150);
    atSend("ID?");
    if (waitFor("ID?", 0, 600)) return true;
  }
  return false;
}

void presenceTick(uint32_t now) {
  static uint32_t seenSince = 0, lastSeenTick = 0;
  if (seen) { if (!seenSince || now - lastSeenTick > 1500) seenSince = now; lastSeenTick = now; }
  if (!present && seen && seenSince && now - seenSince >= (uint32_t)arriveMs) {
    present = true; presentSince = now;
    int32_t away = leftAt ? (int32_t)((now - leftAt) / 1000) : -1;
    Ev e{EV_ARRIVED, away, 0, {0}, {0}}; xQueueSend(evQ, &e, 0);
    nextCheckin = checkinMin ? now + (uint32_t)(checkinMin * 60000.0f * random(80, 160) / 100.0f) : 0;
  }
  if (present && now - lastSeenMs > (uint32_t)awayS * 1000UL) {
    present = false; leftAt = lastSeenMs; seenSince = 0;
    Ev e{EV_LEFT, (int32_t)((lastSeenMs - presentSince) / 1000), 0, {0}, {0}}; xQueueSend(evQ, &e, 0);
  }
  if (present && checkinMin && nextCheckin && (int32_t)(now - nextCheckin) >= 0) {
    nextCheckin = now + (uint32_t)(checkinMin * 60000.0f * random(80, 160) / 100.0f);
    if (!photoWanted && !photoBusy) { strlcpy(wantReason, "checkin", 16); wantId[0] = 0; photoWanted = true; }
  }
}

void task(void*) {
  uint32_t lastTry = 0, frames = 0, fpsT = millis();
  for (;;) {
    if (!on) { found = false; seen = false; vTaskDelay(pdMS_TO_TICKS(300)); presenceTick(millis()); continue; }
    if (!found) {
      seen = false; presenceTick(millis());          // no camera: whoever was here "leaves" after the usual wait
      if (millis() - lastTry < (lastTry ? 15000 : 0)) { vTaskDelay(pdMS_TO_TICKS(200)); continue; }
      lastTry = millis();
      bool ok = probe(PIN_CAM_A, PIN_CAM_B);
      if (!ok) ok = probe(PIN_CAM_B, PIN_CAM_A);
      if (ok) {
        found = true;
        if (sensorOpt >= 0) { char c[24]; snprintf(c, sizeof(c), "SENSOR=1,1,%d", sensorOpt); atSend(c); waitFor("SENSOR", 0, 1500); }
        atSend("SENSOR?"); waitFor("SENSOR?", 0, 500);
        Serial.printf("[cam] Grove Vision AI found (picture %dx%d)\n", imgW, imgH);
      } else { static bool said = false; if (!said) Serial.println("[cam] no Grove Vision AI answering on GPIO 43/44 (will keep trying)"); said = true; }
      continue;
    }
    if (rawPending) {                           // a command typed in the Serial Monitor
      rawPending = false;
      port.print(rawCmd); port.print("\r\n");
      echoRaw = true; drain(1500); echoRaw = false;
      rawCmd[0] = 0;
    }
    bool image = photoWanted && !photoBusy;
    if (image && ++photoTries > 3) {            // asked 3 times, no picture came: say so (the server may be waiting)
      photoWanted = false; image = false; photoTries = 0;
      Serial.println("[cam] the camera sent no picture: photo skipped");
      Ev e{EV_PHOTO_FAIL, 0, 0, {0}, {0}}; strlcpy(e.reason, "no picture", 16); strlcpy(e.id, wantId, 40); xQueueSend(evQ, &e, 0);
    }
    if (!photoWanted) photoTries = 0;
    shotYaw = motion::headYaw; shotPitch = motion::headPitch;   // where the head points as this picture is taken
    atSend(image ? "INVOKE=1,0,0" : "INVOKE=1,0,1");
    uint32_t t0 = millis();
    bool got = waitFor("INVOKE", 1, image ? 4000 : 2500);
    static int misses = 0;
    if (!got) {
      seen = false;
      if (++misses >= 4) { misses = 0; found = false;
        Serial.printf("[cam] no results from the camera (last answer: %s, code %d). Is a person model flashed on it?\n", lastName[0] ? lastName : "none", lastCode); }
      presenceTick(millis());
      continue;
    }
    misses = 0;
    frames++;
    presenceTick(millis());
    if (millis() - fpsT > 5000) { fps = frames * 1000.0f / (millis() - fpsT); frames = 0; fpsT = millis(); }
    // a few pictures a second is plenty (less heat, less power); faster while someone's there
    uint32_t spent = millis() - t0, gap = present || seen ? 120 : 400;
    if (spent < gap) vTaskDelay(pdMS_TO_TICKS(gap - spent));
  }
}

// ---- for the sketch ----
// false = can't right now (no camera, or another photo the server asked for is still on its way)
bool requestPhoto(const char* reason, const char* id = "") {
  if (!found) return false;
  if ((photoWanted || photoBusy) && wantId[0]) return false;
  strlcpy(wantReason, reason, sizeof(wantReason)); strlcpy(wantId, id ? id : "", sizeof(wantId));
  photoWanted = true;
  return true;
}
void photoDone() { photoBusy = false; photoLen = 0; }

void begin() {
  loadPrefs();
  buf = (char*)ps_malloc(BUF);
  evQ = xQueueCreate(8, sizeof(Ev));
  if (!buf) { Serial.println("[cam] no PSRAM for the camera"); return; }
  xTaskCreatePinnedToCoreWithCaps(task, "cam", 6144, nullptr, 3, nullptr, 0, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);   // above the wake word: keeps the UART emptied
}

void printSettings() {
  Serial.printf("cam %s, %s | person %s (yaw %+.0f, pitch %+.0f) | present %s | %.1f pictures/s | fov %.0f, flip x %d y %d, "
                "score %d, away %d s, arrive %d ms, check-in %d min, follow %s, on the head %s\n", on ? "on" : "off", found ? "found" : "not found",
                seen ? "seen" : "not seen", personYaw, personPitch, present ? "yes" : "no", fps, fov, flipX, flipY, minScore, awayS,
                arriveMs, checkinMin, follow == 0 ? "off" : follow == 1 ? "spells" : "always", onHead ? "yes" : "no");
}

bool command(const String& c) {
  if (!c.startsWith("cam")) return false;
  String a = c.substring(3); a.trim();
  auto num = [&](const char* key, int& v, int lo, int hi) { String k = String(key) + " "; if (!a.startsWith(k)) return false;
    v = constrain(a.substring(k.length()).toInt(), lo, hi); savePrefs(); printSettings(); return true; };
  if (a == "") { printSettings(); return true; }
  if (a == "on" || a == "off") { on = a == "on"; savePrefs(); printSettings(); return true; }
  if (a.startsWith("fov ")) { fov = constrain(a.substring(4).toFloat(), 20.0f, 160.0f); savePrefs(); printSettings(); return true; }
  if (a == "flip x") { flipX = !flipX; savePrefs(); printSettings(); return true; }
  if (a == "flip y") { flipY = !flipY; savePrefs(); printSettings(); return true; }
  if (num("score", minScore, 0, 100) || num("away", awayS, 5, 3600) || num("arrive", arriveMs, 0, 30000) ||
      num("checkin", checkinMin, 0, 600) || num("class", targetClass, 0, 100)) return true;
  if (a.startsWith("follow ")) { String m = a.substring(7); follow = m == "off" ? 0 : m == "always" ? 2 : 1; savePrefs(); printSettings(); return true; }
  if (a.startsWith("res ")) { int r = a.substring(4).toInt(); sensorOpt = r == 240 ? 0 : r == 480 ? 1 : r == 640 ? 2 : -1; savePrefs();
    Serial.printf("[cam] picture size %s (used from the next start / reconnect)\n", sensorOpt < 0 ? "left as the module has it" : r == 640 ? "640x480" : r == 480 ? "480x480" : "240x240");
    found = false; return true; }
  if (a == "head on" || a == "head off") { onHead = a == "head on"; savePrefs(); printSettings(); return true; }
  if (a == "photo") { requestPhoto("asked"); Serial.println("[cam] taking a photo (sent to the server when connected)"); return true; }
  if (a == "show") { showAll = !showAll; return true; }
  if (a.startsWith("AT+") || a.startsWith("at+")) { strlcpy(rawCmd, a.c_str(), sizeof(rawCmd)); rawCmd[0] = 'A'; rawCmd[1] = 'T'; rawPending = true; return true; }
  return false;
}

}  // namespace vision
