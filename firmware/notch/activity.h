/*
  activity.h - plays activities: little scenes Notch acts out on its own (reading a book, juggling, blowing bubbles,
  playing a video game, counting sheep...). Each one is a short timeline from the activity pack (life_pack.h):
  face moods and animations, effects, head moves, small pixel-art props that pop in, move, bob and swap pictures,
  the eyes following a prop, and sounds made on the chip.

  Where the pack comes from (first that works):
    1. /life.json in the robot's flash (FATFS): the server's pack, downloaded when it changes (no reflashing)
    2. the pack built into the firmware (default_life.h, made from server/life_pack.json)
  No SD card needed: 30 activities with their props are ~40 KB.

  life.h picks one now and then when nothing's going on; anything you do (a chat, a touch, Notch talking) stops it.
  Serial: `act` (list), `act <name>` (play one now), `act stop`, `act reload`
*/
#pragma once
#include <Arduino.h>
#include <FFat.h>
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <Preferences.h>
#include <time.h>
#include "life_pack.h"
#include "default_life.h"
#include "screen.h"
#include "motion.h"
#include "audio.h"
#include "vision.h"

// a 16-bit mono WAV from flash, for audio::sound("file:/sounds/x.wav")
namespace audio {
bool wavOpen(const char* path, uint8_t** data, size_t* len, uint32_t* rate) {
  File f = FFat.open(path, "r");
  if (!f) return false;
  uint8_t h[44];
  if (f.read(h, 44) != 44 || memcmp(h, "RIFF", 4) || memcmp(h + 8, "WAVE", 4)) { f.close(); return false; }
  uint16_t ch = h[22] | h[23] << 8, bits = h[34] | h[35] << 8;
  *rate = h[24] | h[25] << 8 | h[26] << 16 | (uint32_t)h[27] << 24;
  if (ch != 1 || bits != 16) { f.close(); return false; }
  size_t n = f.size() - 44; if (n > 600000) n = 600000;           // ~18 s at 16 kHz at most
  uint8_t* d = (uint8_t*)ps_malloc(n);
  if (!d) { f.close(); return false; }
  n = f.read(d, n); f.close();
  *data = d; *len = n & ~1u;
  return true;
}
}

namespace activity {

lifepack::Pack* pack = nullptr;
const char* source = "none";
int cur = -1, nextStep = 0;
uint32_t t0 = 0, lastDone[lifepack::MAX_ACT] = {0};
int utcOffsetMin = 330;                 // for day / night (the server sends the real one in device_config)
bool tracking = false;
Preferences prefs;
void (*askServer)(const char* json) = nullptr;   // "say" steps (set by the sketch)

bool loadText(const char* src, size_t n, const char* from) {
  if (!pack) { lifepack::alloc = [](size_t s) -> void* { return ps_malloc(s); }; pack = lifepack::make(); }
  if (!pack) { Serial.println("[act] no PSRAM for the activity pack"); return false; }
  std::string err;
  if (!lifepack::parse(src, n, *pack, err)) { Serial.printf("[act] couldn't use %s: %s\n", from, err.c_str()); return false; }
  Serial.printf("[act] %d activities, %d props from %s\n", pack->nAct, pack->nProp, from);
  source = from;
  memset(lastDone, 0, sizeof(lastDone));
  return true;
}
void load() {
  cur = -1;
  if (FFat.exists("/life.json")) {
    File f = FFat.open("/life.json", "r");
    size_t n = f ? f.size() : 0;
    char* buf = n ? (char*)ps_malloc(n + 1) : nullptr;
    if (buf) { f.read((uint8_t*)buf, n); buf[n] = 0; }
    if (f) f.close();
    bool ok = buf && loadText(buf, n, "the server's pack");
    free(buf);
    if (ok) return;
  }
  loadText(DEFAULT_LIFE_JSON, strlen(DEFAULT_LIFE_JSON), "the built-in pack");
}

int localHour() {
  time_t now = time(nullptr);
  if (now < 1700000000) return -1;                      // clock not set yet
  now += utcOffsetMin * 60;
  struct tm t; gmtime_r(&now, &t);
  return t.tm_hour;
}

void stop(bool quick = false) {
  if (cur < 0) return;
  cur = -1;
  screen::propHide("*", quick ? face::Engine::IN_NONE : face::Engine::IN_POP);
  screen::propTrack("");
  tracking = false;
}

bool start(int i, uint32_t now) {
  if (!pack || i < 0 || i >= pack->nAct) return false;
  stop(true);
  cur = i; nextStep = pack->act[i].first; t0 = now; lastDone[i] = now;
  Serial.printf("[act] %s\n", pack->act[i].name);
  return true;
}
bool start(const char* name, uint32_t now) { return pack && start(pack->findAct(name), now); }
bool running() { return cur >= 0; }

// a weighted pick among those that fit right now (who's around, day or night) and aren't cooling down; -1 = none
int pick(uint32_t now, bool present, bool alone) {
  if (!pack || !pack->nAct) return -1;
  int h = localHour();
  bool night = h >= 0 && (h >= 22 || h < 6), day = h >= 0 && !night;
  float total = 0, w[lifepack::MAX_ACT];
  for (int i = 0; i < pack->nAct; i++) {
    const auto& a = pack->act[i];
    w[i] = 0;
    if (lastDone[i] && now - lastDone[i] < a.coolS * 1000UL) continue;
    if (a.when == 1 && !present) continue;
    if (a.when == 2 && !alone) continue;
    if (a.time == 1 && !day) continue;
    if (a.time == 2 && !night) continue;
    w[i] = a.weight; total += w[i];
  }
  if (total <= 0) return -1;
  float r = random(10000) / 10000.0f * total;
  for (int i = 0; i < pack->nAct; i++) { r -= w[i]; if (w[i] > 0 && r <= 0) return i; }
  return -1;
}

void exec(const lifepack::Step& s) {
  using namespace motion;
  if (s.mood[0]) { screen::mood(s.mood, s.moodMs); moodLean(s.mood); }
  if (s.anim[0]) screen::anim(s.anim);
  if (s.fx[0]) screen::fx(s.fx);
  if (s.gesture[0]) gestureByName(s.gesture);
  if (s.look) attend(S_SERVER, s.lookYaw, s.lookPitch, s.lookMs);
  if (s.trackSet) { screen::propTrack(s.track); tracking = s.track[0] != 0; }
  if (s.sound[0]) audio::sound(s.sound, s.soundVol);
  if (s.say[0] && askServer) {
    char m[160]; snprintf(m, sizeof(m), "{\"type\":\"muse\",\"why\":\"activity\",\"topic\":\"%s\"}", s.say);
    askServer(m);
  }
  const face::Engine::Sprite* spr = s.img >= 0 && pack ? &pack->prop[s.img].spr : nullptr;
  switch (s.op) {
    case lifepack::OP_SHOW: if (spr) screen::propShow(s.pid, spr, s.x, s.y, s.scale > 0 ? s.scale : pack->prop[s.img].px, s.mode); break;
    case lifepack::OP_IMG: if (spr) screen::propImg(s.pid, spr); break;
    case lifepack::OP_MOVE: screen::propMove(s.pid, s.x, s.y, s.ms, s.ease, s.arc); break;
    case lifepack::OP_BOB: screen::propBob(s.pid, s.amp, s.ms); break;
    case lifepack::OP_HIDE: screen::propHide(s.pid[0] ? s.pid : "*", s.mode); break;
    default: break;
  }
}

// every loop: run what's due; `busy` (you talked to it, touched it...) stops it at once
void tick(uint32_t now, bool busy) {
  if (cur < 0) return;
  if (busy) { stop(true); return; }
  const auto& a = pack->act[cur];
  uint32_t t = now - t0;
  while (nextStep < a.first + a.count && pack->step[nextStep].t <= t) exec(pack->step[nextStep++]);
  // the eyes (and head) follow a prop: px on the screen -> degrees
  if (tracking && screen::eng.tracking) {
    float k = .55f / motion::pxPerDeg;
    motion::attend(motion::S_SERVER, screen::eng.trackX * k, -screen::eng.trackY * k, 250);
  }
  if (nextStep >= a.first + a.count && t > a.durMs + 600) stop();
}

// ---- the server's pack: downloaded when its fingerprint changes (the server says it on sign-in) ----
String wantHash;
void serverHash(const char* h) { wantHash = h; }
// call from the main loop when nothing's going on: downloads, checks it reads, saves it, uses it
void syncIfNeeded(const char* host, const char* caCert) {
  if (!wantHash.length()) return;
  prefs.begin("notchact", true); String have = prefs.getString("hash", ""); prefs.end();
  if (have == wantHash) { wantHash = ""; return; }
  String url = String("https://") + host + "/robot/life.json";
  NetworkClientSecure c; c.setCACert(caCert);
  HTTPClient http; http.setTimeout(8000);
  if (!http.begin(c, url)) { wantHash = ""; return; }
  int code = http.GET(), len = http.getSize();
  if (code != 200 || len <= 0 || len > 400000) { Serial.printf("[act] couldn't download the pack (%d, %d bytes)\n", code, len); http.end(); wantHash = ""; return; }
  char* buf = (char*)ps_malloc(len + 1);
  int got = buf ? http.getStream().readBytes(buf, len) : 0;
  http.end();
  if (got != len) { Serial.println("[act] pack download cut short"); free(buf); wantHash = ""; return; }
  buf[len] = 0;
  stop(true);
  if (loadText(buf, len, "the server's pack")) {
    File f = FFat.open("/life.json", "w");
    if (f) { f.write((uint8_t*)buf, len); f.close(); }
    prefs.begin("notchact", false); prefs.putString("hash", wantHash); prefs.end();
    Serial.printf("[act] new pack from the server saved (%d bytes)\n", len);
  } else load();                                         // bad pack: back to what we had
  free(buf);
  wantHash = "";
}

void begin() { load(); }

bool command(const String& c) {
  if (!c.startsWith("act")) return false;
  String a = c.substring(3); a.trim();
  if (a == "") {
    if (!pack) { Serial.println("[act] no pack"); return true; }
    Serial.printf("[act] %d activities from %s: ", pack->nAct, source);
    for (int i = 0; i < pack->nAct; i++) Serial.printf("%s, ", pack->act[i].name);
    Serial.println("\n  act <name> = play one now, act stop, act reload");
    return true;
  }
  if (a == "stop") { stop(); return true; }
  if (a == "reload") { load(); return true; }
  if (!start(a.c_str(), millis())) Serial.println("[act] no such activity (type act)");
  return true;
}

}  // namespace activity
