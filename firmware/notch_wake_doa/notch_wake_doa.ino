/*
  Notch: "Hey Notch" + which direction it came from, on the Waveshare ESP32-S3-Touch-AMOLED-1.75

  - Listens with both onboard mics (ES7210 channels 1 and 3) and runs your Edge Impulse "Hey Notch" model
    (the same notch_inferencing library the main Notch firmware uses) on the two mics mixed together.
  - When it hears "Hey Notch", it works out the direction from the last second of audio using
    Espressif's two-mic direction finder (esp_doa, built into the ESP32 Arduino package).
  - "live" mode prints the direction of any loud sound (claps, talking) so you can test the direction alone.

  With 2 mics in a line it can tell left <-> right (0..180 degrees), not front from back.
  90 = straight in front (or straight behind). 0 and 180 = the two ends of the line through the mics.

  Serial Monitor (115200) commands:
    live            print the direction of every loud sound (type again to stop)
    spacing 32      distance between the two mic holes in mm (measure it on the board; saved)
    flip            swap left/right if claps on the left show up near 180 (saved)
    gain 8          mic gain step 0..14 (3 dB each, 8 = 24 dB) (saved)
    debug           print every wake-word score
    threshold 0.9   wake score needed
  Speaker amplifier stays OFF.
*/
#include <Arduino.h>
#include <Wire.h>
#include <ESP_I2S.h>
#include <Preferences.h>
#include <math.h>
#include <algorithm>
#include "esp_doa.h"

#define EIDSP_QUANTIZE_FILTERBANK 0
#include <notch_inferencing.h>        // your Edge Impulse library (same as the main Notch firmware)
#define WAKE_LABEL "hey_notch"

#define I2C_SDA   15
#define I2C_SCL   14
#define I2S_MCLK  42
#define I2S_BCLK   9
#define I2S_WS    45
#define I2S_DIN   10
#define PA_EN     46

const int RATE = 16000, CH = 4;       // ES7210 sends 4 slots: ch1 = mic, ch2 = speaker copy, ch3 = mic, ch4 = unused
const int MIC_A = 0, MIC_B = 2;
I2SClass i2s;
Preferences prefs;
uint8_t es7210 = 0;

// settings (saved)
float spacingMm = 32;                 // MEASURE THIS: centre of one mic hole to the other
bool flipDir = false;
int gainStep = 8;
float wakeThreshold = 0.90f;
bool debugScores = false, live = false;

// ---------- ES7210 (same set-up as the audio test that worked) ----------
bool wr(uint8_t a, uint8_t r, uint8_t v) { Wire.beginTransmission(a); Wire.write(r); Wire.write(v); return Wire.endTransmission() == 0; }
int rd(uint8_t a, uint8_t r) {
  Wire.beginTransmission(a); Wire.write(r);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)a, 1) != 1) return -1;
  return Wire.read();
}
void upd(uint8_t a, uint8_t r, uint8_t mask, uint8_t val) { int v = rd(a, r); if (v >= 0) wr(a, r, (v & ~mask) | (val & mask)); }
void setGain() {
  wr(es7210, 0x43 + MIC_A, 0x10 | gainStep);
  wr(es7210, 0x43 + MIC_B, 0x10 | gainStep);
  wr(es7210, 0x43 + 1, 0x10 | 0x00);   // speaker copy: 0 dB (not used here)
}
void initES7210() {
  uint8_t a = es7210;
  wr(a, 0x00, 0xFF); delay(5); wr(a, 0x00, 0x41);
  wr(a, 0x01, 0x3F);
  wr(a, 0x09, 0x30); wr(a, 0x0A, 0x30);
  wr(a, 0x23, 0x2A); wr(a, 0x22, 0x0A); wr(a, 0x20, 0x0A); wr(a, 0x21, 0x2A);
  upd(a, 0x08, 0x01, 0x00);
  wr(a, 0x40, 0x43);
  wr(a, 0x41, 0x70); wr(a, 0x42, 0x70);
  wr(a, 0x07, 0x20);
  wr(a, 0x02, 0xC1);
  wr(a, 0x04, 0x01); wr(a, 0x05, 0x00);
  wr(a, 0x11, 0x60);
  wr(a, 0x12, 0x02);
  for (int i = 0; i < 4; i++) wr(a, 0x43 + i, 0x10 | 0x08);
  wr(a, 0x4B, 0x00); wr(a, 0x4C, 0x00);
  for (int i = 0; i < 4; i++) wr(a, 0x47 + i, 0x08);
  wr(a, 0x06, 0x00);
  wr(a, 0x01, 0x00);
  setGain();
}

// ---------- last 1.5 s of both mics, for the direction ----------
const int HIST = 24000;
int16_t *histA, *histB; volatile int histPos = 0;

// ---------- direction ----------
const int DOA_N = 1024;               // samples per direction estimate (64 ms)
doa_handle_t *doa = nullptr;
float angleOf(int16_t *a, int16_t *b) {
  float ang = esp_doa_process(doa, a, b);
  return flipDir ? 180 - ang : ang;
}
void makeDoa() {
  if (doa) esp_doa_destroy(doa);
  doa = esp_doa_create(RATE, 5, spacingMm / 1000.0f, DOA_N);
  Serial.printf("direction finder: mics %.0f mm apart\n", spacingMm);
}
// a little compass: 0 (left end) ... 180 (right end)
void printDir(const char *what, float ang, float db) {
  char line[38]; int n = 36, p = constrain((int)(ang / 180 * (n - 1) + .5f), 0, n - 1);
  for (int i = 0; i < n; i++) line[i] = '-';
  line[n / 2] = '|'; line[p] = 'O'; line[n] = 0;
  const char *side = ang < 70 ? "LEFT" : ang > 110 ? "RIGHT" : "FRONT";
  Serial.printf("%s  %3.0f deg  0 [%s] 180  %-5s  (%.0f dB)\n", what, ang, line, side, db);
}
float levelDb(const int16_t *s, int n) { double q = 0; for (int i = 0; i < n; i++) q += (double)s[i] * s[i]; return 10 * log10f((float)(q / n) / 1073741824.0f + 1e-12f); }

// direction of "Hey Notch": the loudest stretch of the last 1.2 s
static int16_t da[DOA_N], dbuf[DOA_N];
void wakeDirection() {
  const int span = 19200;             // 1.2 s
  int end = histPos;
  float best = -200; float angs[24], dbs[24]; int na = 0;
  for (int off = span; off >= DOA_N && na < 24; off -= DOA_N / 2) {
    int st = end - off; while (st < 0) st += HIST;
    for (int i = 0; i < DOA_N; i++) { int k = (st + i) % HIST; da[i] = histA[k]; dbuf[i] = histB[k]; }
    float d = levelDb(da, DOA_N);
    angs[na] = angleOf(da, dbuf); dbs[na] = d; na++;
    if (d > best) best = d;
  }
  // use only the loud part (the voice): within 8 dB of the loudest stretch, then take the middle value
  float pick[24]; int np = 0;
  for (int i = 0; i < na; i++) if (dbs[i] > best - 8) pick[np++] = angs[i];
  std::sort(pick, pick + np);
  printDir("HEY NOTCH from", np ? pick[np / 2] : 90, best);
}

// ---------- wake word (same way the main firmware runs it) ----------
static int16_t wakeBuf[2][EI_CLASSIFIER_SLICE_SIZE];
static int wakeFill = 0, wakeWhich = 0;
static int16_t *wakeReady = nullptr;
static TaskHandle_t wakeTaskHandle = nullptr;
volatile bool wakeFlag = false;
static int wakeGetData(size_t offset, size_t length, float *out) { numpy::int16_to_float(wakeReady + offset, out, length); return 0; }
void wakeTask(void *) {
  run_classifier_init();
  int run = 0; uint32_t lastHit = 0;
  for (;;) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    signal_t sig; sig.total_length = EI_CLASSIFIER_SLICE_SIZE; sig.get_data = &wakeGetData;
    ei_impulse_result_t res = {0};
    if (run_classifier_continuous(&sig, &res, false) != EI_IMPULSE_OK) continue;
    float score = 0;
    for (size_t i = 0; i < EI_CLASSIFIER_LABEL_COUNT; i++) if (strcmp(res.classification[i].label, WAKE_LABEL) == 0) score = res.classification[i].value;
    if (debugScores) Serial.printf("[wake] %.2f\n", score);
    run = score >= wakeThreshold ? run + 1 : 0;
    if ((run >= 2 || score >= 0.97f) && millis() - lastHit > 2000) {
      Serial.printf("[wake] HIT %.2f\n", score);
      run = 0; lastHit = millis(); wakeFlag = true; run_classifier_init();
    }
  }
}

void savePrefs() {
  prefs.begin("notchdoa", false);
  prefs.putFloat("sp", spacingMm); prefs.putBool("fl", flipDir); prefs.putInt("ga", gainStep);
  prefs.end();
}

void command(String c) {
  c.trim();
  if (c == "live") { live = !live; Serial.printf("live direction %s\n", live ? "on: clap or talk around it" : "off"); }
  else if (c.startsWith("spacing ")) { spacingMm = constrain(c.substring(8).toFloat(), 5.0f, 200.0f); savePrefs(); makeDoa(); }
  else if (c == "flip") { flipDir = !flipDir; savePrefs(); Serial.printf("flip %s\n", flipDir ? "on" : "off"); }
  else if (c.startsWith("gain ")) { gainStep = constrain(c.substring(5).toInt(), 0, 14); setGain(); savePrefs(); Serial.printf("mic gain %d dB\n", gainStep * 3); }
  else if (c == "debug") { debugScores = !debugScores; }
  else if (c.startsWith("threshold ")) { wakeThreshold = constrain(c.substring(10).toFloat(), 0.3f, 0.99f); Serial.printf("threshold %.2f\n", wakeThreshold); }
  else Serial.println("commands: live | spacing <mm> | flip | gain 0-14 | debug | threshold 0.9");
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println("\n=== Notch: Hey Notch + direction ===");
  pinMode(PA_EN, OUTPUT); digitalWrite(PA_EN, LOW);
  prefs.begin("notchdoa", true);
  spacingMm = prefs.getFloat("sp", spacingMm); flipDir = prefs.getBool("fl", false); gainStep = prefs.getInt("ga", gainStep);
  prefs.end();
  histA = (int16_t *)ps_malloc(HIST * 2); histB = (int16_t *)ps_malloc(HIST * 2);
  if (!histA || !histB) { Serial.println("no PSRAM: set PSRAM to OPI PSRAM"); while (true) delay(1000); }
  memset(histA, 0, HIST * 2); memset(histB, 0, HIST * 2);
  Wire.begin(I2C_SDA, I2C_SCL, 100000);
  i2s.setPins(I2S_BCLK, I2S_WS, -1, I2S_DIN, I2S_MCLK);
  if (!i2s.begin(I2S_MODE_TDM, RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, 0x0F)) { Serial.println("I2S start failed"); while (true) delay(1000); }
  delay(50);
  for (uint8_t a : {0x40, 0x41, 0x42, 0x43}) { Wire.beginTransmission(a); if (Wire.endTransmission() == 0) { es7210 = a; break; } }
  if (!es7210) { Serial.println("mic chip (ES7210) not found"); while (true) delay(1000); }
  initES7210();
  makeDoa();
  Serial.printf("mic gain %d dB, wake threshold %.2f\n", gainStep * 3, wakeThreshold);
  Serial.printf("model: %d ms window, checked every %d ms\n", EI_CLASSIFIER_RAW_SAMPLE_COUNT * 1000 / EI_CLASSIFIER_FREQUENCY,
                EI_CLASSIFIER_SLICE_SIZE * 1000 / EI_CLASSIFIER_FREQUENCY);
  xTaskCreatePinnedToCore(wakeTask, "wake", 16384, nullptr, 2, &wakeTaskHandle, 0);
  Serial.println("Say \"Hey Notch\" from different sides. Type live to test direction with claps.\n");
}

void loop() {
  static int16_t buf[256 * CH], mix[256];
  static String line;
  static double sameSq = 0, aSq = 0; static long checked = 0; static bool checkedSame = false;
  static int16_t liveA[DOA_N], liveB[DOA_N]; static int liveFill = 0;

  while (Serial.available()) { char ch = Serial.read(); if (ch == '\n' || ch == '\r') { if (line.length()) command(line); line = ""; } else line += ch; }

  size_t got = i2s.readBytes((char *)buf, sizeof(buf));
  int frames = got / (2 * CH);
  for (int i = 0; i < frames; i++) {
    int16_t a = buf[i * CH + MIC_A], b = buf[i * CH + MIC_B];
    histA[histPos] = a; histB[histPos] = b; histPos = (histPos + 1) % HIST;
    mix[i] = (int16_t)(((int)a + b) / 2);
    // are ch1 and ch3 really two different mics? (identical data would mean the same mic twice)
    if (!checkedSame) { double d = a - b; sameSq += d * d; aSq += (double)a * a; }
    if (live) { liveA[liveFill] = a; liveB[liveFill] = b; liveFill++; }
    if (live && liveFill == DOA_N) {
      liveFill = 0;
      float d = levelDb(liveA, DOA_N);
      if (d > -45) printDir("sound from", angleOf(liveA, liveB), d);
    }
  }
  if (!checkedSame && (checked += frames) > RATE * 3) {
    checkedSame = true;
    float r = 10 * log10f((float)(sameSq / (aSq + 1)) + 1e-9f);
    Serial.printf("mic check: difference between the two mics is %.0f dB below the sound -> %s\n", -r,
                  r < -40 ? "SAME signal twice (only one mic really) - tell Claude" : "two separate mics, good");
  }
  // feed the wake word
  for (int i = 0; i < frames; i++) {
    wakeBuf[wakeWhich][wakeFill++] = mix[i];
    if (wakeFill == EI_CLASSIFIER_SLICE_SIZE) { wakeReady = wakeBuf[wakeWhich]; wakeWhich ^= 1; wakeFill = 0; xTaskNotifyGive(wakeTaskHandle); }
  }
  if (wakeFlag) { wakeFlag = false; wakeDirection(); }
}
