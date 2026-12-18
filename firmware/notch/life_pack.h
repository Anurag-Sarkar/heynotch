/*
  life_pack.h - reads an activity pack (life_pack.json): the things Notch does on its own, with their props.
  Plain C++ (no Arduino), so the same code runs on the robot and in a test on a computer.

  {"format": "notch-life", "version": 1,
   "props": {"book": {"px": 5, "pal": {"a": "#f4f1ff", "b": "#ffb347"}, "rows": ["..aaaa..", ".abbbba.", ...]}},
   "activities": [
     {"name": "research", "weight": 1, "cool": 900, "when": "any|present|alone", "time": "any|day|night",
      "steps": [
        {"t": 0, "mood": "curious", "ms": 3000, "gesture": "perk"},
        {"t": 0, "show": {"id": "b", "img": "book", "x": 0, "y": 150, "px": 5, "in": "pop|fade|drop|none"}},
        {"t": 400, "look": [0, -12], "lookMs": 2000, "anim": "Double blink", "fx": "sparkle", "sound": "page"},
        {"t": 900, "move": {"id": "b", "x": 60, "y": 140, "ms": 600, "ease": "linear|in|out|inout|bounce", "arc": 40}},
        {"t": 900, "img": {"id": "b", "img": "book2"}},          (another picture, same place)
        {"t": 900, "bob": {"id": "b", "amp": 6, "ms": 900}},
        {"t": 900, "track": "b"},                                  (eyes and head follow it; "" = stop)
        {"t": 2000, "say": "reading about octopuses"},             (may ask the server for a line about it)
        {"t": 4000, "hide": "b"}  or  {"hide": {"id": "*", "out": "fade"}}
      ]}]}
  x, y: px from the middle of the screen (+y = down; the eyes are around y -10, the mouth around +100).
  "rows": one character per cell, '.' or ' ' = see-through, any other character = its colour in "pal".
  One prop action (show / img / move / bob / hide) per step; several steps can share a time.
*/
#pragma once
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <string>
#include <vector>
#include <new>
#include <algorithm>
#include "face_engine.h"
#include "face_json.h"

namespace lifepack {

using face::JP;
void* (*alloc)(size_t) = malloc;              // the robot points this at PSRAM

enum Op : uint8_t { OP_NONE, OP_SHOW, OP_IMG, OP_MOVE, OP_BOB, OP_HIDE };
struct Step {
  uint32_t t = 0;
  char mood[16] = "", anim[24] = "", fx[12] = "", gesture[12] = "", sound[28] = "", say[48] = "";
  uint16_t moodMs = 4000;
  bool look = false; float lookYaw = 0, lookPitch = 0; uint16_t lookMs = 1500;
  bool trackSet = false; char track[8] = "";
  float soundVol = 1;
  Op op = OP_NONE; char pid[8] = ""; int16_t img = -1; float x = 0, y = 0, scale = 0, arc = 0, amp = 0;
  uint8_t mode = face::Engine::IN_POP, ease = face::Engine::EASE_INOUT; uint16_t ms = 600;
};
struct Activity {
  char name[24] = ""; float weight = 1; uint32_t coolS = 600; uint8_t when = 0, time = 0;   // when: 0 any 1 present 2 alone
  int first = 0, count = 0; uint32_t durMs = 0;                                              // time: 0 any 1 day 2 night
};
struct Prop { char name[16] = ""; float px = 5; face::Engine::Sprite spr; };   // px: its size (cell width in px)

const int MAX_ACT = 96, MAX_STEP = 1400, MAX_PROP = 160, PIXELS = 96 * 1024;
struct Pack {
  Activity act[MAX_ACT]; int nAct = 0;
  Step step[MAX_STEP]; int nStep = 0;
  Prop prop[MAX_PROP]; int nProp = 0;
  uint8_t pix[PIXELS]; int nPix = 0;
  int findProp(const std::string& n) const { for (int i = 0; i < nProp; i++) if (n == prop[i].name) return i; return -1; }
  int findAct(const char* n) const { for (int i = 0; i < nAct; i++) if (!strcmp(n, act[i].name)) return i; return -1; }
};

static void cpy(char* dst, size_t n, const std::string& s) { strncpy(dst, s.c_str(), n - 1); dst[n - 1] = 0; }
static uint32_t hexColor(const std::string& c) { return c.size() == 7 && c[0] == '#' ? (uint32_t)strtoul(c.c_str() + 1, 0, 16) : 0xFFFFFF; }
static uint8_t inMode(const std::string& v) {
  return v == "none" ? face::Engine::IN_NONE : v == "fade" ? face::Engine::IN_FADE : v == "drop" ? face::Engine::IN_DROP : face::Engine::IN_POP;
}
static uint8_t easeOf(const std::string& v) {
  return v == "linear" ? face::Engine::EASE_LINEAR : v == "in" ? face::Engine::EASE_IN : v == "out" ? face::Engine::EASE_OUT
       : v == "bounce" ? face::Engine::EASE_BOUNCE : face::Engine::EASE_INOUT;
}

static bool readProp(JP& p, Pack& k, const std::string& name, std::string& err) {
  if (k.nProp >= MAX_PROP) { p.skip(); return true; }
  Prop& pr = k.prop[k.nProp];
  cpy(pr.name, sizeof(pr.name), name);
  char keys[16] = {0}; uint32_t cols[16] = {0}; int nk = 0; float px = 5;
  std::vector<std::string> rows;
  p.obj([&](const std::string& key) {
    if (key == "px") px = (float)p.num();
    else if (key == "pal") p.obj([&](const std::string& ch) { std::string c; p.str(c); if (nk < 15 && !ch.empty()) { keys[nk] = ch[0]; cols[nk] = hexColor(c); nk++; } });
    else if (key == "rows") p.arr([&] { std::string r; p.str(r); rows.push_back(r); });
    else p.skip();
  });
  if (p.bad) { err = "prop " + name; return false; }
  int w = 0; for (auto& r : rows) w = std::max<int>(w, (int)r.size());
  int h = (int)rows.size();
  if (!w || !h || k.nPix + w * h > PIXELS) return true;            // empty or no room: left out
  uint8_t* px8 = k.pix + k.nPix; k.nPix += w * h;
  for (int j = 0; j < h; j++) for (int i = 0; i < w; i++) {
    char c = i < (int)rows[j].size() ? rows[j][i] : '.';
    uint8_t v = 0;
    if (c != '.' && c != ' ') for (int q = 0; q < nk; q++) if (keys[q] == c) { v = q + 1; break; }
    px8[j * w + i] = v;
  }
  pr.spr.w = w; pr.spr.h = h; pr.spr.px = px8;
  for (int q = 0; q < nk; q++) pr.spr.pal[q + 1] = cols[q];
  pr.px = px > 0 ? px : 5; k.nProp++;
  return true;
}

static void readStep(JP& p, Pack& k, Step& s) {
  auto propObj = [&](Op op) {
    s.op = op;
    p.obj([&](const std::string& key) {
      std::string v;
      if (key == "id") { p.str(v); cpy(s.pid, sizeof(s.pid), v); }
      else if (key == "img") { p.str(v); s.img = (int16_t)k.findProp(v); }
      else if (key == "x") s.x = (float)p.num();
      else if (key == "y") s.y = (float)p.num();
      else if (key == "px") s.scale = (float)p.num();
      else if (key == "in" || key == "out") { p.str(v); s.mode = inMode(v); }
      else if (key == "ms") s.ms = (uint16_t)p.num();
      else if (key == "ease") { p.str(v); s.ease = easeOf(v); }
      else if (key == "arc") s.arc = (float)p.num();
      else if (key == "amp") s.amp = (float)p.num();
      else p.skip();
    });
  };
  p.obj([&](const std::string& key) {
    std::string v;
    if (key == "t") s.t = (uint32_t)p.num();
    else if (key == "mood") { p.str(v); cpy(s.mood, sizeof(s.mood), v); }
    else if (key == "ms") s.moodMs = (uint16_t)p.num();
    else if (key == "anim") { p.str(v); cpy(s.anim, sizeof(s.anim), v); }
    else if (key == "fx") { p.str(v); cpy(s.fx, sizeof(s.fx), v); }
    else if (key == "gesture") { p.str(v); cpy(s.gesture, sizeof(s.gesture), v); }
    else if (key == "sound") { p.str(v); cpy(s.sound, sizeof(s.sound), v); }
    else if (key == "vol") s.soundVol = (float)p.num();
    else if (key == "say") { p.str(v); cpy(s.say, sizeof(s.say), v); }
    else if (key == "look") { s.look = true; int i = 0; p.arr([&] { float f = (float)p.num(); if (i == 0) s.lookYaw = f; else s.lookPitch = f; i++; }); }
    else if (key == "lookMs") s.lookMs = (uint16_t)p.num();
    else if (key == "track") { p.str(v); cpy(s.track, sizeof(s.track), v); s.trackSet = true; }
    else if (key == "show") propObj(OP_SHOW);
    else if (key == "img") propObj(OP_IMG);
    else if (key == "move") propObj(OP_MOVE);
    else if (key == "bob") propObj(OP_BOB);
    else if (key == "hide") {
      s.op = OP_HIDE; s.mode = face::Engine::IN_POP;
      if (p.peek('"')) { p.str(v); cpy(s.pid, sizeof(s.pid), v); }
      else propObj(OP_HIDE);
    }
    else p.skip();
  });
}

// props first, then activities (an activity's steps look its props up by name)
static bool parse(const char* src, size_t n, Pack& k, std::string& err) {
  k.nAct = k.nStep = k.nProp = k.nPix = 0;
  JP p(src, n);
  // pass 1: props
  p.obj([&](const std::string& key) {
    if (key == "props") p.obj([&](const std::string& name) { readProp(p, k, name, err); });
    else p.skip();
  });
  if (p.bad) { if (err.empty()) err = "not valid JSON"; return false; }
  // pass 2: activities
  JP q(src, n);
  q.obj([&](const std::string& key) {
    if (key != "activities") { q.skip(); return; }
    q.arr([&] {
      if (k.nAct >= MAX_ACT) { q.skip(); return; }
      Activity& a = k.act[k.nAct];
      a = Activity(); a.first = k.nStep;
      q.obj([&](const std::string& f) {
        std::string v;
        if (f == "name") { q.str(v); cpy(a.name, sizeof(a.name), v); }
        else if (f == "weight") a.weight = (float)q.num();
        else if (f == "cool") a.coolS = (uint32_t)q.num();
        else if (f == "when") { q.str(v); a.when = v == "present" ? 1 : v == "alone" ? 2 : 0; }
        else if (f == "time") { q.str(v); a.time = v == "day" ? 1 : v == "night" ? 2 : 0; }
        else if (f == "steps") q.arr([&] {
          if (k.nStep >= MAX_STEP) { q.skip(); return; }
          Step& s = k.step[k.nStep]; s = Step(); readStep(q, k, s);
          if (s.t > a.durMs) a.durMs = s.t;
          k.nStep++;
        });
        else q.skip();
      });
      a.count = k.nStep - a.first;
      // steps in time order (simple insertion sort: they're nearly sorted already)
      for (int i = a.first + 1; i < k.nStep; i++) { Step t = k.step[i]; int j = i - 1;
        while (j >= a.first && k.step[j].t > t.t) { k.step[j + 1] = k.step[j]; j--; } k.step[j + 1] = t; }
      if (a.name[0] && a.count) k.nAct++; else k.nStep = a.first;
    });
  });
  if (q.bad) { err = "activities: not valid JSON"; return false; }
  return k.nAct > 0;
}

Pack* make() { void* m = alloc(sizeof(Pack)); if (!m) return nullptr; return new (m) Pack(); }

}  // namespace lifepack
