// Motion sensor (QMI8658 on the board) -> the face lags behind when you move the screen, then springs back to the centre.
// Robot copy: also reports "picked up" / "shaken" to the sketch (imu::event), and ignores the head's own servo moves
// for those (imu::quietUntil) while still letting the eyes jiggle with them.
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <Preferences.h>
#include "face_engine.h"
#include "board.h"           // the shared I2C lock

namespace imu {
#define IMU_SDA 15
#define IMU_SCL 14

uint8_t addr = 0;
bool ok = false;
// settings (saved): which way the sensor faces relative to the screen, and how strong the wobble is
bool flipX = false, flipY = false, swapXY = false;
float strength = 1.0f;       // master: 0 = off, 1 = as set below
// feel (all saved, change from the Serial Monitor)
float jelly = 25;            // how far the face lags when you move it: px per 0.1 g of push (a quick hand move is 0.2..0.5 g)
float tiltPx = 70;           // how far it slides downhill when the screen is tilted 90 degrees, px
float bounce = 0.6f;         // 0 = slides back with no overshoot, 1 = very bouncy jelly
float hz = 2.2f;             // wobbles per second (lower = heavier, slower)
float reach = 90;            // furthest it can go from the centre, px
float stretch = 1.0f;        // how much the eyes stretch while sliding (0 = none, 2 = a lot)
bool show = false;           // "imu show": print readings
Preferences prefs;

// physics state (px, px/s) and the slowly-tracked gravity (g)
float ox = 0, oy = 0, vx = 0, vy = 0, gX = 0, gY = 0, gZ = 1, shakeE = 0;
uint32_t dizzyUntil = 0, lastWake = 0;
bool firstRead = true;
volatile uint32_t quietUntil = 0;   // the servos are moving the head: don't call that "picked up" or "shaken"
volatile uint8_t event = 0;         // 1 = picked up / moved by hand, 2 = shaken (dizzy); the sketch clears it
// the sensor is read on core 0, every 5 ms, so a slow read never holds up drawing
volatile float rawX = 0, rawY = 0, rawZ = 1; volatile bool fresh = false;
volatile uint32_t reads = 0, fails = 0, maxReadUs = 0;
void readTask(void*);

bool wr(uint8_t r, uint8_t v) { board::I2CLock l; Wire.beginTransmission(addr); Wire.write(r); Wire.write(v); return Wire.endTransmission() == 0; }
bool rd(uint8_t r, uint8_t* b, int n) {
  board::I2CLock l;
  Wire.beginTransmission(addr); Wire.write(r); if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)addr, n) != n) return false;
  for (int i = 0; i < n; i++) b[i] = Wire.read();
  return true;
}

void loadPrefs() {
  prefs.begin("notchimu", true);
  flipX = prefs.getBool("fx", false); flipY = prefs.getBool("fy", false); swapXY = prefs.getBool("sw", false);
  strength = prefs.getFloat("st", 1.0f);
  jelly = prefs.getFloat("je", jelly); tiltPx = prefs.getFloat("ti", tiltPx); bounce = prefs.getFloat("bo", bounce);
  hz = prefs.getFloat("hz", hz); reach = prefs.getFloat("re", reach); stretch = prefs.getFloat("sr", stretch);
  prefs.end();
}
void savePrefs() {
  prefs.begin("notchimu", false);
  prefs.putBool("fx", flipX); prefs.putBool("fy", flipY); prefs.putBool("sw", swapXY); prefs.putFloat("st", strength);
  prefs.putFloat("je", jelly); prefs.putFloat("ti", tiltPx); prefs.putFloat("bo", bounce);
  prefs.putFloat("hz", hz); prefs.putFloat("re", reach); prefs.putFloat("sr", stretch);
  prefs.end();
}

void begin() {
  loadPrefs();
  Wire.begin(IMU_SDA, IMU_SCL, 400000);   // already started by the sketch (shared bus); this is a no-op then
  for (uint8_t a : {0x6B, 0x6A}) {
    addr = a; uint8_t id = 0;
    if (rd(0x00, &id, 1) && id == 0x05) { ok = true; break; }
  }
  if (!ok) { Serial.println("imu: QMI8658 not found, wobble off"); return; }
  wr(0x60, 0xB0); delay(30);      // soft reset
  wr(0x02, 0x40);                 // CTRL1: auto-increment addresses
  wr(0x03, 0x15);                 // CTRL2: accel +-4 g, 250 Hz
  wr(0x06, 0x01);                 // CTRL5: accel low-pass on
  wr(0x08, 0x01);                 // CTRL7: accel on
  delay(20);
  Wire.setTimeOut(5);
  xTaskCreatePinnedToCoreWithCaps(readTask, "imu", 3072, nullptr, 2, nullptr, 0, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);   // stack in PSRAM
  Serial.printf("imu: QMI8658 at 0x%02X, wobble %.1f\n", addr, strength);
}

// accel in g, already turned into screen directions (x right, y down)
bool readAccel(float& x, float& y, float& z) {
  if (!fresh && firstRead) return false;
  x = rawX; y = rawY; z = rawZ; return true;
}
bool readSensor(float& x, float& y, float& z) {
  uint8_t b[6]; if (!rd(0x35, b, 6)) return false;
  float ax = (int16_t)(b[0] | b[1] << 8) / 8192.0f, ay = (int16_t)(b[2] | b[3] << 8) / 8192.0f, az = (int16_t)(b[4] | b[5] << 8) / 8192.0f;
  if (swapXY) { float t = ax; ax = ay; ay = t; }
  x = flipX ? -ax : ax; y = flipY ? -ay : ay; z = az;
  return true;
}
void readTask(void*) {
  for (;;) {
    float x, y, z; uint32_t t = micros();
    bool good = readSensor(x, y, z);
    uint32_t us = micros() - t; if (us > maxReadUs) maxReadUs = us;
    reads++;
    if (good) { rawX = x; rawY = y; rawZ = z; fresh = true; } else fails++;
    vTaskDelay(pdMS_TO_TICKS(5));
  }
}

// call once per frame
void update(face::Engine& eng, uint32_t now, float dtMs) {
  if (!ok || strength <= 0) { eng.jx = eng.jy = eng.jvx = eng.jvy = 0; return; }
  float ax, ay, az; if (!readAccel(ax, ay, az)) return;
  if (firstRead) { gX = ax; gY = ay; gZ = az; firstRead = false; }
  float dt = dtMs / 1000.0f;
  // gravity = the slow part of the reading; what is left is you moving it
  float kg = 1 - expf(-dt / 0.35f);
  gX += (ax - gX) * kg; gY += (ay - gY) * kg; gZ += (az - gZ) * kg;
  float lx = ax - gX, ly = ay - gY, lz = az - gZ;
  float mag = sqrtf(lx * lx + ly * ly + lz * lz);
  if (mag < 0.03f) lx = ly = 0;   // ignore sensor noise

  // a spring holding the face at the centre. K sets how fast it wobbles, C how quickly the wobble dies.
  const float w0 = 2 * 3.14159265f * hz, K = w0 * w0;
  const float zeta = 0.9f - 0.8f * constrain(bounce, 0.0f, 1.0f);       // bounce 0 -> 0.9 (no overshoot), 1 -> 0.1 (jelly)
  const float C = 2 * zeta * w0;
  const float PUSH = jelly * 10 * K * strength, MAXO = reach;            // a steady 0.1 g push holds it `jelly` px off centre
  // tilt: the face slides "downhill", like a drop of water
  float tiltX = gX * tiltPx * strength, tiltY = gY * tiltPx * strength;
  float fx = -lx * PUSH, fy = -ly * PUSH;
  int n = max(1, (int)ceilf(dt / 0.004f));
  float h = dt / n;
  for (int i = 0; i < n; i++) {
    vx += (-K * (ox - tiltX) - C * vx + fx) * h; vy += (-K * (oy - tiltY) - C * vy + fy) * h;
    ox += vx * h; oy += vy * h;
  }
  // soft wall so it never leaves the screen
  float d = sqrtf(ox * ox + oy * oy);
  if (d > MAXO) { ox *= MAXO / d; oy *= MAXO / d; vx *= .5f; vy *= .5f; }
  eng.jx = ox; eng.jy = oy; eng.jvx = vx * stretch; eng.jvy = vy * stretch;

  bool selfMoving = (int32_t)(quietUntil - now) > 0;
  // picked up or moved: wake up
  if (!selfMoving && mag > 0.25f && now - lastWake > 1500) { eng.touched(now); lastWake = now; event = 1; }
  // shaken hard for a moment: dizzy
  shakeE = shakeE * expf(-dt / 0.6f) + (mag > 0.9f && !selfMoving ? mag * dt : 0);
  if (shakeE > 0.45f && now > dizzyUntil) {
    shakeE = 0; dizzyUntil = now + 4000; event = 2;
    if (eng.findAnim("Dizzy shake") >= 0) eng.playByName("Dizzy shake", now);
  }
  if (show) {
    static uint32_t t = 0;
    if (now - t > 200) { t = now; Serial.printf("imu: tilt x %+.2f y %+.2f | move x %+.2f y %+.2f | face %+.0f %+.0f px\n", gX, gY, lx, ly, ox, oy); }
  }
}

// Serial commands: "imu show", "imu hide", "imu flipx", "imu flipy", "imu swap", "wobble 0..2"
void printFeel() {
  Serial.printf("wobble %.1f | jelly %.0f | tilt %.0f | bounce %.2f | hz %.1f | reach %.0f | stretch %.1f\n", strength, jelly, tiltPx, bounce, hz, reach, stretch);
}
// gives the face a push without moving the board, to try the settings
void kick(float px) { vx += px * 2 * 3.14159265f * hz; }
bool command(const String& c) {
  auto num = [&](const char* key, float& v, float lo, float hi) {
    String k = String(key) + " ";
    if (!c.startsWith(k.c_str())) return false;
    v = constrain(c.substring(k.length()).toFloat(), lo, hi); savePrefs(); printFeel(); return true;
  };
  if (c == "feel") { printFeel(); return true; }
  if (c == "kick") { kick(60); return true; }
  if (c == "feel reset") { jelly = 25; tiltPx = 70; bounce = .6f; hz = 2.2f; reach = 90; stretch = 1; strength = 1; savePrefs(); printFeel(); return true; }
  if (num("jelly", jelly, 0, 200) || num("tilt", tiltPx, 0, 200) || num("bounce", bounce, 0, 1) || num("hz", hz, 0.5f, 6) ||
      num("reach", reach, 10, 200) || num("stretch", stretch, 0, 4)) return true;
  if (c == "imu show") { show = true; return true; }
  if (c == "imu hide") { show = false; return true; }
  if (c == "imu flipx") { flipX = !flipX; savePrefs(); Serial.printf("imu: flip x %s\n", flipX ? "on" : "off"); return true; }
  if (c == "imu flipy") { flipY = !flipY; savePrefs(); Serial.printf("imu: flip y %s\n", flipY ? "on" : "off"); return true; }
  if (c == "imu swap") { swapXY = !swapXY; savePrefs(); Serial.printf("imu: swap x/y %s\n", swapXY ? "on" : "off"); return true; }
  if (c.startsWith("wobble ")) { strength = constrain(c.substring(7).toFloat(), 0.0f, 2.0f); savePrefs(); Serial.printf("imu: wobble %.1f\n", strength); return true; }
  return false;
}
}  // namespace imu
