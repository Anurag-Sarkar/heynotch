// Notch fluid face engine: a C++ port of the Notch face studio.
// Each eye is an outline of 96 points with its own springs, so any shape flows into any other.
// Draws into a 466x466 RGB565 framebuffer and reports which rectangle changed (only that is sent to the screen).
#pragma once
#pragma GCC optimize("O2")   // Arduino builds with -Os; the drawing loops are much faster at -O2
#include <math.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <vector>
#include <string>
#include <algorithm>

namespace face {

static const float PIF = 3.14159265f;   // float pi: the ESP32-S3 does float in hardware, double in slow software
static const int SW = 466, SC = 233;      // screen width, centre
static const int NP = 96;                 // points per eye outline
static const float LAYOUT_SCALE = 1.32f;  // same as the studio

enum Pk { W, H, R, ROT, GAP, Y, GX, GY, LIDT, LIDB, SLANT, SQUASH, ASYM, WINK, TILT, GLOW, MW, MO, MSM, MY, MX, NPARAM };
static const char* PNAME[NPARAM] = {"w","h","r","rot","gap","y","gx","gy","lidT","lidB","slant","squash","asym","wink","tilt","glow","mw","mo","msm","my","mx"};
static const float PMIN[NPARAM] = {16,6,0,-30,60,-120,-90,-70,0,0,-40,-.6f,-.5f,-1,-25,0,8,0,-1,30,-70};
static const float PMAX[NPARAM] = {180,200,1,30,260,120,90,70,1,1,40,.6f,.5f,1,25,1,170,1,1,150,70};
static const float PDEF[NPARAM] = {92,126,.85f,6,172,-8,0,0,0,0,0,0,0,0,0,.22f,30,.2f,.35f,96,0};

enum Shape { SH_ROUND, SH_CARET, SH_ARC, SH_HEART, SH_STAR, SH_X, SH_SPIRAL, SH_LINE, SH_DOT, SH_CHEVRON, SH_PLUS, SH_DIAMOND, NSHAPE };
static const char* SHNAME[NSHAPE] = {"round","caret","arc","heart","star","x","spiral","line","dot","chevron","plus","diamond"};

enum Fx { FX_SPARKLE, FX_HEARTS, FX_TEARS, FX_SWEAT, FX_ZZZ, FX_NOTES, FX_RAIN, FX_CONFETTI, FX_GLITCH, FX_BLUSH, FX_ANGER,
          FX_QUESTION, FX_EXCLAIM, FX_STARS, FX_SHOCK, FX_SCAN, NFX };
static const char* FXNAME[NFX] = {"sparkle","hearts","tears","sweat","zzz","notes","rain","confetti","glitch","blush","anger",
                                  "question","exclaim","stars","shock","scan"};

enum Stiff { ST_DEFAULT, ST_SNAP, ST_SOFT, ST_BOUNCY, NSTIFF };
static const char* STNAME[NSTIFF] = {"default","snap","soft","bouncy"};
static const float STK[NSTIFF] = {.12f,.3f,.045f,.17f}, STD[NSTIFF] = {.74f,.55f,.8f,.86f};

static inline float clampf(float v, float a, float b) { return v < a ? a : (v > b ? b : v); }
static inline float frand(float a, float b) { return a + (b - a) * (float)(rand() & 0xFFFF) / 65535.f; }

struct Mood {
  std::string name;
  float p[NPARAM];
  uint8_t shape = SH_ROUND;
  uint32_t color = 0xF4F1FF;
  uint32_t fx = 0;                         // bitmask of Fx that keep running
  Mood() { memcpy(p, PDEF, sizeof(p)); }
};

struct Key {
  uint32_t t = 0;
  int mood = -1;                           // -1: none
  float set[NPARAM];
  uint32_t setMask = 0;                    // which params `set` overrides
  int shape = -1;                          // -1: keep
  int64_t color = -1;                      // -1: keep
  uint8_t stiff = ST_DEFAULT;
  uint32_t fx = 0;                         // one-shot effects
  float kickY = 0;
  bool blink = false;
  float shake = 0;
};

struct Anim { std::string name; bool loop = false; std::vector<Key> keys; };

struct Part { uint8_t f; float x, y, vx, vy, g, life, dec, s, rot, a; uint32_t c; };

// tiny pixel sprites (same as the studio)
static const char* SPR_HEART[] = {".##.##.","#######","#######",".#####.","..###..","...#...",0};
static const char* SPR_SPARK[] = {"..#..","..#..","#####","..#..","..#..",0};
static const char* SPR_STAR[]  = {"..#..",".###.","#####",".###.",".#.#.",0};
static const char* SPR_DROP[]  = {"..#..",".###.",".###.","#####","#####",".###.",0};
static const char* SPR_Z[]     = {"#####","...#.","..#..",".#...","#####",0};
static const char* SPR_Q[]     = {".###.","#...#","...#.","..#..","..#..",".....","..#..",0};
static const char* SPR_EX[]    = {"#","#","#","#","#",".","#",0};
static const char* SPR_NOTE[]  = {"..###","..#.#","..#.#","..#..","###..","###..",0};
static const char* SPR_ANGER[] = {"##.##","#...#",".....","#...#","##.##",0};

struct Pt { float x, y; };

class Engine {
 public:
  std::vector<Mood> moods;
  std::vector<Anim> anims;
  bool idleLife = true, antics = true;
  // wobble from the motion sensor: offset in px and its speed in px/s (set every frame by the sketch)
  float jx = 0, jy = 0, jvx = 0, jvy = 0;
  // ---- Notch robot hooks (not in the studio) ----
  // lookX/lookY: where the robot wants to look, in px from the centre (camera, sound direction, a finger).
  // While lookOn, the random glances shrink to tiny "alive" flicks around that point.
  float lookX = 0, lookY = 0; bool lookOn = false;
  float talk = 0;     // 0..1 loudness of Notch's own voice: the eyes bounce with it
  float listen = 0;   // 0..1 loudness of your voice while it listens: the eyes swell a little with it
  uint32_t sleepAfterMs = 45000;   // left alone this long: yawn and doze off (0 = never)
  // the mouth while Notch talks: mouthOn = it's talking; open / wide / round (0..1) follow its voice.
  // mouthMode: 0 = never a mouth, 1 = only while talking (default), 2 = always (closed, a small smile, when quiet)
  bool mouthOn = false; float mouthOpen = 0, mouthWide = 0, mouthRound = 0; int mouthMode = 1;
  // a small animation over the face: 0 = none, 1 = connecting to Wi-Fi (arcs above the eyes), 2 = thinking (dots)
  uint8_t overlay = 0;
  // effects that moods and animations from the studio file may NOT show (the sketch's own fx() calls still can):
  // by default the shock ring, "!" and "?" (they popped up at start-up, on every surprise and while thinking)
  uint32_t fxBlock = (1u << FX_SHOCK) | (1u << FX_EXCLAIM) | (1u << FX_QUESTION);
  bool isAsleep() const { return sleeping; }
  // ---- props (robot activities): small pixel-art pictures over the face ----
  // A sprite: w x h cells, each a palette index (0 = see-through), drawn as squares `scale` px wide.
  struct Sprite { uint16_t w = 0, h = 0; const uint8_t* px = nullptr; uint32_t pal[16] = {0}; };
  enum { IN_NONE, IN_POP, IN_FADE, IN_DROP };
  enum { EASE_LINEAR, EASE_IN, EASE_OUT, EASE_INOUT, EASE_BOUNCE };
  struct Prop {
    bool on = false, dying = false; char id[8] = {0}; const Sprite* spr = nullptr; float scale = 5;
    float x = 0, y = 0, fx = 0, fy = 0, tx = 0, ty = 0, arc = 0; uint32_t m0 = 0, mdur = 0; uint8_t ease = 0;
    float bobA = 0, bobMs = 1000; float vis = 0, visV = 0, visT = 1; uint8_t mode = IN_POP;
  };
  static const int NPROP = 8;
  Prop props[NPROP];
  float trackX = 0, trackY = 0; bool tracking = false; char trackId[8] = "";
  Prop* findProp(const char* id) { for (auto& p : props) if (p.on && !strncmp(p.id, id, 7)) return &p; return nullptr; }
  void propShow(const char* id, const Sprite* sp, float x, float y, float scale, int mode) {
    Prop* p = findProp(id);
    if (!p) for (auto& q : props) if (!q.on) { p = &q; break; }
    if (!p) p = &props[0];
    *p = Prop(); p->on = true; strncpy(p->id, id, 7); p->spr = sp; p->x = p->tx = x; p->y = p->ty = y;
    p->scale = scale > 0 ? scale : 5; p->mode = mode; p->vis = mode == IN_NONE ? 1 : 0; p->visT = 1;
  }
  void propImg(const char* id, const Sprite* sp) { if (Prop* p = findProp(id)) p->spr = sp; }
  void propMove(const char* id, float x, float y, uint32_t ms, int ease, float arc) {
    Prop* p = findProp(id); if (!p) return;
    p->fx = p->x; p->fy = p->y; p->tx = x; p->ty = y; p->m0 = nowMs; p->mdur = ms ? ms : 1; p->ease = ease; p->arc = arc;
  }
  void propBob(const char* id, float amp, float ms) { if (Prop* p = findProp(id)) { p->bobA = amp; p->bobMs = ms > 50 ? ms : 800; } }
  void propHide(const char* id, int mode) {          // "*" = all of them
    for (auto& p : props) if (p.on && (!strcmp(id, "*") || !strncmp(p.id, id, 7))) {
      if (mode == IN_NONE) p.on = false; else { p.dying = true; p.visT = 0; p.mode = mode == IN_DROP ? IN_POP : mode; }
    }
  }
  void propTrack(const char* id) { strncpy(trackId, id ? id : "", 7); trackId[7] = 0; tracking = trackId[0] != 0; }
  bool propsBusy() const { for (auto& p : props) if (p.on) return true; return false; }
  const char* moodName() const { return cur >= 0 && cur < (int)moods.size() ? moods[cur].name.c_str() : ""; }
  bool isPlaying() const { return playing >= 0; }
  void sleepNow(uint32_t now) { if (!sleeping && findAnim("Yawn") >= 0 && findMood("asleep") >= 0) { sleeping = true; playByName("Yawn", now); } }
  // dirty rectangle of the last render (inclusive-exclusive), for the display push
  int dx0 = 0, dy0 = 0, dx1 = 0, dy1 = 0;

  int findMood(const std::string& n) const { for (size_t i = 0; i < moods.size(); i++) if (moods[i].name == n) return (int)i; return -1; }
  int findAnim(const std::string& n) const { for (size_t i = 0; i < anims.size(); i++) if (anims[i].name == n) return (int)i; return -1; }

  void begin(uint32_t nowMs) {
    int n = findMood("neutral"); if (n < 0) n = 0;
    if (moods.empty()) { Mood m; m.name = "neutral"; moods.push_back(m); }
    setMood(n);
    for (int i = 0; i < NPARAM; i++) { S[i] = T[i]; V[i] = 0; }
    for (int i = 0; i < 3; i++) { SCOL[i] = TCOL[i]; VCOL[i] = 0; }
    lastTouch = nowMs; nextAntic = nowMs + 7000; nextBlink = nowMs + 1500; nextSacc = nowMs + 1000;
  }

  // what is on screen now, for the speed report
  std::string nowName() const {
    if (playing >= 0 && playing < (int)anims.size()) return "anim " + anims[playing].name;
    if (sleeping) return "asleep";
    return cur >= 0 && cur < (int)moods.size() ? "mood " + moods[cur].name : "";
  }
  void setMood(int i) {
    if (i < 0 || i >= (int)moods.size()) return;
    cur = i; edit = moods[i]; playing = -1; sleeping = false; target(edit, ST_DEFAULT);
  }
  void playAnim(int i, uint32_t now) {
    if (i < 0 || i >= (int)anims.size() || anims[i].keys.empty()) return;
    playing = i; playT0 = now; playIdx = 0;
  }
  bool setMoodByName(const std::string& n) { int i = findMood(n); if (i < 0) return false; setMood(i); return true; }
  bool playByName(const std::string& n, uint32_t now) { int i = findAnim(n); if (i < 0) return false; playAnim(i, now); return true; }
  void burstByName(const std::string& n) { for (int i = 0; i < NFX; i++) if (n == FXNAME[i]) burst(i); }

  // a touch / button press: wake up, boop, or get dizzy when booped a lot
  void boop(uint32_t now) {
    bool wasAsleep = sleeping; touched(now); if (wasAsleep) return;
    int n = 0; for (int i = 0; i < 8; i++) { if (taps[i] && now - taps[i] < 1300) n++; }
    taps[tapI++ & 7] = now; n++;
    if (n >= 5 && findAnim("Dizzy shake") >= 0) { memset(taps, 0, sizeof(taps)); playByName("Dizzy shake", now); }
    else playByName("Boop", now);
  }
  // "Hey Notch": ears up. A quick pop upward (taller, a touch narrower) on the springs, so it bounces and settles.
  // k = 1 for a full wake, smaller for "did someone say my name?"
  void perk(float k) { V[Y] -= 7.5f * k; V[H] += 6.5f * k; V[W] -= 1.8f * k; }
  // jump most of the way to the new colour now (the colour spring alone takes ~1/3 s, which reads as lag)
  void colorKick(float k) { for (int i = 0; i < 3; i++) { SCOL[i] += (TCOL[i] - SCOL[i]) * k; VCOL[i] *= 1 - k; } }
  void touched(uint32_t now) {
    lastTouch = now; if (nextAntic < now + 9000) nextAntic = now + 9000;
    if (sleeping) { sleeping = false; playByName("Wake up", now); }
  }

  void update(uint32_t now, float dt) {
    // animation timeline
    if (playing >= 0) {
      Anim& a = anims[playing];
      uint32_t t = now - playT0;
      while (playing >= 0 && playIdx < (int)a.keys.size() && t >= a.keys[playIdx].t) {
        applyKey(a.keys[playIdx]); playIdx++;
        if (playIdx >= (int)a.keys.size()) {
          if (a.loop) { playT0 = now; playIdx = 0; }
          else { playing = -1; int as = findMood("asleep"); target(sleeping && as >= 0 ? moods[as] : edit, ST_DEFAULT); }
        }
      }
    }
    // personality: antics, boredom, sleep
    if (antics && playing < 0) {
      uint32_t quiet = now - lastTouch;
      if (!sleeping && sleepAfterMs && quiet > sleepAfterMs && findAnim("Yawn") >= 0 && findMood("asleep") >= 0) { sleeping = true; playByName("Yawn", now); }
      else if (!sleeping && now > nextAntic) {
        static const char* POOL[] = {"Look around","Curious tilt","Double blink","Wiggle","Squint smile","Happy hop"};
        int pick[6], np = 0; for (int i = 0; i < 6; i++) { int k = findAnim(POOL[i]); if (k >= 0) pick[np++] = k; }
        if (np) playAnim(pick[rand() % np], now);
        nextAntic = now + (uint32_t)frand(6000, 14000);
      }
    }
    // springs: tuned per 60 fps frame, so run as many 1/60 s steps as really passed (same speed at any fps)
    stepAcc += dt; steps = 0;
    while (stepAcc >= 16.67f && steps < 6) { stepAcc -= 16.67f; steps++;
      for (int i = 0; i < NPARAM; i++) { V[i] += (T[i] - S[i]) * stK; V[i] *= stD; S[i] += V[i]; }
      for (int i = 0; i < 3; i++) { VCOL[i] += (TCOL[i] - SCOL[i]) * .06f; VCOL[i] *= .7f; SCOL[i] += VCOL[i]; }
      // mouth: pops in with a little bounce when Notch starts talking, shrinks away after; opens fast, closes softer
      float want = mouthMode == 2 || (mouthMode == 1 && mouthOn) ? 1.f : 0.f;
      mAmtV += (want - mAmt) * .16f; mAmtV *= .72f; mAmt += mAmtV;
      mTk += ((mouthOn ? 1.f : 0.f) - mTk) * .22f;            // 0 = resting mouth, 1 = talking mouth
      const MouthRest& R = rest(sleeping ? std::string("asleep") : mouthMood);
      rS += (R.smile - rS) * .12f; rO += (R.open - rO) * .12f; rWd += (R.width - rWd) * .12f;
      rRd += (R.round - rRd) * .12f; rSk += (R.skew - rSk) * .12f; rDx += (R.dx - rDx) * .12f;
      float to = mouthOn ? clampf(mouthOpen, 0, 1) : 0;
      mO += (to - mO) * (to > mO ? .6f : .32f);
      mW += ((mouthOn ? mouthWide : 0) - mW) * .3f;
      mR += ((mouthOn ? mouthRound : 0) - mR) * .3f;
      for (auto& p : props) if (p.on) {          // props: pop / fade / drop in, and out again
        if (p.mode == IN_FADE) p.vis += (p.visT - p.vis) * .12f;
        else { p.visV += (p.visT - p.vis) * .2f; p.visV *= .64f; p.vis += p.visV; }
        if (p.dying && p.vis < .03f) p.on = false;
      }
      // overlay fades in and out
      if (overlay) { if (ovShown != overlay) { ovShown = overlay; ovT0 = now; } ovAmt += (1 - ovAmt) * .1f; }
      else { ovAmt += (0 - ovAmt) * .12f; if (ovAmt < .01f) { ovAmt = 0; ovShown = 0; } } }
    if (stepAcc > 100) stepAcc = 0;
    // idle life
    if (idleLife && playing < 0 && !sleeping) {
      if (now > nextBlink) { blinkAt = now; nextBlink = now + (uint32_t)(frand(1800, 5200) * (frand(0, 1) < .18f ? .08f : 1)); }
      if (now > nextSacc) {
        if (lookOn) { saccX = frand(-5, 5); saccY = frand(-3, 3); nextSacc = now + (uint32_t)frand(350, 1400); }   // tiny flicks: alive, still on you
        else { saccX = frand(-22, 22); saccY = frand(-12, 12); nextSacc = now + (uint32_t)frand(700, 3200); }
      }
    } else if (!idleLife) { saccX = saccY = 0; }
    if (blinkAt) { float q = (now - blinkAt) / 140.f; blink = q < .5f ? q * 2 : fmaxf(0, 2 - q * 2); if (q >= 1) { blinkAt = 0; blink = 0; } }
    // running effects
    emitT += dt;
    if (emitT > 240) {
      emitT = 0;
      for (int f = 0; f < NFX; f++) if (moodFx & (1u << f)) {
        if (f == FX_BLUSH) { bool has = false; for (auto& p : parts) if (p.f == FX_BLUSH) has = true; if (!has) spawn(f); }
        else if (f == FX_GLITCH || f == FX_SCAN || f == FX_SHOCK || f == FX_CONFETTI) { if (frand(0, 1) < .04f) burst(f); }
        else if (frand(0, 1) < .55f) spawn(f);
      }
    }
    shake = fmaxf(0, shake - dt * .02f);
    for (auto& s : shocks) { s.x += dt * .5f; s.y -= dt / 650.f; }
    for (size_t i = 0; i < shocks.size();) { if (shocks[i].y <= 0) shocks.erase(shocks.begin() + i); else i++; }
    if (scanT > 0) scanT -= dt / 900.f;
    if (glitchT > 0) glitchT--;
    nowMs = now; dtMs = dt;
    for (auto& p : props) if (p.on && p.mdur) {           // props gliding somewhere
      float q = clampf((float)(now - p.m0) / p.mdur, 0, 1), e = q;
      if (p.ease == EASE_IN) e = q * q; else if (p.ease == EASE_OUT) e = 1 - (1 - q) * (1 - q);
      else if (p.ease == EASE_INOUT) e = q * q * (3 - 2 * q);
      else if (p.ease == EASE_BOUNCE) { float u = q; if (u < .3636f) e = 7.5625f * u * u; else if (u < .7272f) { u -= .5454f; e = 7.5625f * u * u + .75f; }
        else if (u < .909f) { u -= .8181f; e = 7.5625f * u * u + .9375f; } else { u -= .9545f; e = 7.5625f * u * u + .984375f; } }
      p.x = p.fx + (p.tx - p.fx) * e; p.y = p.fy + (p.ty - p.fy) * e - p.arc * 4 * q * (1 - q);
      if (q >= 1) { p.mdur = 0; p.x = p.tx; p.y = p.ty; }
    }
    if (tracking) { Prop* t = findProp(trackId); if (t) { trackX = t->x; trackY = t->y + bobOf(*t); } else tracking = false; }
  }

  // ---- drawing a frame ----
  // prepare(): moves everything one frame on and works out the area that changed (dx0..dy1: this frame + last frame).
  // renderBand(): paints any part of that area into a small buffer, so the frame can be drawn in strips in fast
  // internal RAM and each strip sent while the next one is drawn. Call prepare() once, then renderBand() for each strip.
  void prepare() {
    fgx = S[GX] + saccX + lookX; fgy = S[GY] + saccY + lookY;
    float breathe = idleLife ? sinf(nowMs / 1100.f) * 3 : 0;
    float vsx = 1 + clampf(fabsf(V[GX]) * .012f, 0, .3f) - clampf(fabsf(V[Y]) * .006f, 0, .15f), vsy = 1 + clampf(fabsf(V[Y]) * .014f, 0, .35f);
    // robot hooks: swell with your voice, bounce (stretch up, squash down) with its own
    float pulse = 1 + clampf(listen, 0, 1) * .08f, tk = clampf(talk, 0, 1);
    vsx *= pulse * (1 - tk * .05f); vsy *= pulse * (1 + tk * .12f); breathe -= tk * 6;
    float sx = (shake ? frand(-shake, shake) : 0) + jx, sy = (shake ? frand(-shake, shake) : 0) + jy;
    // jelly: stretch along the way the face is sliding, squeeze across it
    float jsx = clampf(fabsf(jvx) * .0006f, 0, .3f), jsy = clampf(fabsf(jvy) * .0006f, 0, .3f);
    vsx *= 1 + jsx - jsy * .5f; vsy *= 1 + jsy - jsx * .5f;
    fcol = rgb(SCOL[0], SCOL[1], SCOL[2]);
    float cy = SC + S[Y] + fgy + breathe;
    eye(SC - S[GAP] / 2 + fgx, cy, -1, 1 - S[ASYM], vsx, vsy, sx, sy);
    eye(SC + S[GAP] / 2 + fgx, cy, 1, 1 + S[ASYM], vsx, vsy, sx, sy);
    mouthDrawn = mAmt > .03f;
    if (mouthDrawn) mouth(sx, sy, breathe);
    else epInit[2] = false;                       // next time it starts fresh from where it should be
    for (auto& p : parts) {
      p.vy += p.g * dtMs / 16; p.x += p.vx * dtMs / 16; p.y += p.vy * dtMs / 16; p.rot += .05f; p.life -= p.dec * dtMs / 16;
      if (p.f == FX_STARS) { p.a += .05f * dtMs / 16; p.x = SC + fgx + cosf(p.a) * 120; p.y = SC + S[Y] - 110 + sinf(p.a) * 26; }
    }
    for (size_t i = 0; i < parts.size();) { if (parts[i].life <= 0 || parts[i].y > SW + 40) parts.erase(parts.begin() + i); else i++; }
    if (glitchT > 0) {
      for (int i = 0; i < 7; i++) { GL[i][0] = (int)frand(0, SW - 44); GL[i][1] = (int)frand(6, 44); GL[i][2] = (int)frand(-34, 34); }
      glRy = frand(0, SW); glRh = frand(4, 22); glRc = frand(0, 1) < .5f ? 0xFF005A : 0x00FFE6;
    }
    // measure: run the drawing without painting, to get the box it covers
    measuring = true; bx0 = SW; by0 = SW; bx1 = 0; by1 = 0;
    drawAll();
    measuring = false;
    int nx0 = bx0, ny0 = by0, nx1 = bx1, ny1 = by1;
    if (nx1 <= nx0) { nx0 = ny0 = SC; nx1 = ny1 = SC + 2; }
    dx0 = mini(nx0, pbx0); dy0 = mini(ny0, pby0); dx1 = maxi(nx1, pbx1); dy1 = maxi(ny1, pby1);
    if (pbx1 <= pbx0) { dx0 = nx0; dy0 = ny0; dx1 = nx1; dy1 = ny1; }
    // even-aligned (the CO5300 wants even x/y and sizes)
    dx0 &= ~1; dy0 &= ~1; dx1 = mini(SW, (dx1 + 1) & ~1); dy1 = mini(SW, (dy1 + 1) & ~1);
    pbx0 = nx0; pby0 = ny0; pbx1 = nx1; pby1 = ny1;
  }
  // buf holds pixel (x0,y0); one row is `stride` pixels. Paints rows y0..y1, columns x0..x1 (cleared first).
  void renderBand(uint16_t* buf, int stride, int x0, int y0, int x1, int y1) {
    rb = buf; rstride = stride; cx0 = x0; cy0 = y0; cx1 = x1; cy1 = y1;
    for (int y = y0; y < y1; y++) memset(buf + (y - y0) * stride, 0, (x1 - x0) * 2);
    drawAll();
  }
  // whole-screen buffer (466*466): prepare, then repaint the changed area
  void render(uint16_t* fb, int = 0) {
    prepare();
    renderBand(fb + dy0 * SW + dx0, SW, dx0, dy0, dx1, dy1);
  }

  void burst(int f) {
    if (f == FX_GLITCH) { glitchT = 36; shake = fmaxf(shake, 5); return; }
    if (f == FX_SCAN) { scanT = 1; return; }
    if (f == FX_SHOCK) { shocks.push_back({18, 1}); shake = fmaxf(shake, 5); return; }
    static const int N[NFX] = {14, 8, 6, 1, 3, 5, 40, 70, 0, 1, 1, 1, 1, 8, 0, 0};
    for (int i = 0; i < N[f]; i++) spawn(f);
  }

 private:
  float S[NPARAM], V[NPARAM], T[NPARAM];
  float SCOL[3], VCOL[3], TCOL[3];
  float stK = STK[0], stD = STD[0];
  uint8_t shape = SH_ROUND;
  uint32_t moodFx = 0;
  Mood edit;
  int cur = 0, playing = -1, playIdx = 0;
  uint32_t playT0 = 0, lastTouch = 0, nextAntic = 0, nextBlink = 0, nextSacc = 0, blinkAt = 0, nowMs = 0;
  uint32_t taps[8] = {0}; int tapI = 0;
  bool sleeping = false;
  float blink = 0, saccX = 0, saccY = 0, emitT = 0, shake = 0, scanT = 0, dtMs = 16, stepAcc = 0;
  int steps = 1;
  int glitchT = 0;
  std::vector<Part> parts;
  std::vector<Pt> shocks;                  // x = radius, y = alpha
  Pt EP[3][NP], EV[3][NP]; bool epInit[3] = {false, false, false};   // 0, 1 = eyes, 2 = mouth
  int bx0 = 0, by0 = 0, bx1 = 0, by1 = 0, pbx0 = 0, pby0 = 0, pbx1 = 0, pby1 = 0;
  std::vector<Pt> unit; int unitSh = -1; float unitE = -1;
  struct ShapeCache { bool valid = false; int sh = -1, side = 0; float w = 0, h = 0, r = 0; Pt p[NP]; } shCache[2];
  // painting target (a band of the screen) and per-frame drawing state
  uint16_t* rb = nullptr; int rstride = SW, cx0 = 0, cy0 = 0, cx1 = SW, cy1 = SW; bool measuring = false;
  float fgx = 0, fgy = 0; uint32_t fcol = 0xFFFFFF;
  struct Ed { float y0, y1, x0, k; int8_t d; };
  Ed EE[3][NP]; int EM[3] = {0, 0, 0}; int EBX[3][4];
  // mouth and overlay state (smoothed per 60 fps step)
  float mAmt = 0, mAmtV = 0, mO = 0, mW = 0, mR = 0, mTk = 0; bool mouthDrawn = false;
  // the resting mouth of the current mood (smoothed): smile (-1 frown .. 1 big smile), open, width, round,
  // skew (one corner up: a smirk), dx (sideways)
  float rS = .3f, rO = 0, rWd = 1, rRd = 0, rSk = 0, rDx = 0;
  std::string mouthMood = "neutral"; int restIdx = -1; std::string restFor;
  float ovAmt = 0; uint8_t ovShown = 0; uint32_t ovT0 = 0;
  int GL[7][3]; float glRy = 0, glRh = 0; uint32_t glRc = 0;
  inline uint16_t* px(int x, int y) { return rb + (y - cy0) * rstride + (x - cx0); }
  void drawAll() {
    fillEye(0); fillEye(1);
    if (mouthDrawn) fillEye(2);
    if (ovAmt > .01f) drawOverlay();
    for (auto& p : props) if (p.on && p.spr) drawProp(p);
    // effects (not scaled, like the studio)
    for (auto& s : shocks) ring(SC, SC, s.x, 4, 0xFFFFFF, s.y * .8f);
    for (auto& p : parts) drawPart(p, fgx + jx, fgy + jy);
    if (scanT > 0) rect(0, (1 - scanT) * SW, SW, 8, 0x78F0FF, .5f);
    if (glitchT > 0) glitch();
  }

  static int mini(int a, int b) { return a < b ? a : b; }
  static int maxi(int a, int b) { return a > b ? a : b; }
  static uint32_t rgb(float r, float g, float b) { return ((uint32_t)clampf(r, 0, 255) << 16) | ((uint32_t)clampf(g, 0, 255) << 8) | (uint32_t)clampf(b, 0, 255); }

  void target(const Mood& o, int st) {
    if (!o.name.empty()) mouthMood = o.name;
    memcpy(T, o.p, sizeof(T));
    TCOL[0] = (o.color >> 16) & 255; TCOL[1] = (o.color >> 8) & 255; TCOL[2] = o.color & 255;
    shape = o.shape < NSHAPE ? o.shape : (uint8_t)SH_ROUND;
    moodFx = o.fx & ~fxBlock;
    if (!(moodFx & (1u << FX_BLUSH))) for (size_t i = 0; i < parts.size();) { if (parts[i].f == FX_BLUSH) parts.erase(parts.begin() + i); else i++; }
    int si = (st >= 0 && st < (int)NSTIFF) ? st : 0; stK = STK[si]; stD = STD[si];
  }
  Mood fromTarget() const {
    Mood o; memcpy(o.p, T, sizeof(T)); o.shape = shape; o.fx = moodFx;
    o.color = rgb(TCOL[0], TCOL[1], TCOL[2]); return o;
  }
  void applyKey(const Key& k) {
    Mood o;
    int as = findMood("asleep");
    if (k.mood >= 0 && k.mood < (int)moods.size()) o = moods[k.mood];
    else if (k.setMask || k.shape >= 0 || k.color >= 0) o = fromTarget();
    else o = (sleeping && as >= 0) ? moods[as] : edit;
    for (int i = 0; i < NPARAM; i++) if (k.setMask & (1u << i)) o.p[i] = k.set[i];
    if (k.shape >= 0) o.shape = k.shape;
    if (k.color >= 0) o.color = (uint32_t)k.color;
    target(o, k.stiff);
    if (k.kickY) V[Y] += k.kickY * .25f;
    if (k.blink) blinkAt = nowMs ? nowMs : 1;
    if (k.shake > shake) shake = k.shake;
    for (int f = 0; f < NFX; f++) if (k.fx & (1u << f) & ~fxBlock) burst(f);
  }

  // ---------------- eye outlines ----------------
  static void resample(const std::vector<Pt>& in, Pt* out) {
    int n = in.size(); static float d[512]; if (n > 511) n = 511;
    d[0] = 0; for (int i = 1; i < n; i++) d[i] = d[i - 1] + hypotf(in[i].x - in[i - 1].x, in[i].y - in[i - 1].y);
    float tot = d[n - 1] + hypotf(in[0].x - in[n - 1].x, in[0].y - in[n - 1].y); d[n] = tot;
    int j = 0;
    for (int i = 0; i < NP; i++) {
      float s = tot * i / NP;
      while (j < n - 1 && d[j + 1] < s) j++;
      const Pt& a = in[j]; const Pt& b = in[(j + 1) % n];
      float seg = d[j + 1] - d[j]; if (seg <= 0) seg = 1;
      float f = (s - d[j]) / seg;
      out[i] = {a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f};
    }
  }
  static void rotStart(Pt* p) {
    int best = 0; float bv = 1e9f;
    for (int i = 0; i < NP; i++) { float v = p[i].y - fabsf(p[i].x) * .01f; if (v < bv) { bv = v; best = i; } }
    Pt tmp[NP]; for (int i = 0; i < NP; i++) tmp[i] = p[(i + best) % NP]; memcpy(p, tmp, sizeof(tmp));
  }
  static void strokeOutline(const std::vector<Pt>& cl, float th, std::vector<Pt>& out) {
    int n = cl.size(); std::vector<Pt> L(n), Rr(n);
    for (int i = 0; i < n; i++) {
      const Pt& a = cl[i > 0 ? i - 1 : 0]; const Pt& b = cl[i < n - 1 ? i + 1 : n - 1];
      float nx = -(b.y - a.y), ny = b.x - a.x, l = hypotf(nx, ny); if (l == 0) l = 1; nx /= l; ny /= l;
      L[i] = {cl[i].x + nx * th / 2, cl[i].y + ny * th / 2}; Rr[i] = {cl[i].x - nx * th / 2, cl[i].y - ny * th / 2};
    }
    auto cap = [&](const Pt& c, float from, float ox, float oy) {
      float mid = from + PIF / 2, sg = (cosf(mid) * ox + sinf(mid) * oy < 0) ? -1 : 1;
      for (int k = 1; k < 8; k++) { float a = from + sg * PIF * k / 8; out.push_back({c.x + cosf(a) * th / 2, c.y + sinf(a) * th / 2}); }
    };
    out.clear();
    for (auto& p : L) out.push_back(p);
    const Pt& e = cl[n - 1]; const Pt& e2 = cl[n - 2]; const Pt& s = cl[0]; const Pt& s2 = cl[1];
    cap(e, atan2f(L[n - 1].y - e.y, L[n - 1].x - e.x), e.x - e2.x, e.y - e2.y);
    for (int i = n - 1; i >= 0; i--) out.push_back(Rr[i]);
    cap(s, atan2f(Rr[0].y - s.y, Rr[0].x - s.x), s.x - s2.x, s.y - s2.y);
  }
  void shapePts(int sh, float w, float h, float r, int side, Pt* out) {
    std::vector<Pt> p; const int n = 200;
    // round, diamond, dot and heart scale straight with w and h: the curve is made once at size 1 and only stretched
    if (sh == SH_ROUND || sh == SH_DIAMOND || sh == SH_DOT || sh == SH_HEART) {
      float e = sh == SH_DIAMOND ? 1 : (sh == SH_DOT ? 2 : 2 + (1 - r) * 5);
      if (unitSh != sh || unitE != e) {
        unit.clear();
        for (int i = 0; i < n; i++) {
          if (sh == SH_HEART) { float t = 2 * PIF * i / n, s = sinf(t), x = 16 * s * s * s,
            y = -(13 * cosf(t) - 5 * cosf(2 * t) - 2 * cosf(3 * t) - cosf(4 * t)); unit.push_back({x / 34, y / 32 + .06f}); }
          else { float t = -PIF / 2 + 2 * PIF * i / n, c = cosf(t), s = sinf(t);
            unit.push_back({.5f * copysignf(powf(fabsf(c), 2 / e), c), .5f * copysignf(powf(fabsf(s), 2 / e), s)}); }
        }
        unitSh = sh; unitE = e;
      }
      float sx = w, sy = h; if (sh == SH_DOT) sx = sy = fminf(w, h) * .6f;
      p.resize(n); for (int i = 0; i < n; i++) p[i] = {unit[i].x * sx, unit[i].y * sy};
      resample(p, out); if (sh == SH_HEART) rotStart(out); return;
    }
    if (sh == SH_STAR) {
      float a0 = -PIF / 2 + sinf(nowMs / 260.f) * .18f;
      for (int i = 0; i < 10; i++) { float a = a0 + i * PIF / 5, q = i % 2 ? .42f : 1; p.push_back({cosf(a) * w * .55f * q, sinf(a) * h * .55f * q}); }
      resample(p, out); rotStart(out); return;
    }
    if (sh == SH_X || sh == SH_PLUS) {
      float a = w * .5f, b = fmaxf(9, w * .13f);
      float pl[12][2] = {{-b,-a},{b,-a},{b,-b},{a,-b},{a,b},{b,b},{b,a},{-b,a},{-b,b},{-a,b},{-a,-b},{-b,-b}};
      float ro = sh == SH_X ? PIF / 4 : 0;
      for (auto& q : pl) p.push_back({q[0] * cosf(ro) - q[1] * sinf(ro), (q[0] * sinf(ro) + q[1] * cosf(ro)) * h / w});
      resample(p, out); rotStart(out); return;
    }
    std::vector<Pt> cl; float th = fmaxf(18, fminf(w, h) * (sh == SH_ARC ? .3f : .42f));
    if (sh == SH_CHEVRON || sh == SH_CARET) {
      const int m = 24; bool up = sh == SH_CARET;
      for (int i = 0; i <= m; i++) { float t = (float)i / m, x = -w / 2 + w * t, k = 1 - fabsf(2 * t - 1), yy = (up ? -1 : 1) * (k - .5f) * h * .55f;
        if (sh == SH_CHEVRON) cl.push_back({side * (-yy * .9f), x * h / w * .8f}); else cl.push_back({x, yy}); }
      std::vector<Pt> sm = cl; for (int i = 1; i < m; i++) sm[i] = {(cl[i - 1].x + cl[i].x * 2 + cl[i + 1].x) / 4, (cl[i - 1].y + cl[i].y * 2 + cl[i + 1].y) / 4};
      cl = sm;
    } else if (sh == SH_ARC) {
      for (int i = 0; i <= 24; i++) { float a = PIF * 1.1f + PIF * .8f * i / 24; cl.push_back({cosf(a) * w * .48f, sinf(a) * h * .55f + h * .3f}); }
    } else if (sh == SH_LINE) {
      for (int i = 0; i <= 24; i++) cl.push_back({-w / 2 + w * i / 24, 0}); th = fmaxf(14, h);
    } else if (sh == SH_SPIRAL) {
      float ro = nowMs / 170.f * side, Rd = fminf(w, h) * .5f;
      for (int i = 0; i <= 80; i++) { float a = i / 80.f * PIF * 5, q = .12f * Rd + i / 80.f * Rd * .88f; cl.push_back({cosf(a + ro) * q, sinf(a + ro) * q}); }
      th = fmaxf(9, Rd * .2f);
    }
    std::vector<Pt> o; strokeOutline(cl, th, o); resample(o, out); rotStart(out);
  }

  void eye(float cx, float cy, int side, float sc, float vsx, float vsy, float sx, float sy) {
    int idx = side < 0 ? 0 : 1;
    float w = S[W] * sc * (1 - S[SQUASH] * .5f) * vsx, h = S[H] * sc * (1 + S[SQUASH]) * vsy;
    float wk = side < 0 ? fmaxf(0, -S[WINK]) : fmaxf(0, S[WINK]);
    float close = fmaxf(blink * .94f, wk * .92f);
    float look = clampf((S[GX] + saccX + lookX) / 90, -1, 1); w *= 1 - fabsf(look) * .12f; float persp = 1 + look * side * .1f; w *= persp; h *= persp;
    Pt pts[NP];
    { // the outline only changes when its size or shape changes: reuse it otherwise
      float cw = fmaxf(4, w), ch = fmaxf(4, h); ShapeCache& k = shCache[idx];
      if (!k.valid || k.sh != shape || shape == SH_STAR || k.side != side || fabsf(k.w - cw) > .05f || fabsf(k.h - ch) > .05f || fabsf(k.r - S[R]) > .002f) {
        shapePts(shape, cw, ch, S[R], side, k.p); k.valid = true; k.sh = shape; k.side = side; k.w = cw; k.h = ch; k.r = S[R];
      }
      memcpy(pts, k.p, sizeof(pts));
    }
    float top = -h / 2 + S[LIDT] * h, sl = -S[SLANT] * side, lb = S[LIDB];   // slant + = inner corners down (angry), - = inner corners up (sad)
    for (int i = 0; i < NP; i++) {
      float x = pts[i].x, y = pts[i].y, nx = x / (w / 2 > 0 ? w / 2 : 1);
      if (S[LIDT] > .01f) { float yt = top + sl * nx * .5f; if (y < yt) y = yt; }
      if (lb > .01f) { float yb = h / 2 - lb * h * 1.45f * (1 - .55f * nx * nx); if (y > yb) y = yb; }
      if (close > 0) y = y * (1 - close) + (close > .5f ? h * .12f : 0) * close;
      pts[i] = {x, y};
    }
    float ro = S[ROT] * side * PIF / 180, cr = cosf(ro), srr = sinf(ro);
    float tl = S[TILT] * PIF / 180, ct = cosf(tl), st = sinf(tl);
    for (int i = 0; i < NP; i++) {
      float x = cx + pts[i].x * cr - pts[i].y * srr, y = cy + pts[i].x * srr + pts[i].y * cr;
      // layout: scale and tilt around the screen centre, then shake (same order as the studio)
      float ux = (x - SC) * LAYOUT_SCALE, uy = (y - SC) * LAYOUT_SCALE;
      pts[i] = {SC + sx + ux * ct - uy * st, SC + sy + ux * st + uy * ct};
    }
    Pt* C = EP[idx]; Pt* Vv = EV[idx];
    if (!epInit[idx]) { memcpy(C, pts, sizeof(pts)); memset(Vv, 0, sizeof(Pt) * NP); epInit[idx] = true; }
    else for (int k = 0; k < steps; k++) for (int i = 0; i < NP; i++) {
      Vv[i].x += (pts[i].x - C[i].x) * .32f; Vv[i].x *= .6f; C[i].x += Vv[i].x;
      Vv[i].y += (pts[i].y - C[i].y) * .32f; Vv[i].y *= .6f; C[i].y += Vv[i].y;
    }
    buildEdges(idx, C, NP);
  }

  // ---------------- the mouth (robot) ----------------
  // One closed outline of NP points: the top lip left to right, then the bottom lip right to left, around a gentle
  // smile curve. Closed it's a soft line; open, the top lifts a little and the bottom drops more (a "D").
  // Wide sounds stretch it sideways and flatten it, round ones pull it narrower and taller. Same jelly springs as the
  // eyes (a bit stiffer, so it keeps up with the words).
  // each mood's resting mouth (when Notch isn't talking). Unknown moods (your own from the studio) get a soft smile.
  struct MouthRest { const char* mood; float smile, open, width, round, skew, dx; };
  const MouthRest& rest(const std::string& name) {
    static const MouthRest T[] = {
      {"neutral", .3f, 0, 1, 0, 0, 0},       {"happy", .75f, 0, 1, 0, 0, 0},      {"joy", .85f, .45f, 1.05f, 0, 0, 0},
      {"content", .5f, 0, .8f, 0, 0, 0},     {"pill", .3f, 0, .9f, 0, 0, 0},      {"blink", .3f, 0, 1, 0, 0, 0},
      {"sad", -.75f, 0, .62f, 0, 0, 0},      {"cry", -.85f, .25f, .7f, .2f, 0, 0}, {"angry", -.12f, 0, 1.05f, 0, 0, 0},
      {"furious", -.3f, .32f, 1.1f, 0, 0, 0}, {"surprised", 0, .55f, .5f, 1, 0, 0}, {"scared", -.3f, .35f, .65f, .6f, 0, 0},
      {"sleepy", .05f, 0, .55f, 0, 0, 0},    {"asleep", 0, .2f, .35f, 1, 0, 0},   {"suspicious", .05f, 0, .7f, 0, .6f, 10},
      {"smug", .45f, 0, .9f, 0, .7f, 12},    {"bored", -.05f, 0, .6f, 0, -.2f, 0}, {"look left", .3f, 0, .9f, 0, 0, -10},
      {"look right", .3f, 0, .9f, 0, 0, 10}, {"look up", .3f, .08f, .8f, .4f, 0, 0}, {"curious", 0, .15f, .5f, .7f, 0, 0},
      {"confused", -.15f, 0, .7f, 0, -.6f, -6}, {"dizzy", 0, .25f, .6f, .5f, .4f, 0}, {"love", .8f, 0, .9f, 0, 0, 0},
      {"excited", .9f, .55f, 1.05f, 0, 0, 0}, {"wink", .7f, 0, .9f, 0, .25f, 4},  {"listening", .2f, .08f, .7f, .5f, 0, 0},
      {"talking", .3f, 0, 1, 0, 0, 0},       {"thinking", -.05f, 0, .5f, 0, .55f, 14}, {"shy", .45f, 0, .5f, 0, 0, 0},
      {"squint", .5f, 0, 1, 0, 0, 0},        {"dead", 0, 0, .8f, 0, 0, 0},
    };
    static const MouthRest DEF = {"", .3f, 0, 1, 0, 0, 0};
    if (name != restFor) {                   // cache the lookup: the name only changes with the mood
      restFor = name; restIdx = -1;
      for (int i = 0; i < (int)(sizeof(T) / sizeof(T[0])); i++) if (name == T[i].mood) { restIdx = i; break; }
    }
    return restIdx >= 0 ? T[restIdx] : DEF;
  }

  // One closed outline of NP points: the top lip left to right, then the bottom lip right to left, around a curve
  // (a smile, or a frown when it bends the other way). Closed it's a soft line; open, the top lifts a little and the
  // bottom drops more (a "D"). Wide sounds stretch it sideways and flatten it, round ones pull it narrower and taller.
  // Resting, each mood has its own mouth; talking, the voice drives it (the mood still bends it a little).
  // Same jelly springs as the eyes (a bit stiffer, so it keeps up with the words).
  void mouth(float sx, float sy, float breathe) {
    const int HALF = NP / 2;
    float amt = clampf(mAmt, 0, 1.25f), tk = clampf(mTk, 0, 1);
    float open = clampf(rO * (1 - tk) + mO * tk, 0, 1);
    float wd = clampf(mW * tk, 0, 1), rd = clampf(rRd * (1 - tk) + mR * tk, 0, 1);
    float widthK = rWd * (1 - tk) + 1 * tk;
    float skew = rSk * (1 - tk), dx = rDx * (1 - tk);
    if (ovShown == 2) dx += sinf(nowMs / 420.f) * 4 * ovAmt;      // thinking: "hmm", side to side
    float cxm = SC + S[MX] + dx + fgx * .6f;
    float cym = SC + S[Y] + S[MY] * .9f + fgy * .5f + breathe * .5f;
    float halfW = (S[MW] * .5f + 30) * widthK * (1 + .3f * wd - .38f * rd) * amt;
    float openH = 46 * open * (1 - .35f * wd + .25f * rd) * amt;
    float lift = openH * (.32f + .14f * rd), drop = openH - lift;
    float th = 5.5f * fmaxf(amt, .35f) * (1 - .4f * open);          // half the thickness of the closed line
    float smile = rS * (1 - .25f * tk) * 17 * (1 - .75f * open) * amt;  // + = smile (middle lower), - = frown
    Pt pts[NP];
    for (int i = 0; i < HALF; i++) {
      float u = -1 + 2.f * i / (HALF - 1), prof = sqrtf(fmaxf(0, 1 - u * u)), taper = powf(fmaxf(0, 1 - u * u), .25f);
      float c = smile * (1 - u * u) - skew * 8 * u;                 // skew lifts the right corner (a smirk)
      pts[i] = {cxm + halfW * u, cym + c - th * taper - lift * prof};                       // top lip
      float v = -u, cv = smile * (1 - v * v) - skew * 8 * v;
      pts[HALF + i] = {cxm + halfW * v, cym + cv + th * taper + drop * prof};               // bottom lip, back
    }
    float tl = S[TILT] * PIF / 180, ct = cosf(tl), st = sinf(tl);
    for (int i = 0; i < NP; i++) {
      float ux = (pts[i].x - SC) * LAYOUT_SCALE, uy = (pts[i].y - SC) * LAYOUT_SCALE;
      pts[i] = {SC + sx + ux * ct - uy * st, SC + sy + ux * st + uy * ct};
    }
    Pt* C = EP[2]; Pt* Vv = EV[2];
    if (!epInit[2]) { memcpy(C, pts, sizeof(pts)); memset(Vv, 0, sizeof(Pt) * NP); epInit[2] = true; }
    else for (int k = 0; k < steps; k++) for (int i = 0; i < NP; i++) {
      Vv[i].x += (pts[i].x - C[i].x) * .45f; Vv[i].x *= .5f; C[i].x += Vv[i].x;
      Vv[i].y += (pts[i].y - C[i].y) * .45f; Vv[i].y *= .5f; C[i].y += Vv[i].y;
    }
    buildEdges(2, C, NP);
  }

  // ---------------- overlays (robot): connecting to Wi-Fi, thinking ----------------
  static uint32_t scaleCol(uint32_t c, float k) {
    k = clampf(k, 0, 1);
    return ((uint32_t)(((c >> 16) & 255) * k) << 16) | ((uint32_t)(((c >> 8) & 255) * k) << 8) | (uint32_t)((c & 255) * k);
  }
  void drawOverlay() {
    float t = (nowMs - ovT0) / 1000.f, a = clampf(ovAmt, 0, 1);
    float ox = jx * .5f, oy = jy * .5f;
    if (ovShown == 1) {
      // Wi-Fi: a dot and three arcs above the eyes; a soft wave of light runs from the dot outwards, over and over
      float cx = SC + ox, cy = SC - 112 + oy, p = fmodf(t, 1.7f) / 1.7f;
      for (int k = 0; k < 4; k++) {
        float lit = clampf(1 - fabsf(p * 5.2f - k - .6f) * .85f, 0, 1);
        uint32_t col = scaleCol(fcol, (.2f + .8f * lit) * a);
        if (k == 0) { disc(cx, cy, 6, col); continue; }
        float R = 15.f * k + 4;
        int n = (int)(R * 1.57f / 2.6f) + 2;                 // a dot every ~2.6 px along a quarter circle
        for (int i = 0; i <= n; i++) {
          float ang = -2.356f + 1.571f * i / n;
          disc(cx + cosf(ang) * R, cy + sinf(ang) * R, 3.6f, col);
        }
      }
    } else if (ovShown == 2) {
      // thinking: three small lights orbiting above the eyes, each with a fading tail; the far side of the orbit is
      // smaller and dimmer, so it reads as round, like a little thought spinning
      float cx = SC + ox, cy = SC - 168 + oy;              // above where the eyes go when they look up
      for (int k = 0; k < 3; k++) {
        for (int j = 5; j >= 0; j--) {                       // tail first, head last
          float ang = t * 2 * PIF / 1.5f + k * 2 * PIF / 3 - j * .16f;
          float depth = (sinf(ang) + 1) * .5f;                // 0 = far side, 1 = near side
          float r = (3.2f + 4.6f * depth) * (1 - j * .12f);
          float lit = (.5f + .5f * depth) * (1 - j * .14f);
          disc(cx + cosf(ang) * 44, cy + sinf(ang) * 14, r, scaleCol(fcol, lit * a));
        }
      }
    }
  }
  float bobOf(const Prop& p) const { return p.bobA ? p.bobA * sinf(nowMs * 2 * PIF / p.bobMs) : 0; }
  void drawProp(const Prop& p) {
    const Sprite& sp = *p.spr; if (!sp.w || !sp.h || !sp.px) return;
    float v = clampf(p.vis, 0, 1.3f);
    float cell = p.scale * (p.mode == IN_POP ? v : 1), alpha = p.mode == IN_FADE ? clampf(v, 0, 1) : 1;
    if (cell < .3f || alpha < .02f) return;
    float cx = SC + p.x + jx * .3f, cy = SC + p.y + bobOf(p) + jy * .3f;
    if (p.mode == IN_DROP) cy -= (1 - clampf(v, 0, 1)) * 110;
    float x0 = cx - sp.w * cell / 2, y0 = cy - sp.h * cell / 2;
    if (measuring) { touchBox((int)x0 - 1, (int)y0 - 1, (int)(x0 + sp.w * cell) + 2, (int)(y0 + sp.h * cell) + 2); return; }
    if (y0 + sp.h * cell < cy0 || y0 > cy1 || x0 + sp.w * cell < cx0 || x0 > cx1) return;   // not in this strip
    for (int j = 0; j < sp.h; j++) {
      float yy = y0 + j * cell; if (yy + cell < cy0 || yy > cy1) continue;
      const uint8_t* row = sp.px + j * sp.w;
      for (int i = 0; i < sp.w; i++) if (row[i]) rect(x0 + i * cell, yy, cell + .35f, cell + .35f, sp.pal[row[i] & 15], alpha);
    }
  }

  // anti-aliased filled circle (solid colour: overlapping discs of one colour don't get brighter)
  void disc(float cx, float cy, float r, uint32_t col) {
    int y0 = (int)floorf(cy - r - 1), y1 = (int)ceilf(cy + r + 1), x0 = (int)floorf(cx - r - 1), x1 = (int)ceilf(cx + r + 1);
    if (measuring) { touchBox(x0, y0, x1, y1); return; }
    y0 = maxi(y0, cy0); y1 = mini(y1, cy1); x0 = maxi(x0, cx0); x1 = mini(x1, cx1);
    if (x1 <= x0 || y1 <= y0) return;
    uint16_t c565 = to565(col);
    for (int y = y0; y < y1; y++) {
      uint16_t* row = px(0, y); float dy = y + .5f - cy;
      for (int x = x0; x < x1; x++) {
        float dx = x + .5f - cx, cv = r + .5f - sqrtf(dx * dx + dy * dy);
        if (cv <= 0) continue;
        if (cv >= 1) row[x] = c565; else blend565(row + x, c565, (int)(cv * 32 + .5f));
      }
    }
  }

  // ---------------- drawing ----------------
  void touchBox(int x0, int y0, int x1, int y1) {
    if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0; if (x1 > SW) x1 = SW; if (y1 > SW) y1 = SW;
    if (x0 < bx0) bx0 = x0; if (y0 < by0) by0 = y0; if (x1 > bx1) bx1 = x1; if (y1 > by1) by1 = y1;
  }
  static inline uint16_t to565(uint32_t c) { return ((c >> 8) & 0xF800) | ((c >> 5) & 0x07E0) | ((c >> 3) & 0x001F); }
  static inline void blend565(uint16_t* px, uint16_t fg, int a) {          // a: 0..32
    if (a <= 0) return; if (a >= 32) { *px = fg; return; }
    uint32_t b = *px; b = (b | (b << 16)) & 0x07E0F81F; uint32_t f = (fg | ((uint32_t)fg << 16)) & 0x07E0F81F;
    uint32_t r = ((((f - b) * a) >> 5) + b) & 0x07E0F81F; *px = (uint16_t)(r | (r >> 16));
  }
  static inline void blend(uint16_t* px, uint32_t col, float a) { blend565(px, to565(col), (int)(a * 32 + .5f)); }
  // anti-aliased polygon fill: 4 sub-scanlines per row, exact horizontal coverage.
  // The edges are sorted once per frame; each band then only looks at the edges crossing its rows.
  void buildEdges(int idx, const Pt* p, int n) {
    float minx = 1e9f, maxx = -1e9f, miny = 1e9f, maxy = -1e9f;
    for (int i = 0; i < n; i++) { minx = fminf(minx, p[i].x); maxx = fmaxf(maxx, p[i].x); miny = fminf(miny, p[i].y); maxy = fmaxf(maxy, p[i].y); }
    int* b = EBX[idx];
    b[0] = (int)floorf(minx); b[2] = (int)ceilf(maxx) + 1; b[1] = (int)floorf(miny); b[3] = (int)ceilf(maxy) + 1;
    if (b[0] < 0) b[0] = 0; if (b[1] < 0) b[1] = 0; if (b[2] > SW) b[2] = SW; if (b[3] > SW) b[3] = SW;
    Ed* es = EE[idx]; int m = 0;
    for (int i = 0; i < n && m < NP; i++) {
      const Pt& a = p[i]; const Pt& c = p[(i + 1) % n];
      if (a.y == c.y) continue;
      Ed e; if (a.y < c.y) { e.y0 = a.y; e.y1 = c.y; e.x0 = a.x; e.d = 1; } else { e.y0 = c.y; e.y1 = a.y; e.x0 = c.x; e.d = -1; }
      e.k = (c.x - a.x) / (c.y - a.y);
      int j = m - 1; while (j >= 0 && es[j].y0 > e.y0) { es[j + 1] = es[j]; j--; } es[j + 1] = e; m++;
    }
    EM[idx] = m;
  }
  void fillEye(int idx) {
    const int* b = EBX[idx];
    if (b[2] <= b[0] || b[3] <= b[1]) return;
    if (measuring) { touchBox(b[0], b[1], b[2], b[3]); return; }
    int x0 = maxi(b[0], cx0), x1 = mini(b[2], cx1), y0 = maxi(b[1], cy0), y1 = mini(b[3], cy1);
    if (x1 <= x0 || y1 <= y0) return;
    const Ed* es = EE[idx]; int m = EM[idx];
    static float cov[SW]; float xs[64]; int8_t wd[64];
    int act[64], na = 0, nextE = 0;
    uint16_t c565 = to565(fcol); uint32_t c2 = c565 | ((uint32_t)c565 << 16);
    float sa[4][8], sb[4][8]; int ns[4];
    for (int y = y0; y < y1; y++) {
      // 1. spans covered on each of the 4 sub-rows
      for (int s = 0; s < 4; s++) {
        float ys = y + (s + .5f) / 4; int nx = 0; ns[s] = 0;
        while (nextE < m && es[nextE].y0 <= ys) { if (es[nextE].y1 > ys && na < 64) act[na++] = nextE; nextE++; }
        for (int q = 0; q < na;) {
          const Ed& e = es[act[q]];
          if (e.y1 <= ys) { act[q] = act[--na]; continue; }
          if (nx < 64) { xs[nx] = e.x0 + (ys - e.y0) * e.k; wd[nx++] = e.d; }
          q++;
        }
        for (int i = 1; i < nx; i++) { float v = xs[i]; int8_t dv = wd[i]; int j = i - 1; while (j >= 0 && xs[j] > v) { xs[j + 1] = xs[j]; wd[j + 1] = wd[j]; j--; } xs[j + 1] = v; wd[j + 1] = dv; }
        // non-zero winding (self-overlapping outlines, like the ^ corner, stay solid)
        int wsum = 0; float spanStart = 0;
        for (int i = 0; i < nx; i++) {
          int before = wsum; wsum += wd[i];
          if (before == 0 && wsum != 0) { spanStart = xs[i]; continue; }
          if (before == 0 || wsum != 0) continue;
          float a = fmaxf(spanStart, x0), bb = fminf(xs[i], x1); if (bb <= a) continue;
          if (ns[s] < 8) { sa[s][ns[s]] = a; sb[s][ns[s]] = bb; ns[s]++; }
        }
      }
      int lo = x1, hi = x0;
      for (int s = 0; s < 4; s++) for (int k = 0; k < ns[s]; k++) { lo = mini(lo, (int)sa[s][k]); hi = maxi(hi, (int)sb[s][k] + 1); }
      if (hi > x1) hi = x1;
      if (lo >= hi) continue;
      // 2. middles that every sub-row covers fully are written straight, with no maths per pixel.
      //    Span k of each sub-row covers [ia+1, ib), so the overlap of those over the 4 sub-rows is solid.
      int IL[8], IR[8], ni = 0;
      if (ns[0] > 0 && ns[0] == ns[1] && ns[1] == ns[2] && ns[2] == ns[3]) {
        for (int k = 0; k < ns[0]; k++) {
          int L = 0, Rr = SW;
          for (int s = 0; s < 4; s++) { L = maxi(L, (int)sa[s][k] + 1); Rr = mini(Rr, (int)sb[s][k]); }
          if (Rr > L + 1 && (ni == 0 || L >= IR[ni - 1])) { IL[ni] = L; IR[ni] = Rr; ni++; }
        }
      }
      // 3. coverage for the edge pixels only
      memset(cov + lo, 0, sizeof(float) * (hi - lo));
      for (int s = 0; s < 4; s++) for (int k = 0; k < ns[s]; k++) {
        float a = sa[s][k], bb = sb[s][k]; int ia = (int)a, ib = (int)bb;
        if (ia == ib) { cov[ia] += (bb - a) * .25f; continue; }
        cov[ia] += (ia + 1 - a) * .25f;
        int q = ia + 1, e1 = mini(ib, x1);
        for (int t = 0; t < ni && q < e1; t++) {
          if (IR[t] <= q) continue;
          if (IL[t] >= e1) break;
          for (; q < IL[t]; q++) cov[q] += .25f;
          if (q < IR[t]) q = IR[t];
        }
        for (; q < e1; q++) cov[q] += .25f;
        if (ib < x1) cov[ib] += (bb - ib) * .25f;
      }
      uint16_t* row = px(0, y);
      int x = lo;
      for (int t = 0; t <= ni; t++) {
        int e = t < ni ? IL[t] : hi;
        for (; x < e; x++) { float cv = cov[x]; if (cv > 0.015f) blend565(row + x, c565, (int)(cv * 32 + .5f)); }
        if (t == ni) break;
        int r2 = IR[t];
        if ((x & 1) && x < r2) row[x++] = c565;   // band rows start 4-byte aligned and x0 is even
        uint32_t* w32 = (uint32_t*)(row + x); int n2 = (r2 - x) / 2;
        for (int q2 = 0; q2 < n2; q2++) w32[q2] = c2;
        x += n2 * 2; if (x < r2) row[x++] = c565;
      }
    }
  }
  void rect(float x, float y, float w, float h, uint32_t col, float a) {
    int ix0 = (int)x, iy0 = (int)y, ix1 = (int)(x + w + .5f), iy1 = (int)(y + h + .5f);
    if (ix0 < 0) ix0 = 0; if (iy0 < 0) iy0 = 0; if (ix1 > SW) ix1 = SW; if (iy1 > SW) iy1 = SW; if (ix1 <= ix0 || iy1 <= iy0) return;
    if (measuring) { touchBox(ix0, iy0, ix1, iy1); return; }
    ix0 = maxi(ix0, cx0); iy0 = maxi(iy0, cy0); ix1 = mini(ix1, cx1); iy1 = mini(iy1, cy1); if (ix1 <= ix0 || iy1 <= iy0) return;
    uint16_t c565 = to565(col); int ia = (int)(clampf(a, 0, 1) * 32 + .5f);
    for (int yy = iy0; yy < iy1; yy++) { uint16_t* row = px(0, yy); for (int xx = ix0; xx < ix1; xx++) blend565(row + xx, c565, ia); }
  }
  void ring(float cx, float cy, float r, float th, uint32_t col, float a) {
    if (measuring) { rect(cx - r - th / 2, cy - r - th / 2, 2 * r + th, 2 * r + th, col, a); return; }   // just its box
    if (cy + r + th < cy0 || cy - r - th > cy1) return;                     // nowhere near this strip
    // The squares step round the circle by a fixed small turn (no sin/cos per square), and only the ones in this
    // strip are drawn. A big ring used to be worked out in full for every strip of the screen: very slow.
    int n = (int)(r * 6.3f) + 8;
    float d = 2 * PIF / n, cd = cosf(d), sd = sinf(d), c = 1, sn = 0;
    float ylo = cy0 - th, yhi = cy1;
    for (int i = 0; i < n; i++) {
      float y = cy + sn * r - th / 2;
      if (y >= ylo && y < yhi) rect(cx + c * r - th / 2, y, th, th, col, a);
      float c2 = c * cd - sn * sd; sn = sn * cd + c * sd; c = c2;
      if ((i & 255) == 255) { float k = 1.0f / sqrtf(c * c + sn * sn); c *= k; sn *= k; }   // stay on the circle
    }
  }
  void sprite(const char** b, float x, float y, float s, uint32_t col, float a) {
    float u = 4 * s; int rows = 0, cols = strlen(b[0]); while (b[rows]) rows++;
    float hw = cols * u / 2, hh = rows * u / 2;
    if (!measuring && (y + hh + u < cy0 || y - hh > cy1 || x + hw + u < cx0 || x - hw > cx1)) return;   // not in this strip
    for (int j = 0; j < rows; j++) for (int i = 0; i < cols; i++) if (b[j][i] == '#') rect(x - hw + i * u, y - hh + j * u, u + .3f, u + .3f, col, a);
  }
  void line(float ax, float ay, float bx, float by, float th, uint32_t col, float a) {
    if (!measuring && (fmaxf(ay, by) + th < cy0 || fminf(ay, by) - th > cy1)) return;   // not in this strip
    float d = hypotf(bx - ax, by - ay); int n = (int)d + 1;
    for (int i = 0; i <= n; i++) { float t = (float)i / n; rect(ax + (bx - ax) * t - th / 2, ay + (by - ay) * t - th / 2, th, th, col, a); }
  }
  void drawPart(const Part& p, float gx, float gy) {
    float a = clampf(p.life * 1.5f, 0, 1);
    switch (p.f) {
      case FX_BLUSH: for (int sd = -1; sd <= 1; sd += 2) {
          float bx = SC + gx + sd * (S[GAP] / 2 + 6), by = SC + S[Y] + gy + S[H] / 2 + 18;
          for (int i = 0; i < 3; i++) line(bx - 16 + i * 12, by + 6, bx - 8 + i * 12, by - 6, 5, p.c, a); } break;
      case FX_HEARTS: sprite(SPR_HEART, p.x, p.y, p.s, p.c, a); break;
      case FX_SPARKLE: sprite(SPR_SPARK, p.x, p.y, p.s, p.c, a); break;
      case FX_STARS: sprite(SPR_STAR, p.x, p.y, p.s, p.c, a); break;
      case FX_TEARS: case FX_SWEAT: sprite(SPR_DROP, p.x, p.y, p.s, p.c, a); break;
      case FX_ZZZ: sprite(SPR_Z, p.x, p.y, p.s, p.c, a); break;
      case FX_NOTES: sprite(SPR_NOTE, p.x, p.y, p.s, p.c, a); break;
      case FX_QUESTION: sprite(SPR_Q, p.x, p.y, p.s, p.c, a); break;
      case FX_EXCLAIM: sprite(SPR_EX, p.x, p.y, p.s, p.c, a); break;
      case FX_ANGER: sprite(SPR_ANGER, p.x, p.y, p.s, p.c, a); break;
      case FX_RAIN: rect(p.x, p.y, 3, 14, p.c, a); break;
      default: rect(p.x - 6, p.y - 4, 12, 8, p.c, a); break;      // confetti
    }
  }
  void glitch() {
    if (measuring) { touchBox(0, 0, SW, SW); rect(0, glRy, SW, glRh, glRc, .25f); return; }
    static uint16_t tmp[SW];
    for (int i = 0; i < 7; i++) {
      int y = GL[i][0], h = GL[i][1], off = GL[i][2];
      for (int yy = maxi(y, cy0); yy < y + h && yy < cy1 && yy < SW; yy++) {
        uint16_t* row = px(cx0, yy); int w = cx1 - cx0; memcpy(tmp, row, w * 2);
        for (int x = cx0; x < cx1; x++) { int sx = x - off; row[x - cx0] = (sx >= cx0 && sx < cx1) ? tmp[sx - cx0] : 0; }
      }
    }
    rect(0, glRy, SW, glRh, glRc, .25f);
  }
  void spawn(int f) {
    Part p{}; p.f = f; p.x = SC + frand(-150, 150); p.y = SC + frand(-120, 120); p.life = 1; p.dec = frand(.008f, .016f); p.s = frand(.8f, 1.3f); p.c = 0xFFFFFF;
    switch (f) {
      case FX_SPARKLE: p.vy = frand(-1.8f, -.4f); p.vx = frand(-.6f, .6f); { uint32_t c[3] = {0xFFF6B0, 0xFFFFFF, 0x3CF2FF}; p.c = c[rand() % 3]; } break;
      case FX_HEARTS: p.y = SC + frand(20, 120); p.vy = frand(-1.8f, -.9f); p.vx = frand(-.5f, .5f); p.c = 0xFF4FB3; break;
      case FX_TEARS: { int sd = rand() & 1 ? 1 : -1; p.x = SC + sd * S[GAP] / 2 + frand(-12, 12); p.y = SC + S[Y] + S[H] / 2 + 6;
        p.vy = frand(.5f, 1.2f); p.g = .08f; p.c = 0x5FA0FF; p.dec = .012f; p.s = .8f; } break;
      case FX_SWEAT: p.x = SC + S[GAP] / 2 + S[W] / 2 + 20; p.y = SC + S[Y] - S[H] / 2; p.vy = .4f; p.g = .02f; p.c = 0x9FD8FF; p.dec = .006f; break;
      case FX_ZZZ: p.x = SC + 80; p.y = SC - 70; p.vy = frand(-1, -.5f); p.vx = frand(.3f, .8f); p.c = 0xB9A0FF; p.dec = .007f; p.s = frand(.7f, 1.3f); break;
      case FX_NOTES: p.y = SC + frand(-40, 60); p.vy = frand(-1.4f, -.6f); p.vx = frand(-.8f, .8f); { uint32_t c[3] = {0xFFE14D, 0x3CF2FF, 0xFF4FB3}; p.c = c[rand() % 3]; } break;
      case FX_RAIN: p.y = frand(-40, SW); p.vy = frand(6, 9); p.vx = -1.5f; p.c = 0x4F8BFF; p.dec = .02f; break;
      case FX_CONFETTI: { uint32_t c[6] = {0xFFE14D, 0xFF3B3B, 0x3CF2FF, 0x9DFF4F, 0xFF4FB3, 0xC78BFF}; p.c = c[rand() % 6]; }
        p.x = frand(40, SW - 40); p.y = frand(-80, 0); p.vy = frand(2, 4.5f); p.vx = frand(-1.2f, 1.2f); p.dec = .006f; break;
      case FX_STARS: p.a = frand(0, 6.28f); p.c = 0xFFE14D; p.dec = .008f; break;
      case FX_QUESTION: p.x = SC + 118; p.y = SC - 112; p.vy = -.25f; p.c = 0xFFE14D; p.dec = .006f; p.s = 1.6f; break;
      case FX_EXCLAIM: p.x = SC + 116; p.y = SC - 118; p.vy = -.2f; p.c = 0xFF3B3B; p.dec = .012f; p.s = 1.8f; break;
      case FX_ANGER: p.x = SC + 124; p.y = SC - 116; p.c = 0xFF3B3B; p.dec = .01f; p.s = 1.5f; break;
      case FX_BLUSH: p.c = 0xFF4FB3; p.dec = .004f; break;
      default: break;
    }
    if (parts.size() < 220) parts.push_back(p);
  }
};

}  // namespace face
