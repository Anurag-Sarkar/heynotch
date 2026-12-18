/*
  life.h - things Notch does on its own, so it feels alive. No SD card needed: every one is made from code.

  When nothing else is going on (no chat, not talking or thinking, not connecting), every 25-70 s it picks one of
  these, weighted, each with its own cool-down so nothing repeats too often:
    look around, curious tilt, stretch (a yawn and a little wiggle), hum a tune (mouth moving with it), sneeze
    ("ah... ah... choo"), hiccups, daydream (eyes drift up, sparkles), wiggle, blink / squint-smile, peek (it thinks it
    saw something), doze (nods off, jolts awake: only when nobody has been around for a while)
  And in answer to what's around it:
    music playing        -> dances: head bobs on the beat and sways, eyes bounce, music notes
    someone sits down    -> greets them (a wiggle and a sparkle)
    a face very close    -> "peekaboo": surprised, then giggles
    you've sat a long time -> a check-in: looks at you, warm smile, a nod
    you leave            -> looks after you, a bit sad
  (A bang still startles it and voices make it glance over: that's in the sketch.)

  Now and then (every ~30 min while someone's around, or when a song has been playing a while) it asks the server for
  something to say on its own: {"type":"muse","why":...}. The server lets Haiku write one short line in Notch's
  personality (a joke, a fun fact, "nice song!") or nothing, keeps it rare, and stays quiet in quiet hours.

  Serial: `life` (status), `life on|off`, `life sounds on|off` (hum, sneeze, hiccups), `life every <min s> <max s>`,
          `life talk <min>` (spontaneous lines, 0 = never), `life do <name>`, `music show` (what the music detector sees)
*/
#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include "screen.h"
#include "motion.h"
#include "audio.h"
#include "vision.h"
#include "activity.h"         // the bigger scenes from the activity pack (reading, juggling, bubbles...)

namespace life {

bool on = true, sounds = true;
int everyMin = 25, everyMax = 70;         // seconds between things it does on its own
int museMin = 30;                         // minutes between spontaneous lines (0 = never)
Preferences prefs;
void (*send)(const char*) = nullptr;      // to the server (set by the sketch)

enum B { NONE, LOOK, TILT, STRETCH, HUM, SNEEZE, HICCUP, DAYDREAM, WIGGLE, BLINK, PEEK, DOZE,
         GREET, PEEKABOO, CHECKIN, MISS, NB };
const char* NAMES[NB] = {"", "look around", "curious tilt", "stretch", "hum", "sneeze", "hiccup", "daydream", "wiggle",
                         "blink", "peek", "doze", "greet", "peekaboo", "check in", "miss you"};
// how likely each idle one is, and how long before it may happen again (s)
const float WEIGHT[NB] = {0, 3, 3, 1.5f, 1, .5f, .5f, 2, 2, 2.5f, 2, 1, 0, 0, 0, 0};
const uint16_t COOL[NB] = {0, 60, 60, 480, 900, 1800, 1800, 180, 120, 40, 90, 900, 60, 120, 2400, 60};

int cur = NONE, step = 0;
uint32_t next = 0, nextIdle = 0, nextMuse = 0, lastDo[NB] = {0};
uint32_t humUntil = 0;                   // the mouth moves while it hums
bool dancingNow = false; uint32_t danceSince = 0, nextNotes = 0; bool songMused = false;
// "Notch, dance!": it listens for a song this long; dances the moment it hears one, else tells the server no music came
// The wait starts once Notch has finished saying "okay, put a song on" and the chat is over (while it's still busy
// with you the clock doesn't run, up to a minute), so you get the whole time to start the music.
uint32_t danceAskUntil = 0, nextAskLook = 0, danceWaitMs = 0, danceAskedAt = 0, nextMusicNote = 0;
bool danceAsked = false, danceByAsk = false;
void requestDance(uint32_t ms) {
  audio::musicEager = true;
  danceAsked = true; danceWaitMs = ms; danceAskedAt = millis(); danceAskUntil = danceAskedAt + ms; nextAskLook = 0;
  nextMusicNote = danceAskedAt + 5000;
  activity::stop(); cur = 0;
  screen::mood("excited", 2500);
  Serial.printf("[life] asked to dance: listening for music for %lu s\n", (unsigned long)(ms / 1000));
}

// what the sketch tells it every loop
struct Ctx {
  uint32_t now;
  bool busy;            // in a chat, talking, thinking, connecting, an alarm...: don't do anything on its own
  bool muted, connected;
  uint32_t quietFor;    // ms since anyone talked to it / touched it
};

void loadPrefs() {
  prefs.begin("notchlife", true);
  on = prefs.getBool("on", on); sounds = prefs.getBool("snd", sounds);
  everyMin = prefs.getInt("emin", everyMin); everyMax = prefs.getInt("emax", everyMax); museMin = prefs.getInt("muse", museMin);
  prefs.end();
}
void savePrefs() {
  prefs.begin("notchlife", false);
  prefs.putBool("on", on); prefs.putBool("snd", sounds);
  prefs.putInt("emin", everyMin); prefs.putInt("emax", everyMax); prefs.putInt("muse", museMin);
  prefs.end();
}

float vol(float v) { return v * audio::localGain; }
bool canSound() { return sounds && !audio::busy(); }

// a few short tunes to hum: {Hz, seconds} (0 Hz = a breath)
const float TUNE1[][2] = {{392, .22f}, {440, .22f}, {494, .3f}, {0, .08f}, {440, .2f}, {392, .4f}};
const float TUNE2[][2] = {{523, .18f}, {587, .18f}, {659, .36f}, {0, .1f}, {587, .18f}, {523, .18f}, {494, .42f}};
const float TUNE3[][2] = {{330, .3f}, {392, .2f}, {440, .2f}, {392, .3f}, {0, .1f}, {330, .5f}};

void start(int b, uint32_t now) { cur = b; step = 0; next = now; lastDo[b] = now; }

// one step of the current thing; returns ms until the next step, or -1 when it's done
int run(int b, int s, uint32_t now) {
  using namespace motion;
  switch (b) {
    case LOOK: screen::anim("Look around"); gesture(G_LOOKAROUND); return -1;
    case TILT: screen::mood("curious", 2200); screen::anim("Curious tilt");
               attend(S_SERVER, random(2) ? 18 : -18, 8, 1600); return -1;
    case STRETCH:
      if (s == 0) { screen::mood("sleepy", 1600); attend(S_SERVER, 0, 18, 1300); return 1300; }
      if (s == 1) { screen::anim("Yawn"); attend(S_SERVER, 0, -6, 1600); return 1900; }
      screen::mood("content", 2500); gesture(G_WIGGLE); return -1;
    case HUM: {
      screen::mood("content", 4500); screen::fx("notes");
      int t = random(3); float v = vol(2600);
      if (t == 0) audio::hum(TUNE1, 6, v); else if (t == 1) audio::hum(TUNE2, 7, v); else audio::hum(TUNE3, 6, v);
      humUntil = now + 2600;
      return -1;
    }
    case SNEEZE:
      if (s == 0) { screen::mood("squint", 1100); attend(S_SERVER, 0, 12, 1000); if (canSound()) audio::glide(330, 420, .28f, vol(1700), .35f); return 650; }
      if (s == 1) { attend(S_SERVER, 0, 18, 700); if (sounds) audio::glide(380, 520, .3f, vol(2200), .35f); return 520; }
      if (s == 2) { screen::mood("surprised", 500); gesture(G_NOD); if (sounds) audio::choo(.34f, vol(5200)); screen::fx("sweat"); return 1000; }
      screen::mood("happy", 1800); screen::anim("Double blink"); return -1;
    case HICCUP:
      if (s < 3) { screen::mood("surprised", 300); gesture(G_PERK); if (canSound()) audio::glide(900, 1250, .07f, vol(2600)); return random(1000, 1700); }
      screen::mood("confused", 1500); return -1;
    case DAYDREAM:
      if (s == 0) { screen::mood("content", 4500); attend(S_SERVER, random(2) ? 24 : -24, 16, 3800); return 1600; }
      screen::fx("sparkle"); return -1;
    case WIGGLE: screen::anim("Wiggle"); gesture(G_WIGGLE); return -1;
    case BLINK: screen::anim(random(2) ? "Double blink" : "Squint smile"); return -1;
    case PEEK:
      if (s == 0) { screen::mood("curious", 1200); attend(S_SERVER, random(2) ? 45 : -45, 2, 800); return 900; }
      attend(S_SERVER, 0, 0, 500); screen::anim("Double blink"); return -1;
    case DOZE:
      if (s == 0) { screen::mood("sleepy", 5000); attend(S_SERVER, 0, -14, 4500); return 4200; }
      if (s == 1) { screen::mood("surprised", 600); gesture(G_PERK); return 800; }
      screen::anim("Double blink"); screen::mood("neutral", 1000); return -1;
    case GREET:
      if (s == 0) { screen::mood("happy", 3000); gesture(G_PERK); screen::fx("sparkle"); return 600; }
      gesture(G_WIGGLE); return -1;
    case PEEKABOO:
      if (s == 0) { screen::mood("surprised", 900); gesture(G_PERK); return 1000; }
      screen::mood("joy", 2200); screen::anim("Squint smile"); gesture(G_WIGGLE); return -1;
    case CHECKIN:
      if (s == 0) { if (vision::seen) attend(S_PERSON, vision::personAbsYaw, vision::personAbsPitch, 2500); screen::mood("love", 2500); return 900; }
      gesture(G_NOD); return -1;
    case MISS:
      if (s == 0) { screen::mood("sad", 3500); attend(S_SERVER, vision::personAbsYaw, -6, 2500); return 2500; }
      screen::anim("Double blink"); return -1;
  }
  return -1;
}

bool trigger(int b, uint32_t now) {            // from what's around it (camera): if it's free and not too soon
  if (!on || cur != NONE || now - lastDo[b] < COOL[b] * 1000UL) return false;
  start(b, now);
  return true;
}

int pick(const Ctx& c) {
  float total = 0, w[NB] = {0};
  for (int b = LOOK; b <= DOZE; b++) {
    if (c.now - lastDo[b] < COOL[b] * 1000UL && lastDo[b]) continue;
    if ((b == HUM || b == SNEEZE || b == HICCUP) && (!sounds || c.muted)) continue;
    if (b == DOZE && (vision::present || c.quietFor < 10 * 60000UL)) continue;   // only when it's been left alone
    w[b] = WEIGHT[b]; total += w[b];
  }
  if (total <= 0) return NONE;
  float r = random(10000) / 10000.0f * total;
  for (int b = LOOK; b <= DOZE; b++) { r -= w[b]; if (w[b] > 0 && r <= 0) return b; }
  return NONE;
}

void muse(const char* why) {
  if (!send) return;
  char m[200];
  snprintf(m, sizeof(m), "{\"type\":\"muse\",\"why\":\"%s\",\"present\":%s,\"music\":%s,\"present_min\":%lu}", why,
           vision::present ? "true" : "false", audio::music ? "true" : "false",
           vision::present ? (unsigned long)((millis() - vision::presentSince) / 60000) : 0UL);
  send(m);
}

void tick(const Ctx& c) {
  uint32_t now = c.now;
  if (!nextIdle) { nextIdle = now + random(everyMin, everyMax + 1) * 1000UL; nextMuse = now + museMin * 60000UL; }
  // dancing to music: whenever music plays and it's free (it stops the moment something else needs it)
  // asked to dance: wait for a song (ears up, looking around a little), then dance, or give up and say so
  if (danceAsked) {
    if (c.busy && now - danceAskedAt < danceWaitMs + 60000) danceAskUntil = now + danceWaitMs;   // still talking: not yet
    // what the ears hear while it waits, every 5 s (so a song it misses shows why)
    if (now > nextMusicNote) {
      nextMusicNote = now + 5000;
      Serial.printf("[life] waiting for music (%lu s left): sound %.0f%% of the time, beat %.2f (needs %.2f), same tempo %d/5 (needs 3), quiet dips %.0f%% (max %.0f%%), spiky %.1f (needs %.0f), hits %.1f (needs %.1f)%s\n",
                    (unsigned long)((int32_t)(danceAskUntil - now) > 0 ? (danceAskUntil - now) / 1000 : 0), audio::musicActive * 100,
                    audio::musicScore, audio::musicBeatMin, audio::musicSteady, audio::musicDips * 100, audio::musicDipMax * 100, audio::musicSpiky, audio::musicSpikyMin, audio::musicHits, audio::musicHitsMin,
                    c.busy ? " | busy (talking / chat open): waiting for that first" : "");
    }
    if (audio::music && !c.busy) {
      danceAsked = false; danceByAsk = true; audio::musicEager = false;
      Serial.printf("[life] heard music (~%lu BPM): dancing\n", (unsigned long)(60000 / max<uint32_t>(1, (uint32_t)audio::beatMs)));
      if (send) send("{\"type\":\"dance_result\",\"result\":\"dancing\"}");
    } else if ((int32_t)(now - danceAskUntil) >= 0) {
      danceAsked = false; audio::musicEager = false;
      screen::mood("sad", 2500);
      if (send) send("{\"type\":\"dance_result\",\"result\":\"no_music\"}");
      Serial.println("[life] no music came: not dancing");
    } else if (!c.busy && now > nextAskLook) {
      nextAskLook = now + 4000;
      screen::mood("curious", 3500); motion::attend(motion::S_SERVER, random(2) ? 15 : -15, 8, 1500);   // "where's the music?"
    }
  }
  bool wantDance = (on || danceByAsk) && audio::music && !c.busy && !screen::eng.isAsleep();
  if (wantDance && !dancingNow) {
    dancingNow = true; danceSince = now; activity::stop(); cur = NONE;
    screen::mood("joy", 0); screen::fx("notes"); nextNotes = now + 3500; songMused = danceByAsk;   // asked: no extra remark
  }
  if (!wantDance && dancingNow) { dancingNow = false; danceByAsk = false; screen::mood("happy", 1500); }
  motion::dancing = dancingNow;
  if (dancingNow) {
    screen::poke();
    if (now > nextNotes) { screen::fx("notes"); nextNotes = now + random(3000, 6000); }
    if (!songMused && museMin && c.connected && now - danceSince > 25000 && random(100) < 50) { songMused = true; muse("music"); }
    else if (now - danceSince > 25000) songMused = true;
    return;
  }
  activity::tick(now, c.busy || danceAsked);
  if (danceAsked) return;
  if (!on || c.busy) { if (c.busy && cur != NONE) cur = NONE; return; }
  if (activity::running()) return;
  // the one it's doing now
  if (cur != NONE) {
    if ((int32_t)(now - next) < 0) return;
    int ms = run(cur, step++, now);
    if (ms < 0) cur = NONE; else next = now + ms;
    return;
  }
  // camera: someone very close, or sitting there a long while
  if (vision::present && vision::seen && vision::personSize > .55f && trigger(PEEKABOO, now)) return;
  if (vision::present && now - vision::presentSince > 45 * 60000UL && trigger(CHECKIN, now)) return;
  // something on its own
  if ((int32_t)(now - nextIdle) >= 0) {
    nextIdle = now + random(everyMin, everyMax + 1) * 1000UL;
    bool alone = !vision::present && c.quietFor > 10 * 60000UL;
    int a = random(100) < 60 ? activity::pick(now, vision::present, alone) : -1;
    if (a >= 0) activity::start(a, now);
    else { int b = pick(c); if (b != NONE) start(b, now); }
  }
  // now and then, a line of its own (the server decides what, or nothing)
  if (museMin && c.connected && !c.muted && (int32_t)(now - nextMuse) >= 0) {
    nextMuse = now + (uint32_t)(museMin * 60000.0f * random(70, 150) / 100.0f);
    if (vision::present || c.quietFor < 20 * 60000UL) muse(vision::present && now - vision::presentSince > 30 * 60000UL ? "sitting_long" : "idle");
  }
}

// the camera's arrivals and departures (the sketch calls these)
void arrived(uint32_t now) { if (cur == NONE || cur == PEEK || cur == LOOK) { cur = NONE; trigger(GREET, now); } }
void left(uint32_t now) { trigger(MISS, now); }
bool humming(uint32_t now) { return (int32_t)(humUntil - now) > 0 && audio::busy(); }

void begin() { loadPrefs(); activity::begin(); }

void printStatus() {
  Serial.printf("life %s, sounds %s, something every %d-%d s, a line of its own every ~%d min%s | music: %s (%.0f%% sound, beat %.2f, %lu ms) | doing: %s\n",
                on ? "on" : "off", sounds ? "on" : "off", everyMin, everyMax, museMin, museMin ? "" : " (off)",
                audio::music ? "yes" : "no", audio::musicActive * 100, audio::musicScore, (unsigned long)audio::beatMs,
                dancingNow ? "dancing" : cur != NONE ? NAMES[cur] : "nothing");
}

bool command(const String& c) {
  if (c == "music show") { audio::musicShow = !audio::musicShow; return true; }
  if (activity::command(c)) return true;
  if (c == "dance") { requestDance(30000); return true; }
  if (!c.startsWith("life")) return false;
  String a = c.substring(4); a.trim();
  if (a == "") { printStatus(); Serial.print("things: "); for (int b = 1; b < NB; b++) Serial.printf("%s, ", NAMES[b]); Serial.println("dance (when music plays)"); return true; }
  if (a == "on" || a == "off") { on = a == "on"; savePrefs(); printStatus(); return true; }
  if (a == "sounds on" || a == "sounds off") { sounds = a == "sounds on"; savePrefs(); printStatus(); return true; }
  if (a.startsWith("every ")) { String r = a.substring(6); r.trim(); int sp = r.indexOf(' ');
    everyMin = constrain(r.toInt(), 5, 3600); everyMax = sp > 0 ? constrain(r.substring(sp + 1).toInt(), everyMin, 7200) : everyMin * 2;
    savePrefs(); nextIdle = 0; printStatus(); return true; }
  if (a.startsWith("talk ")) { museMin = constrain(a.substring(5).toInt(), 0, 600); savePrefs(); nextMuse = millis() + museMin * 60000UL; printStatus(); return true; }
  if (a.startsWith("do ")) {
    String n = a.substring(3); n.trim();
    if (n == "talk") { muse("asked"); Serial.println("[life] asked the server for something to say"); return true; }
    for (int b = 1; b < NB; b++) if (n == NAMES[b]) { cur = NONE; start(b, millis()); Serial.printf("[life] %s\n", NAMES[b]); return true; }
    Serial.println("no such thing: type life");
    return true;
  }
  return false;
}

}  // namespace life
