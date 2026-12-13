/*
  eyes.h - Notch's animated eyes (v2: "eye engine").

  How it works (the same ideas as EMO / Vector / Dasai Mochi style faces):
    1. Each eye is a handful of numbers, not pixels: position, width, height, corner roundness, top lid,
       bottom lid, slant (angry / sad), smile cut-out. A MOOD is just a target set of those numbers.
    2. Every number moves toward its target with a SPRING (a bit of overshoot and settle), so changes are
       smooth and bouncy instead of snapping. ~40 frames per second.
    3. Layers on top of the mood, always running:
         - idle life: blinks (sometimes double), quick glances with a hold, slow "breathing",
           bored looking-around after a while, then a yawn, then dozing off (Zzz)
         - talking bounce while Notch speaks, attentive eyes while listening
         - one-shot clips: nod, shake, joy hop, wink, double blink, look around, squint
         - effects: hearts, tears, sweat drop, Zzz, sparkles, "?", anger mark, blush
    4. Everything is drawn in a virtual 128 x 64 space through 6 small drawing functions (bottom of the
       "display" section). Another screen = change those functions (and VW/VH scaling); every mood, clip
       and effect works unchanged.

  Use from the main sketch (same as before, plus a few new calls):
    eyesBegin();                    // once, in setup()
    eyesMood(MOOD_HAPPY, 4000);     // mood for 4 s, then back to neutral (0 = stay)
    eyesMoodByName("love");         // from the server's emotion text (unknown names are ignored)
    eyesSpeaking(true/false);       // talking bounce
    eyesPlay("nod");                // one-shot clip: nod, shake, hop, wink, blink2, lookaround, squint, yawn
    eyesPoke();                     // "something happened": resets boredom / wakes it up
    eyesDemo(true);                 // cycle through every mood and clip (test)

  Library: "U8g2" by oliver (Library Manager)
*/
#pragma once
#include <Arduino.h>
#include <U8g2lib.h>
#include <Wire.h>

// ======================================================================= display layer
// NOTE: on N16R8 boards GPIO 35/36/37 are wired to the PSRAM chip inside the module.
// With these pins: Arduino IDE -> Tools -> PSRAM -> "Disabled". If the board crashes or the
// screen stays blank, move the OLED to e.g. SDA 4 / SCL 5.
#define OLED_SDA 35
#define OLED_SCL 36
// 1.3" boards are usually SH1106, 0.96" are usually SSD1306. Garbled / shifted picture: swap the lines.
U8G2_SH1106_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE, OLED_SCL, OLED_SDA);
// U8G2_SSD1306_128X64_NONAME_F_HW_I2C oled(U8G2_R0, U8X8_PIN_NONE, OLED_SCL, OLED_SDA);

#define EYES_FPS 40
// Everything is designed on a virtual 128 x 64 canvas; these scale it to the real screen.
#define SCREEN_W 128
#define SCREEN_H 64
static const float VX = SCREEN_W / 128.0f, VY = SCREEN_H / 64.0f;
static inline int sx(float x) { return (int)lroundf(x * VX); }
static inline int sy(float y) { return (int)lroundf(y * VY); }

// ---- the only functions that touch the screen (swap these for a colour LCD) ----
static inline void gClear() { oled.clearBuffer(); }
static inline void gShow() { oled.sendBuffer(); }
static inline void gColor(int on) { oled.setDrawColor(on); }        // 1 = eye colour, 0 = background
static inline void gRBox(float x, float y, float w, float h, float r) {
  int X = sx(x), Y = sy(y), W = max(1, sx(w)), H = max(1, sy(h)), R = (int)(r * min(VX, VY));
  R = min(R, min(W, H) / 2 - 1);
  if (R >= 1 && W > 2 * R && H > 2 * R) oled.drawRBox(X, Y, W, H, R); else oled.drawBox(X, Y, W, H);
}
static inline void gTri(float x0, float y0, float x1, float y1, float x2, float y2) {
  oled.drawTriangle(sx(x0), sy(y0), sx(x1), sy(y1), sx(x2), sy(y2));
}
static inline void gEllipse(float cx, float cy, float rx, float ry) {
  int RX = max(1, sx(rx)), RY = max(1, sy(ry));
  oled.drawFilledEllipse(sx(cx), sy(cy), RX, RY);
}
static inline void gLine(float x0, float y0, float x1, float y1) { oled.drawLine(sx(x0), sy(y0), sx(x1), sy(y1)); }

// ======================================================================= moods
enum Mood { MOOD_NEUTRAL, MOOD_HAPPY, MOOD_SAD, MOOD_SLEEPY, MOOD_SURPRISED, MOOD_CURIOUS, MOOD_THINKING,
            MOOD_LISTENING,                                                    // (the original 8 first)
            MOOD_JOY, MOOD_ANGRY, MOOD_LOVE, MOOD_EXCITED, MOOD_CONFUSED, MOOD_SKEPTICAL, MOOD_SCARED,
            MOOD_ANNOYED, MOOD_SHY, MOOD_PROUD, MOOD_LAUGHING, MOOD_FOCUSED, MOOD_TIRED, MOOD_SMUG,
            MOOD_COUNT };
const char* MOOD_NAMES[] = {"neutral", "happy", "sad", "sleepy", "surprised", "curious", "thinking", "listening",
                            "joy", "angry", "love", "excited", "confused", "skeptical", "scared",
                            "annoyed", "shy", "proud", "laughing", "focused", "tired", "smug"};

// effects drawn on top
enum Fx { FX_HEARTEYES = 256, FX_NONE = 0, FX_HEARTS = 1, FX_TEAR = 2, FX_SWEAT = 4, FX_ZZZ = 8, FX_SPARKLE = 16, FX_QUESTION = 32,
          FX_ANGER = 64, FX_BLUSH = 128 };

// One eye's shape. Units: virtual pixels; lids/smile 0..1; slant -1..1 (+ = inner corner down = angry,
// - = outer corner down = sad).
struct Eye { float x, y, w, h, r, lidT, lidB, slant, smile; };
// A mood: left and right eye (left = screen left), plus extras.
struct Look { Eye L, R; uint16_t fx; float jitter, bounce; };

// neutral eye at its default place
#define E(dx, dy, w, h, r, lt, lb, sl, sm) {dx, dy, w, h, r, lt, lb, sl, sm}
const Look LOOKS[MOOD_COUNT] = {
  /* neutral   */ {E(0, 0, 30, 36, 9, 0, 0, 0, 0),        E(0, 0, 30, 36, 9, 0, 0, 0, 0),        FX_NONE, 0, 0},
  /* happy     */ {E(0, -2, 32, 34, 10, 0, 0, 0, .75),    E(0, -2, 32, 34, 10, 0, 0, 0, .75),    FX_NONE, 0, 0},
  /* sad       */ {E(0, 5, 30, 30, 9, .12, 0, -.8, 0),    E(0, 5, 30, 30, 9, .12, 0, -.8, 0),    FX_TEAR, 0, 0},
  /* sleepy    */ {E(0, 5, 32, 30, 9, .62, .08, 0, 0),    E(0, 5, 32, 30, 9, .62, .08, 0, 0),    FX_NONE, 0, 0},
  /* surprised */ {E(0, -3, 34, 44, 15, 0, 0, 0, 0),      E(0, -3, 34, 44, 15, 0, 0, 0, 0),      FX_NONE, 0, 0},
  /* curious   */ {E(4, -2, 34, 40, 11, 0, 0, 0, 0),      E(4, -1, 27, 30, 8, .18, 0, 0, 0),     FX_NONE, 0, 0},
  /* thinking  */ {E(9, -8, 28, 30, 9, .25, 0, .15, 0),   E(9, -8, 28, 30, 9, .25, 0, .15, 0),   FX_NONE, 0, 0},
  /* listening */ {E(0, -2, 32, 40, 11, 0, 0, 0, 0),      E(0, -2, 32, 40, 11, 0, 0, 0, 0),      FX_NONE, 0, 0},
  /* joy       */ {E(0, -3, 34, 30, 12, 0, 0, 0, 1),      E(0, -3, 34, 30, 12, 0, 0, 0, 1),      FX_SPARKLE, 0, 1.5},
  /* angry     */ {E(0, 2, 32, 28, 6, .05, 0, .95, 0),    E(0, 2, 32, 28, 6, .05, 0, .95, 0),    FX_ANGER, .6, 0},
  /* love      */ {E(0, 0, 32, 34, 10, 0, 0, 0, 0),       E(0, 0, 32, 34, 10, 0, 0, 0, 0),       FX_HEARTS | FX_HEARTEYES, 0, .8},
  /* excited   */ {E(0, -4, 34, 42, 13, 0, 0, 0, .3),     E(0, -4, 34, 42, 13, 0, 0, 0, .3),     FX_SPARKLE, 0, 2},
  /* confused  */ {E(-2, -3, 32, 40, 11, 0, 0, -.3, 0),   E(2, 3, 26, 22, 7, .2, .1, .5, 0),     FX_QUESTION, 0, 0},
  /* skeptical */ {E(0, 0, 30, 36, 9, 0, 0, 0, 0),        E(0, 3, 30, 30, 8, .45, 0, .4, 0),     FX_NONE, 0, 0},
  /* scared    */ {E(0, 2, 22, 30, 9, 0, .1, -.4, 0),     E(0, 2, 22, 30, 9, 0, .1, -.4, 0),     FX_SWEAT, 1.2, 0},
  /* annoyed   */ {E(0, 3, 32, 28, 6, .42, 0, .25, 0),    E(0, 3, 32, 28, 6, .42, 0, .25, 0),    FX_SWEAT, 0, 0},
  /* shy       */ {E(-6, 6, 28, 26, 10, .15, 0, -.2, .5), E(-6, 6, 28, 26, 10, .15, 0, -.2, .5), FX_BLUSH, 0, 0},
  /* proud     */ {E(0, -4, 32, 28, 10, .35, 0, .1, .4),  E(0, -4, 32, 28, 10, .35, 0, .1, .4),  FX_SPARKLE, 0, 0},
  /* laughing  */ {E(0, -2, 34, 24, 12, 0, 0, 0, 1),      E(0, -2, 34, 24, 12, 0, 0, 0, 1),      FX_NONE, 0, 3},
  /* focused   */ {E(0, 0, 32, 26, 5, .25, .15, .2, 0),   E(0, 0, 32, 26, 5, .25, .15, .2, 0),   FX_NONE, 0, 0},
  /* tired     */ {E(0, 6, 32, 30, 9, .5, .1, -.35, 0),   E(0, 6, 32, 30, 9, .5, .1, -.35, 0),   FX_NONE, 0, 0},
  /* smug      */ {E(3, 0, 32, 30, 9, .45, 0, .1, .35),   E(3, 0, 32, 30, 9, .4, 0, -.1, .35),   FX_NONE, 0, 0},
};
#undef E

// ======================================================================= spring physics
// Each number glides to its target like a spring: quick, with a small overshoot and settle (the "alive" feel).
struct Spring { float x, v; };
static inline void spring(Spring& s, float target, float k, float damp, float dt) {
  float a = k * (target - s.x) - damp * s.v;
  s.v += a * dt;
  s.x += s.v * dt;
}
struct EyeS { Spring x, y, w, h, r, lidT, lidB, slant, smile; };
static EyeS sL, sR;
static float fxAmt[8];                    // each effect fades in/out (0..1)

static void eyeSet(EyeS& s, const Eye& e) {
  s.x = {e.x, 0}; s.y = {e.y, 0}; s.w = {e.w, 0}; s.h = {e.h, 0}; s.r = {e.r, 0};
  s.lidT = {e.lidT, 0}; s.lidB = {e.lidB, 0}; s.slant = {e.slant, 0}; s.smile = {e.smile, 0};
}
static void eyeStep(EyeS& s, const Eye& t, float dt, float offX, float offY, float sq) {
  // stiffness / damping per part: position snappy, shape a bit softer, lids quick
  spring(s.x, t.x + offX, 260, 24, dt);  spring(s.y, t.y + offY, 260, 24, dt);
  spring(s.w, t.w * (1 + sq * .35f), 180, 16, dt);  spring(s.h, t.h * (1 - sq), 180, 16, dt);
  spring(s.r, t.r, 120, 18, dt);
  spring(s.lidT, t.lidT, 220, 26, dt);   spring(s.lidB, t.lidB, 220, 26, dt);
  spring(s.slant, t.slant, 150, 20, dt); spring(s.smile, t.smile, 150, 20, dt);
}

// ======================================================================= shared state (any core may call these)
volatile Mood eyeMood = MOOD_NEUTRAL;
volatile uint32_t eyeMoodUntil = 0;
volatile bool eyeSpeaking = false;
volatile bool eyeDemoOn = false;
volatile uint32_t eyeLastPoke = 0;        // last time something happened (for boredom / sleep)
volatile int eyeClipReq = -1;             // clip asked for by the main loop

enum Clip { CLIP_NOD, CLIP_SHAKE, CLIP_HOP, CLIP_WINK, CLIP_BLINK2, CLIP_LOOKAROUND, CLIP_SQUINT, CLIP_YAWN,
            CLIP_COUNT };
const char* CLIP_NAMES[] = {"nod", "shake", "hop", "wink", "blink2", "lookaround", "squint", "yawn"};
const uint16_t CLIP_MS[] = {700, 800, 650, 450, 420, 2400, 600, 1800};

void eyesPoke() { eyeLastPoke = millis(); }
void eyesMood(Mood m, uint32_t ms = 0) {
  eyeMood = m;
  eyeMoodUntil = ms ? millis() + ms : 0;
  eyesPoke();
}
void eyesPlay(const char* name) {
  for (int i = 0; i < CLIP_COUNT; i++)
    if (strcmp(name, CLIP_NAMES[i]) == 0) { eyeClipReq = i; eyesPoke(); return; }
}
void eyesMoodByName(const char* name, uint32_t ms = 4000) {
  for (int i = 0; i < MOOD_COUNT; i++)
    if (strcmp(name, MOOD_NAMES[i]) == 0) {
      eyesMood((Mood)i, ms);
      if (i == MOOD_JOY || i == MOOD_EXCITED) eyesPlay("hop");      // a little extra for big feelings
      if (i == MOOD_SKEPTICAL) eyesPlay("squint");
      return;
    }
  eyesPlay(name);                                                   // also accepts a clip name
}
void eyesSpeaking(bool on) { eyeSpeaking = on; eyesPoke(); }
void eyesDemo(bool on) { eyeDemoOn = on; if (!on) eyesMood(MOOD_NEUTRAL); }

// Text instead of eyes (set-up: the code to add this Notch, the Wi-Fi to join...). eyesTextOff() = eyes again.
static volatile bool eyeTextOn = false;
static char eyeTxt[3][28];
void eyesText(const char* top, const char* big, const char* bottom) {
  const char* in[3] = {top, big, bottom};
  for (int i = 0; i < 3; i++) { strncpy(eyeTxt[i], in[i] ? in[i] : "", 27); eyeTxt[i][27] = 0; }
  eyeTextOn = true;
}
void eyesTextOff() { eyeTextOn = false; eyesPoke(); }
static void eyesDrawText() {
  gClear();
  oled.setFont(u8g2_font_6x12_tf);
  oled.drawStr((128 - oled.getStrWidth(eyeTxt[0])) / 2, 12, eyeTxt[0]);
  bool digits = strlen(eyeTxt[1]) <= 8;                 // a code: big; a name: medium
  oled.setFont(digits ? u8g2_font_logisoso20_tf : u8g2_font_9x15B_tf);
  oled.drawStr((128 - oled.getStrWidth(eyeTxt[1])) / 2, digits ? 42 : 38, eyeTxt[1]);
  oled.setFont(u8g2_font_6x12_tf);
  oled.drawStr((128 - oled.getStrWidth(eyeTxt[2])) / 2, 60, eyeTxt[2]);
  gShow();
}

// ======================================================================= drawing one eye
static void drawEye(float cx, float cy, const EyeS& s, bool left, float blink) {
  float w = max(4.0f, s.w.x), h = max(1.5f, s.h.x * blink);
  float x = cx + s.x.x - w / 2, y = cy + s.y.x - h / 2;
  gColor(1);
  gRBox(x, y, w, h, s.r.x);

  gColor(0);                                                          // cut shapes out of the eye
  float lt = constrain(s.lidT.x, 0.0f, 1.0f), lb = constrain(s.lidB.x, 0.0f, 1.0f);
  if (lt > 0.01f) gRBox(x - 2, y - 2, w + 4, h * lt + 2, 0);
  if (lb > 0.01f) gRBox(x - 2, y + h - h * lb, w + 4, h * lb + 3, 0);
  float sl = s.slant.x;
  if (fabsf(sl) > 0.02f) {                                            // slanted lid: angry (+) / sad (-)
    float d = h * 0.55f * fabsf(sl);
    bool innerDown = sl > 0;
    bool cutRightSide = (left == innerDown);                          // inner side of the left eye = its right
    if (cutRightSide) gTri(x + w + 2, y - 2, x - 2, y - 2, x + w + 2, y + d);
    else              gTri(x - 2, y - 2, x + w + 2, y - 2, x - 2, y + d);
  }
  if (s.smile.x > 0.02f) {                                            // ^ ^ smile: bite an arc out of the bottom
    float sm = min(1.2f, s.smile.x);
    gEllipse(x + w / 2, y + h + h * 0.08f, w * 0.78f, h * 0.72f * sm);
  }
  gColor(1);
}

// ======================================================================= effects
static void heart(float x, float y, float s) {
  gEllipse(x - s * .5f, y, s * .55f, s * .55f); gEllipse(x + s * .5f, y, s * .55f, s * .55f);
  gTri(x - s * 1.05f, y + s * .15f, x + s * 1.05f, y + s * .15f, x, y + s * 1.25f);
}
static void sparkle(float x, float y, float s) { gLine(x - s, y, x + s, y); gLine(x, y - s, x, y + s);
  gLine(x - s * .5f, y - s * .5f, x + s * .5f, y + s * .5f); gLine(x - s * .5f, y + s * .5f, x + s * .5f, y - s * .5f); }
static void drop(float x, float y, float s) { gEllipse(x, y + s, s * .7f, s * .8f); gTri(x - s * .65f, y + s * .8f, x + s * .65f, y + s * .8f, x, y - s * .6f); }

static void drawFx(uint32_t now, float lx, float rx, float cy) {
  float t = now / 1000.0f;
  if (fxAmt[0] > .05f) {                                              // hearts floating up
    for (int i = 0; i < 2; i++) {
      float ph = fmodf(t * .6f + i * .5f, 1.0f);
      heart(i ? 120 : 8, 50 - ph * 40, 4.5f * fxAmt[0]);
    }
  }
  if (fxAmt[1] > .05f) {                                              // a tear running down
    float ph = fmodf(t * .45f, 1.0f);
    drop(rx + 10, cy + 12 + ph * 18, 2.8f * fxAmt[1]);
  }
  if (fxAmt[2] > .05f) drop(118, 8 + sinf(t * 3) * 1.5f, 3.2f * fxAmt[2]);   // sweat drop
  if (fxAmt[3] > .05f) {                                              // Z z z drifting up
    for (int i = 0; i < 3; i++) {
      float ph = fmodf(t * .35f + i * .33f, 1.0f), s = (2 + i) * fxAmt[3] * (0.6f + ph);
      float zx = 104 + i * 6 + ph * 6, zy = 28 - ph * 24 - i * 3;
      gLine(zx, zy, zx + s, zy); gLine(zx + s, zy, zx, zy + s); gLine(zx, zy + s, zx + s, zy + s);
    }
  }
  if (fxAmt[4] > .05f) {                                              // twinkling sparkles
    float a = fxAmt[4] * (0.6f + 0.4f * sinf(t * 7));
    sparkle(8, 10, 3.5f * a); sparkle(120, 54, 3 * a); if (sinf(t * 4) > 0) sparkle(118, 8, 2.5f * a);
  }
  if (fxAmt[5] > .05f) {                                              // "?" above the small eye
    float qx = 112, qy = 6 + sinf(t * 2.5f) * 1.5f, s = fxAmt[5];
    gLine(qx - 3 * s, qy + 1, qx - 1, qy - 1); gLine(qx - 1, qy - 1, qx + 3 * s, qy + 1);
    gLine(qx + 3 * s, qy + 1, qx, qy + 5 * s); gLine(qx, qy + 5 * s, qx, qy + 7 * s);
    gRBox(qx - .5f, qy + 9 * s, 2, 2, 0);
  }
  if (fxAmt[6] > .05f) {                                              // anger mark (pulsing)
    float s = 3.5f * fxAmt[6] * (1 + .15f * sinf(t * 12)), ax = 116, ay = 9;
    gLine(ax - s, ay - s * .3f, ax - s * .3f, ay - s * .3f); gLine(ax - s * .3f, ay - s * .3f, ax - s * .3f, ay - s);
    gLine(ax + s, ay + s * .3f, ax + s * .3f, ay + s * .3f); gLine(ax + s * .3f, ay + s * .3f, ax + s * .3f, ay + s);
  }
  if (fxAmt[7] > .05f) {                                              // blush lines under the eyes
    for (int i = 0; i < 3; i++) { gLine(lx - 10 + i * 5, cy + 22, lx - 13 + i * 5, cy + 26);
                                  gLine(rx - 10 + i * 5, cy + 22, rx - 13 + i * 5, cy + 26); }
  }
}

// ======================================================================= the animation loop
static void eyeTask(void*) {
  eyeSet(sL, LOOKS[0].L); eyeSet(sR, LOOKS[0].R);
  uint32_t last = millis();
  uint32_t nextBlink = last + random(1500, 4000), blinkStart = 0; bool doubleBlink = false;
  uint32_t nextGlance = last + random(1200, 3500), glanceHold = 0;
  float gx = 0, gy = 0;                                  // glance target
  int clip = -1; uint32_t clipStart = 0;
  uint32_t demoNext = 0; int demoIdx = 0;
  eyeLastPoke = last;

  for (;;) {
    uint32_t now = millis();
    if (eyeTextOn) { eyesDrawText(); vTaskDelay(pdMS_TO_TICKS(200)); last = millis(); continue; }
    float dt = constrain((now - last) / 1000.0f, 0.001f, 0.05f);
    last = now;
    float t = now / 1000.0f;

    // ---- demo: every mood, then every clip ----
    if (eyeDemoOn && now > demoNext) {
      demoIdx = (demoIdx + 1) % (MOOD_COUNT + CLIP_COUNT);
      if (demoIdx < MOOD_COUNT) { eyeMood = (Mood)demoIdx; eyeMoodUntil = 0; }
      else { eyeMood = MOOD_NEUTRAL; eyeClipReq = demoIdx - MOOD_COUNT; }
      demoNext = now + 2200;
      eyeLastPoke = now;
    }
    if (eyeMoodUntil && now > eyeMoodUntil) { eyeMood = MOOD_NEUTRAL; eyeMoodUntil = 0; }

    // ---- boredom: look around more, then yawn, then doze off ----
    uint32_t idleMs = now - eyeLastPoke;
    bool calm = eyeMood == MOOD_NEUTRAL && !eyeSpeaking;
    Mood m = eyeMood;
    bool dozing = calm && idleMs > 5 * 60000UL;
    if (calm && idleMs > 3 * 60000UL) m = dozing ? MOOD_SLEEPY : MOOD_TIRED;
    static bool yawned = false;
    if (calm && idleMs > 3 * 60000UL && !yawned && clip < 0) { eyeClipReq = CLIP_YAWN; yawned = true; }
    if (idleMs < 1000) yawned = false;

    // ---- clips ----
    if (eyeClipReq >= 0) { clip = eyeClipReq; eyeClipReq = -1; clipStart = now; }
    float cOffX = 0, cOffY = 0, cSq = 0, winkL = 1, winkR = 1, clipBlink = 1;
    if (clip >= 0) {
      float p = (now - clipStart) / (float)CLIP_MS[clip];
      if (p >= 1) clip = -1;
      else switch (clip) {
        case CLIP_NOD:   cOffY = sinf(p * TWO_PI * 2) * 6 * (1 - p); break;
        case CLIP_SHAKE: cOffX = sinf(p * TWO_PI * 3) * 9 * (1 - p); break;
        case CLIP_HOP:   cOffY = -sinf(p * PI) * 10; cSq = (p < .15f ? .25f : (p > .85f ? .2f : -.12f)); break;
        case CLIP_WINK:  winkR = max(0.06f, fabsf(p - .5f) * 2); break;
        case CLIP_BLINK2:{ float q = fmodf(p * 2, 1); clipBlink = max(0.06f, fabsf(q - .5f) * 2); } break;
        case CLIP_LOOKAROUND: cOffX = (p < .3f ? -14 : p < .6f ? 14 : 0) ; cOffY = (p < .6f ? -3 : 0); break;
        case CLIP_SQUINT: { float k = sinf(p * PI); winkL = 1 - .45f * k; winkR = 1 - .45f * k; } break;
        case CLIP_YAWN:  { float k = sinf(p * PI); cSq = -.25f * k; winkL = winkR = 1 - .7f * k; cOffY = 3 * k; } break;
      }
    }

    // ---- glances: quick look somewhere, hold, come back (eyes are never perfectly still) ----
    if (now > nextGlance) {
      bool idle = (m == MOOD_NEUTRAL || m == MOOD_TIRED) && !eyeSpeaking && clip < 0;
      float range = idle ? (idleMs > 45000 ? 1.6f : 1.0f) : 0.25f;      // bored: bigger looks
      if (glanceHold == 0) { gx = random(-12, 13) * range; gy = random(-6, 7) * range;
                             glanceHold = now + random(400, 1600); }
      if (now > glanceHold) { gx = gy = 0; glanceHold = 0; nextGlance = now + random(900, 4200); }
    }

    // ---- blinks (sometimes double), squash on close ----
    float blink = 1;
    if (now > nextBlink && !dozing) {
      blinkStart = now; doubleBlink = random(100) < 18;
      nextBlink = now + random(1800, 5500);
    }
    if (blinkStart) {
      uint32_t bt = now - blinkStart, len = doubleBlink ? 340 : 160;
      if (bt < len) { float q = fmodf(bt / 170.0f, 1); blink = max(0.05f, fabsf(q - .5f) * 2); }
      else blinkStart = 0;
    }
    if (dozing) blink = 0.12f + 0.04f * sinf(t * 1.3f);               // eyes almost shut, slow breathing

    // ---- layers: breathing, talking, listening, mood bounce / jitter ----
    const Look& T = LOOKS[m];
    float breathe = sinf(t * 1.6f) * 0.03f;
    float talk = eyeSpeaking ? fabsf(sinf(t * 9.5f)) : 0;
    float offY = gy + cOffY - talk * 3 + sinf(t * 1.6f) * 0.6f + (T.bounce > 0 ? -fabsf(sinf(t * 6)) * T.bounce : 0);
    float offX = gx + cOffX + (T.jitter > 0 ? random(-10, 11) * 0.1f * T.jitter : 0);
    float sq = cSq + breathe + talk * 0.06f;
    eyeStep(sL, T.L, dt, offX, offY, sq);
    eyeStep(sR, T.R, dt, offX, offY, sq);

    // effects fade in / out
    uint16_t fx = T.fx | (dozing ? FX_ZZZ : 0);
    for (int i = 0; i < 8; i++) {
      float target = (fx & (1 << i)) ? 1.0f : 0.0f;
      fxAmt[i] += (target - fxAmt[i]) * min(1.0f, dt * 6);
    }

    // ---- draw ----
    const float LX = 38, RX = 90, CY = 32;
    gClear();
    if (T.fx & FX_HEARTEYES) {                                        // love: the eyes become beating hearts
      float beat = 1 + 0.12f * powf(fabsf(sinf(t * 3.2f)), 8);
      gColor(1);
      heart(LX + sL.x.x, CY - 6 + sL.y.x, 13 * beat * blink);
      heart(RX + sR.x.x, CY - 6 + sR.y.x, 13 * beat * blink);
    } else {
      drawEye(LX, CY, sL, true, blink * clipBlink * winkL);
      drawEye(RX, CY, sR, false, blink * clipBlink * winkR);
    }
    drawFx(now, LX + sL.x.x, RX + sR.x.x, CY + sL.y.x);
    gShow();

    uint32_t spent = millis() - now, frame = 1000 / EYES_FPS;
    vTaskDelay(pdMS_TO_TICKS(spent < frame ? frame - spent : 1));
  }
}

void eyesBegin() {
  if (psramFound() && ((OLED_SDA >= 35 && OLED_SDA <= 37) || (OLED_SCL >= 35 && OLED_SCL <= 37)))
    Serial.println("WARNING: OLED on GPIO 35-37 while PSRAM is on. Set Tools -> PSRAM -> Disabled.");
  oled.setBusClock(800000);        // fast I2C: a full frame in ~13 ms (drop to 400000 if the screen glitches)
  oled.begin();
  randomSeed(esp_random());
  // core 0, low priority: the main loop (mic, speaker, Wi-Fi messages) stays on core 1
  xTaskCreatePinnedToCore(eyeTask, "eyes", 6144, nullptr, 1, nullptr, 0);
}
