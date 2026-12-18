// Reads the Notch face studio's export (notch_face.json) straight into the engine.
// A small streaming parser: no JSON library to install, and no big tree in memory.
#pragma once
#include "face_engine.h"

namespace face {

struct JP {
  const char* s; size_t n, i = 0; bool bad = false;
  JP(const char* s_, size_t n_) : s(s_), n(n_) {}
  void ws() { while (i < n && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++; }
  bool peek(char c) { ws(); return i < n && s[i] == c; }
  bool eat(char c) { ws(); if (i < n && s[i] == c) { i++; return true; } return false; }
  bool str(std::string& out) {
    ws(); out.clear(); if (i >= n || s[i] != '"') { bad = true; return false; } i++;
    while (i < n && s[i] != '"') {
      if (s[i] == '\\' && i + 1 < n) {
        i++; char c = s[i];
        if (c == 'n') out += '\n'; else if (c == 't') out += '\t';
        else if (c == 'u' && i + 4 < n) { unsigned v = strtoul(std::string(s + i + 1, 4).c_str(), 0, 16); i += 4;
          if (v < 0x80) out += (char)v; else if (v < 0x800) { out += (char)(0xC0 | (v >> 6)); out += (char)(0x80 | (v & 63)); }
          else { out += (char)(0xE0 | (v >> 12)); out += (char)(0x80 | ((v >> 6) & 63)); out += (char)(0x80 | (v & 63)); } }
        else out += c;
        i++;
      } else out += s[i++];
    }
    if (i >= n) { bad = true; return false; } i++; return true;
  }
  double num() { ws(); char* e; double v = strtod(s + i, &e); if (e == s + i) { bad = true; return 0; } i = e - s; return v; }
  bool lit(const char* w) { ws(); size_t l = strlen(w); if (i + l <= n && !strncmp(s + i, w, l)) { i += l; return true; } return false; }
  void skip() {
    ws(); if (i >= n) { bad = true; return; }
    char c = s[i];
    if (c == '"') { std::string t; str(t); }
    else if (c == '{') { i++; if (eat('}')) return; do { std::string k; str(k); eat(':'); skip(); } while (!bad && eat(',')); if (!eat('}')) bad = true; }
    else if (c == '[') { i++; if (eat(']')) return; do { skip(); } while (!bad && eat(',')); if (!eat(']')) bad = true; }
    else if (lit("true") || lit("false") || lit("null")) {}
    else num();
  }
  // iterate an object: f(key) must consume the value
  template <class F> void obj(F f) { if (!eat('{')) { bad = true; return; } if (eat('}')) return;
    do { std::string k; if (!str(k)) return; if (!eat(':')) { bad = true; return; } f(k); } while (!bad && eat(','));
    if (!eat('}')) bad = true; }
  template <class F> void arr(F f) { if (!eat('[')) { bad = true; return; } if (eat(']')) return;
    do { f(); } while (!bad && eat(',')); if (!eat(']')) bad = true; }
};

static int paramIndex(const std::string& k) { for (int i = 0; i < NPARAM; i++) if (k == PNAME[i]) return i; return -1; }
static int shapeIndex(const std::string& k) { for (int i = 0; i < NSHAPE; i++) if (k == SHNAME[i]) return i; return SH_ROUND; }
static int fxIndex(const std::string& k) { for (int i = 0; i < NFX; i++) if (k == FXNAME[i]) return i; return -1; }
static int stiffIndex(const std::string& k) { for (int i = 0; i < NSTIFF; i++) if (k == STNAME[i]) return i; return ST_DEFAULT; }
static int64_t parseColor(const std::string& c) { if (c.size() == 7 && c[0] == '#') return (int64_t)strtoul(c.c_str() + 1, 0, 16); return -1; }

static uint32_t readFxList(JP& p) { uint32_t m = 0; p.arr([&] { std::string f; p.str(f); int k = fxIndex(f); if (k >= 0) m |= 1u << k; }); return m; }

static void readMood(JP& p, Mood& m) {
  p.obj([&](const std::string& k) {
    int pi = paramIndex(k);
    if (pi >= 0) m.p[pi] = clampf((float)p.num(), PMIN[pi], PMAX[pi]);
    else if (k == "shape") { std::string v; p.str(v); m.shape = shapeIndex(v); }
    else if (k == "color") { std::string v; p.str(v); int64_t c = parseColor(v); if (c >= 0) m.color = (uint32_t)c; }
    else if (k == "fx") m.fx = readFxList(p);
    else p.skip();
  });
}

// Loads moods and animations. Returns false (and keeps nothing) if the file can't be read.
static bool loadFaceJson(Engine& e, const char* s, size_t n, std::string& err) {
  JP p(s, n);
  std::vector<Mood> moods; std::vector<Anim> anims; std::vector<std::vector<std::string>> keyMoods;
  p.obj([&](const std::string& top) {
    if (top == "moods") p.obj([&](const std::string& name) { Mood m; m.name = name; readMood(p, m); moods.push_back(m); });
    else if (top == "anims") p.obj([&](const std::string& name) {
      Anim a; a.name = name; std::vector<std::string> km;
      p.obj([&](const std::string& ak) {
        if (ak == "loop") a.loop = p.lit("true") ? true : (p.lit("false"), false);
        else if (ak == "keys") p.arr([&] {
          Key k; std::string moodName;
          p.obj([&](const std::string& kk) {
            if (kk == "t") k.t = (uint32_t)clampf((float)p.num(), 0, 20000);
            else if (kk == "mood") { if (!p.lit("null")) p.str(moodName); }
            else if (kk == "stiff") { std::string v; p.str(v); k.stiff = stiffIndex(v); }
            else if (kk == "fx") k.fx = readFxList(p);
            else if (kk == "blink") k.blink = p.lit("true") ? true : (p.lit("false"), false);
            else if (kk == "shake") k.shake = clampf((float)p.num(), 0, 14);
            else if (kk == "kick") p.obj([&](const std::string& q) { if (q == "y") k.kickY = clampf((float)p.num(), -120, 120); else p.skip(); });
            else if (kk == "set") p.obj([&](const std::string& q) {
              int pi = paramIndex(q);
              if (pi >= 0) { k.set[pi] = clampf((float)p.num(), PMIN[pi], PMAX[pi]); k.setMask |= 1u << pi; }
              else if (q == "shape") { std::string v; p.str(v); k.shape = shapeIndex(v); }
              else if (q == "color") { std::string v; p.str(v); k.color = parseColor(v); }
              else p.skip();
            });
            else p.skip();
          });
          a.keys.push_back(k); km.push_back(moodName);
        });
        else p.skip();
      });
      anims.push_back(a); keyMoods.push_back(km);
    });
    else p.skip();
  });
  if (p.bad) { err = "the file isn't valid notch-face JSON (stopped at byte " + std::to_string(p.i) + ")"; return false; }
  if (moods.empty()) { err = "no moods in the file"; return false; }
  for (size_t a = 0; a < anims.size(); a++) {
    for (size_t k = 0; k < anims[a].keys.size(); k++) {
      const std::string& mn = keyMoods[a][k]; anims[a].keys[k].mood = -1;
      for (size_t m = 0; m < moods.size(); m++) if (moods[m].name == mn) anims[a].keys[k].mood = (int)m;
    }
    std::sort(anims[a].keys.begin(), anims[a].keys.end(), [](const Key& x, const Key& y) { return x.t < y.t; });
  }
  e.moods = moods; e.anims = anims;
  return true;
}

}  // namespace face
