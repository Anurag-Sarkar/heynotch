/*
  motion.h - the head (pan + tilt servos) and where Notch looks.

  Like an animal: the EYES jump to something first, then the HEAD turns after them with a soft, slightly bouncy spring,
  and the eyes drift back to the middle as the head catches up. So a glance is quick and a head turn feels alive.

  Angles: yaw + = towards the VIEWER's right (the same way the eyes move on the screen), pitch + = up. Calibrate the
  servos to that with `servo flip pan|tilt` (`look 30 0` must turn it towards your right).

  Where to look comes from "attention" sources, the most important one active wins:
    finger on the screen > the server ("look") > a sound (Hey Notch, a clap, someone talking) > a person on the camera
    > wandering around on its own when nothing is going on.
  On top of that: gestures (nod, shake, wiggle, perk, look around), a little bob while Notch talks, slow breathing,
  and a droop when it's sad or asleep.

  Servos: standard hobby servos (SG90 / MG90S ...), 50 Hz, 500-2500 us. Power them from a separate 5 V supply
  (NOT the board's 3V3), with its ground joined to the board's GND. Signal wires: pan GPIO 16, tilt GPIO 17.
  Serial: `servo` shows the settings; `servo off|on`, `servo center <pan> <tilt>`, `servo range <pan> <tilt>`,
  `servo flip pan|tilt`, `servo hold on|off`, `look <yaw> <pitch>`, `nod`, `shake`, `wiggle`, `lookaround`.
*/
#pragma once
#include <Arduino.h>
#include <Preferences.h>
#include "board.h"
#include "screen.h"
#include "audio.h"              // the music beat, for dancing

namespace motion {

// ---- settings (saved in "notchmove") ----
bool enabled = true;
float panCenter = 90, tiltCenter = 90;    // servo angle (0..180) that faces straight ahead
float panRange = 60, tiltRange = 30;      // how far it may turn each way from the centre (degrees)
bool panFlip = false, tiltFlip = false;   // servo turns the wrong way: flip it
bool hold = false;                        // keep the servos powered when still (stiffer, but they may hum)
int usMin = 500, usMax = 2500;
float hz = 1.6f, zeta = 0.55f;            // head spring: wobbles per second, damping (lower = more overshoot)
float maxSpeed = 240;                     // degrees per second
float pxPerDeg = 3.2f;                    // eye offset on the screen per degree the eyes are ahead of the head
Preferences prefs;

// ---- state ----
enum Src { S_FINGER, S_SERVER, S_SOUND, S_PERSON, S_WANDER, NSRC };
struct Att { float yaw = 0, pitch = 0; uint32_t until = 0; };
Att att[NSRC];
volatile float headYaw = 0, headPitch = 0;     // where the head points now (degrees, + = right / up)
float velYaw = 0, velPitch = 0;
float gazeYaw = 0, gazePitch = 0;              // where the eyes look (degrees)
volatile float talkBob = 0;                    // 0..1 Notch's voice
volatile float moodPitch = 0;                  // droop (-) / perk (+) from the mood
volatile uint32_t moodPitchUntil = 0;
volatile bool asleep = false;
// dancing (life.h turns it on while music plays): the head bobs on each beat and sways side to side every two beats,
// locked to the beat audio.h hears; beatPulse (0..1, peaks on the beat) is for the eyes to bounce with
volatile bool dancing = false;
volatile float beatPulse = 0;
float dancePhase = 0, danceAmt = 0; uint32_t seenBeat = 0;
uint32_t lastMove = 0, nextWander = 0;
bool attached = false;

// gestures: a short wave added on top of the head position
enum Gest { G_NONE, G_NOD, G_SHAKE, G_WIGGLE, G_PERK, G_LOOKAROUND };
volatile Gest gest = G_NONE; volatile uint32_t gestT0 = 0;

void loadPrefs() {
  prefs.begin("notchmove", true);
  enabled = prefs.getBool("on", enabled);
  panCenter = prefs.getFloat("pc", panCenter); tiltCenter = prefs.getFloat("tc", tiltCenter);
  panRange = prefs.getFloat("pr", panRange); tiltRange = prefs.getFloat("tr", tiltRange);
  panFlip = prefs.getBool("pf", panFlip); tiltFlip = prefs.getBool("tf", tiltFlip);
  hold = prefs.getBool("ho", hold); hz = prefs.getFloat("hz", hz); zeta = prefs.getFloat("ze", zeta);
  maxSpeed = prefs.getFloat("ms", maxSpeed); pxPerDeg = prefs.getFloat("px", pxPerDeg);
  prefs.end();
}
void savePrefs() {
  prefs.begin("notchmove", false);
  prefs.putBool("on", enabled);
  prefs.putFloat("pc", panCenter); prefs.putFloat("tc", tiltCenter);
  prefs.putFloat("pr", panRange); prefs.putFloat("tr", tiltRange);
  prefs.putBool("pf", panFlip); prefs.putBool("tf", tiltFlip);
  prefs.putBool("ho", hold); prefs.putFloat("hz", hz); prefs.putFloat("ze", zeta);
  prefs.putFloat("ms", maxSpeed); prefs.putFloat("px", pxPerDeg);
  prefs.end();
}

// look at (yaw, pitch) degrees for `ms` from a source. yaw + = the viewer's right, pitch + = up. Relative to the body.
// S_FINGER is different: relative to the screen, and only the eyes follow it (the head would chase the finger).
void attend(Src s, float yaw, float pitch, uint32_t ms) {
  att[s].yaw = yaw; att[s].pitch = pitch; att[s].until = millis() + ms;
}
void release(Src s) { att[s].until = 0; }
bool active(Src s) { return att[s].until && (int32_t)(att[s].until - millis()) > 0; }
void gesture(Gest g) { gestT0 = millis(); gest = g; }
bool gestureByName(const char* n) {
  Gest g = !strcmp(n, "nod") ? G_NOD : !strcmp(n, "shake") ? G_SHAKE : !strcmp(n, "wiggle") ? G_WIGGLE
         : !strcmp(n, "perk") ? G_PERK : !strcmp(n, "lookaround") || !strcmp(n, "look_around") ? G_LOOKAROUND : G_NONE;
  if (g == G_NONE) return false;
  gesture(g); return true;
}
// a mood from the server/face: how the head carries itself
void moodLean(const char* m) {
  moodPitchUntil = millis() + 6000;
  if (!strcmp(m, "sad") || !strcmp(m, "tired") || !strcmp(m, "sleepy")) moodPitch = -10;
  else if (!strcmp(m, "happy") || !strcmp(m, "joy") || !strcmp(m, "excited") || !strcmp(m, "proud")) moodPitch = 4;
  else if (!strcmp(m, "surprised") || !strcmp(m, "scared")) { moodPitch = 3; gesture(G_PERK); }
  else if (!strcmp(m, "thinking")) moodPitch = 5;            // chin up a little while it thinks
  else moodPitch = 0;
}

static void servoWrite(int pin, float angle) {
  angle = constrain(angle, 0.0f, 180.0f);
  float us = usMin + (usMax - usMin) * angle / 180.0f;
  ledcWrite(pin, (uint32_t)(us * 16383.0f / 20000.0f));
}
static void servoPower(bool on) {
  if (on == attached) return;
  attached = on;
  imu::quietUntil = millis() + 1500;          // letting go / grabbing again can jolt the head: that's not "picked up"
  if (!on) { ledcWrite(PIN_SERVO_PAN, 0); ledcWrite(PIN_SERVO_TILT, 0); }   // no pulses: the servo relaxes, no hum
}

// gesture offsets (degrees) at time t (ms since start); false when it's over
static bool gestureOffset(Gest g, uint32_t t, float& dy, float& dp) {
  float s = t / 1000.0f; dy = dp = 0;
  switch (g) {
    case G_NOD:        if (s > 0.9f) return false; dp = -7 * sinf(s * 2 * PI * 3.3f) * (1 - s / 0.9f); return true;
    case G_SHAKE:      if (s > 1.0f) return false; dy = 11 * sinf(s * 2 * PI * 3.0f) * (1 - s); return true;
    case G_WIGGLE:     if (s > 0.8f) return false; dy = 5 * sinf(s * 2 * PI * 5.0f) * (1 - s / 0.8f); dp = 2 * sinf(s * 2 * PI * 10); return true;
    case G_PERK:       if (s > 0.6f) return false; dp = 7 * expf(-s * 6) * cosf(s * 2 * PI * 2); return true;
    case G_LOOKAROUND: if (s > 3.2f) return false; dy = 32 * sinf(s / 3.2f * 2 * PI); dp = 4 * sinf(s / 3.2f * 4 * PI); return true;
    default: return false;
  }
}

void task(void*) {
  uint32_t last = millis();
  float breathT = 0;
  srand(esp_random());
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(20));             // 50 Hz, like the servo pulses
    uint32_t now = millis();
    float dt = min(0.05f, (now - last) / 1000.0f); last = now;

    // 1. where to look: the most important source that's active
    float ty = 0, tp = 0; bool any = false;
    bool finger = active(S_FINGER);
    for (int s = 0; s < NSRC; s++) if (active((Src)s)) { ty = att[s].yaw; tp = att[s].pitch; any = true; break; }
    if (finger) { ty += headYaw; tp += headPitch; }   // the finger is on the screen, which turns with the head
    if (!any) {                                 // nothing going on: wander now and then, mostly near the middle
      if (now > nextWander) {
        bool centre = random(100) < 45;
        attend(S_WANDER, centre ? 0 : random(-35, 36), centre ? 0 : random(-8, 12), random(1500, 5000));
        nextWander = now + random(4000, 12000);
      }
    }
    if (moodPitch != 0 && (int32_t)(now - moodPitchUntil) > 0) moodPitch = 0;
    if (asleep) { ty = 0; tp = -18; }           // asleep: head down, looking at nothing
    ty = constrain(ty, -panRange - 25, panRange + 25);
    tp = constrain(tp, -tiltRange - 15, tiltRange + 15);
    gazeYaw = ty; gazePitch = tp;

    // 2. the head follows the gaze with a spring (overshoot = alive), speed-limited
    float w = 2 * PI * hz, K = w * w, C = 2 * zeta * w;
    float hy = enabled ? constrain(ty, -panRange, panRange) : 0;
    float hp = enabled ? constrain(tp + moodPitch, -tiltRange, tiltRange) : 0;
    if (finger) { hy = headYaw; hp = headPitch; }      // only the eyes follow a finger
    velYaw += (K * (hy - headYaw) - C * velYaw) * dt;
    velPitch += (K * (hp - headPitch) - C * velPitch) * dt;
    velYaw = constrain(velYaw, -maxSpeed, maxSpeed); velPitch = constrain(velPitch, -maxSpeed, maxSpeed);
    headYaw += velYaw * dt; headPitch += velPitch * dt;

    // 3. extras on top: gesture, talking bob, breathing
    float gy = 0, gp = 0;
    if (gest != G_NONE && !gestureOffset(gest, now - gestT0, gy, gp)) gest = G_NONE;
    breathT += dt;
    float bob = talkBob * 2.5f * sinf(breathT * 2 * PI * 2.6f);
    float breathe = (asleep ? 2.0f : 1.0f) * sinf(breathT * 2 * PI * (asleep ? 0.18f : 0.25f));
    // never past the range set for this robot (the spring overshoots a little, gestures add on top)
    // dancing: a phase that runs at the beat's speed and is nudged onto each beat heard
    danceAmt += ((dancing ? 1.f : 0.f) - danceAmt) * .06f;
    if (danceAmt > .01f) {
      float period = fmaxf(.25f, audio::beatMs / 1000.f);
      dancePhase += dt / period;
      if (audio::lastBeatMs != seenBeat) {           // a new beat: pull the phase towards a whole number
        seenBeat = audio::lastBeatMs;
        float err = dancePhase - roundf(dancePhase);
        dancePhase -= err * .35f;
      }
      if (dancePhase > 1000) dancePhase -= 1000;
      float c = cosf(2 * PI * dancePhase);           // 1 on the beat
      beatPulse = danceAmt * powf(fmaxf(0, c), 3);
      gp += danceAmt * (-5.5f * fmaxf(0, c) + 1.5f);                 // a nod down on every beat
      gy += danceAmt * 9 * sinf(PI * dancePhase);                    // sway: one side, then the other, every 2 beats
    } else beatPulse = 0;
    float outYaw = constrain(headYaw + gy, -panRange, panRange);
    float outPitch = constrain(headPitch + gp + bob + breathe, -tiltRange, tiltRange);

    // 4. the eyes cover what the head hasn't turned yet
    float ex = (gazeYaw - headYaw) * pxPerDeg, ey = -(gazePitch - headPitch) * pxPerDeg;
    if (!enabled) { ex = gazeYaw * pxPerDeg; ey = -gazePitch * pxPerDeg; }
    screen::lookX = constrain(ex, -85.0f, 85.0f);
    screen::lookY = constrain(ey, -60.0f, 60.0f);
    screen::lookOn = any && !active(S_WANDER);

    // 5. servos
    bool moving = fabsf(velYaw) > 4 || fabsf(velPitch) > 4 || gest != G_NONE || talkBob > 0.05f || danceAmt > .01f;
    if (moving) { lastMove = now; imu::quietUntil = now + 300; }
    if (!enabled) { servoPower(false); continue; }
    if (moving || hold || now - lastMove < 2500) {
      servoPower(true);
      servoWrite(PIN_SERVO_PAN, panCenter + (panFlip ? -outYaw : outYaw));
      servoWrite(PIN_SERVO_TILT, tiltCenter + (tiltFlip ? -outPitch : outPitch));
    } else servoPower(false);                  // still for a while: let go (quiet, no jitter, saves power)
  }
}

void begin() {
  loadPrefs();
  ledcAttach(PIN_SERVO_PAN, 50, 14);
  ledcAttach(PIN_SERVO_TILT, 50, 14);
  ledcWrite(PIN_SERVO_PAN, 0); ledcWrite(PIN_SERVO_TILT, 0);
  nextWander = millis() + 3000;
  xTaskCreatePinnedToCoreWithCaps(task, "move", 4096, nullptr, 3, nullptr, 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);   // stack in PSRAM
  Serial.printf("[move] servos %s: pan GPIO %d (centre %.0f, +-%.0f), tilt GPIO %d (centre %.0f, +-%.0f)\n",
                enabled ? "on" : "OFF", PIN_SERVO_PAN, panCenter, panRange, PIN_SERVO_TILT, tiltCenter, tiltRange);
}

void printSettings() {
  Serial.printf("servo %s | centre pan %.0f tilt %.0f | range pan %.0f tilt %.0f | flip pan %d tilt %d | hold %d | "
                "spring %.1f Hz damping %.2f | speed %.0f deg/s | eyes %.1f px/deg\n", enabled ? "on" : "off", panCenter,
                tiltCenter, panRange, tiltRange, panFlip, tiltFlip, hold, hz, zeta, maxSpeed, pxPerDeg);
}

bool command(const String& c) {
  auto two = [&](const char* key, float& a, float& b, float lo, float hi) {
    String k = String(key) + " ";
    if (!c.startsWith(k)) return false;
    String r = c.substring(k.length()); r.trim();
    int sp = r.indexOf(' ');
    a = constrain(r.toFloat(), lo, hi); if (sp > 0) b = constrain(r.substring(sp + 1).toFloat(), lo, hi);
    savePrefs(); printSettings(); return true;
  };
  if (c == "servo") { printSettings(); return true; }
  if (c == "servo off" || c == "servo on") { enabled = c == "servo on"; savePrefs(); printSettings(); return true; }
  if (two("servo center", panCenter, tiltCenter, 0, 180) || two("servo range", panRange, tiltRange, 0, 90)) return true;
  if (c == "servo flip pan") { panFlip = !panFlip; savePrefs(); printSettings(); return true; }
  if (c == "servo flip tilt") { tiltFlip = !tiltFlip; savePrefs(); printSettings(); return true; }
  if (c == "servo hold on" || c == "servo hold off") { hold = c == "servo hold on"; savePrefs(); printSettings(); return true; }
  if (c.startsWith("servo spring ")) { String r = c.substring(13); hz = constrain(r.toFloat(), 0.3f, 6.0f);
    int sp = r.indexOf(' '); if (sp > 0) zeta = constrain(r.substring(sp + 1).toFloat(), 0.1f, 1.5f); savePrefs(); printSettings(); return true; }
  if (c.startsWith("servo speed ")) { maxSpeed = constrain(c.substring(12).toFloat(), 20.0f, 600.0f); savePrefs(); printSettings(); return true; }
  if (c.startsWith("servo eyes ")) { pxPerDeg = constrain(c.substring(11).toFloat(), 0.5f, 8.0f); savePrefs(); printSettings(); return true; }
  if (c.startsWith("look ")) { String r = c.substring(5); r.trim(); int sp = r.indexOf(' ');
    attend(S_SERVER, r.toFloat(), sp > 0 ? r.substring(sp + 1).toFloat() : 0, 4000); return true; }
  if (gestureByName(c.c_str())) return true;
  return false;
}

}  // namespace motion
