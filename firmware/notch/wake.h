/*
  wake.h - (this tab must contain ONLY this file; if it ever shows the main sketch, restore it)
  "Hey Notch" detected on the ESP32-S3 itself (no streaming until it hears it).

  Uses the Arduino library Edge Impulse builds from your clips:
    1. Train the model (see README "Wake word"), Deployment -> Arduino library -> Build.
    2. Arduino IDE: Sketch -> Include Library -> Add .ZIP Library -> pick the downloaded zip.
    3. WAKE_WORD 1 below turns it on. WAKE_LIB must match the header name inside the zip
       (<project_name>_inferencing.h). Only include it there, nowhere else.

  How it runs: the main loop hands every mic chunk to wakeFeed(). Each time a quarter second has
  filled up, a small task on core 0 runs the model on it (the model looks at the last 1 s).
  When "hey_notch" scores above WAKE_THRESHOLD, wakeHeard() returns true once.
*/
#pragma once

#ifndef WAKE_WORD
#define WAKE_WORD        1          // 1 = on (needs the Edge Impulse library installed)
#endif
#define WAKE_LIB         <notch_inferencing.h>   // from your Edge Impulse project name
#define WAKE_LABEL       "hey_notch" // the label you gave your "Hey Notch" clips
#define WAKE_THRESHOLD   0.90f      // raise if it wakes by itself, lower if it misses you
#define WAKE_HITS        2          // checks in a row (250 ms apart) that must pass: a lone "hey" is too short
#define WAKE_COOLDOWN_MS 2000       // ignore it for this long after a wake
#define WAKE_MIN_DB      -99.0f     // ignore "Hey Notch" quieter than this (TV across the room). -99 = off.
                                    // Watch "[wake] HIT ... loudness" in Serial: set this between your level and the TV's
#define WAKE_PREROLL     0          // 0 = start listening only AFTER the beep (say "Hey Notch", wait for the beep, then talk)
                                    // 1 = also send the 1.5 s before it (lets you say "Hey Notch, do X" in one go)
// The values above are only the starting point: the website (Settings -> Wake word) can change them live.
float wakeThreshold = WAKE_THRESHOLD, wakeSure = 0.97f, wakeMinDb = WAKE_MIN_DB;
int wakeHits = WAKE_HITS;
bool wakePreroll = WAKE_PREROLL;
// set while Notch itself is talking (echo-cancelled barge-in): needs a surer score and one more check in a row,
// because what's left of its own voice can sound like "Notch"
volatile bool wakeStrict = false;
#define WAKE_STRICT_MIN 0.95f
#define PREROLL_SAMPLES  24000      // 1.5 s from before the wake is detected (covers "Hey Notch, what's..." said in one go)

// ---- the last 1.5 s of audio: detection lags the word a little, so this is sent first ----
int16_t* preroll = nullptr;          // in PSRAM (prerollBegin)
int prerollPos = 0;
bool prerollFull = false;
void prerollBegin() {
  if (!preroll) preroll = (int16_t*)ps_malloc(PREROLL_SAMPLES * sizeof(int16_t));
  if (preroll) memset(preroll, 0, PREROLL_SAMPLES * sizeof(int16_t));
}

void prerollAdd(const int16_t* s, int n) {
  if (!preroll) return;
  for (int i = 0; i < n; i++) {
    preroll[prerollPos++] = s[i];
    if (prerollPos == PREROLL_SAMPLES) { prerollPos = 0; prerollFull = true; }
  }
}

// hands the buffered audio to send(ptr, count) in time order, in pieces of up to 1024 samples
// How loud the wake word was: the loudest 50 ms in the last ~1.2 s, in dB (0 = max, quieter = more negative).
// You, close to Notch, are much louder at the mic than a TV across the room.
volatile float wakePeak = 0;   // highest score since the website last asked (live scores on the Wake tab)
bool wakeStream = false;       // the website's Wake tab is open: send scores 4x a second

float prerollLevelDb(int blocks = 24) {
  const int block = 800;
  if (!preroll) return -99;
  float best = 0;
  for (int b = 0; b < blocks; b++) {
    double sum = 0;
    for (int i = 0; i < block; i++) {
      int k = prerollPos - (b + 1) * block + i;
      while (k < 0) k += PREROLL_SAMPLES;
      float v = preroll[k];
      sum += v * v;
    }
    float rms = sqrtf(sum / block);
    if (rms > best) best = rms;
  }
  return 20 * log10f(best / 32768.0f + 1e-6f);
}

template <typename F> void prerollSend(F send) {
  if (!preroll) return;
  auto piece = [&](const int16_t* p, int n) { for (int i = 0; i < n; i += 1024) send(p + i, min(1024, n - i)); };
  if (prerollFull) piece(preroll + prerollPos, PREROLL_SAMPLES - prerollPos);
  piece(preroll, prerollPos);
  prerollPos = 0; prerollFull = false;     // start fresh for next time
}

#if WAKE_WORD
#define EIDSP_QUANTIZE_FILTERBANK 0
#include WAKE_LIB

static int16_t* wakeBuf[2] = {nullptr, nullptr};       // one fills while the other is checked (PSRAM: keeps fast memory free)
static int wakeFill = 0, wakeWhich = 0;
static int16_t* wakeReady = nullptr;
static TaskHandle_t wakeTaskHandle = nullptr;
static volatile bool wakeFlag = false;
static volatile bool wakeHalf = false;    // one check passed, the next one decides: the face can perk up already
static volatile float wakeLastScore = 0;
static uint32_t wakeLastHit = 0;
static int wakeRun = 0;          // checks in a row above the threshold
bool wakeOn = true;            // toggle with 'k' in the Serial Monitor
bool wakeDebug = false;        // 'd' prints scores, handy for choosing WAKE_THRESHOLD

static int wakeGetData(size_t offset, size_t length, float* out) {
  numpy::int16_to_float(wakeReady + offset, out, length);
  return 0;
}

static void wakeTask(void*) {
  run_classifier_init();
  while (true) {
    ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    signal_t sig;
    sig.total_length = EI_CLASSIFIER_SLICE_SIZE;
    sig.get_data = &wakeGetData;
    ei_impulse_result_t res = {0};
    if (run_classifier_continuous(&sig, &res, false) != EI_IMPULSE_OK) continue;
    float score = 0;
    for (size_t i = 0; i < EI_CLASSIFIER_LABEL_COUNT; i++)
      if (strcmp(res.classification[i].label, WAKE_LABEL) == 0) score = res.classification[i].value;
    wakeLastScore = score;
    if (score > wakePeak) wakePeak = score;
    if (wakeDebug) {                 // every check: a bar so you can see it move when you speak
      char bar[21]; int nb = constrain((int)(score * 20), 0, 20); memset(bar, '#', nb); bar[nb] = 0;
      Serial.printf("[wake] %.2f %-20s (%d ms dsp, %d ms model)\n", score, bar,
                    res.timing.dsp, res.timing.classification);
    }
    bool strict = wakeStrict;
    float th = strict ? fmaxf(wakeThreshold, WAKE_STRICT_MIN) : wakeThreshold;
    wakeRun = score >= th ? wakeRun + 1 : 0;
    bool sure = !strict && score >= wakeSure;           // a near-perfect score counts straight away (not over its own voice)
    if (wakeRun == 1 && !strict && !sure && millis() - wakeLastHit > WAKE_COOLDOWN_MS) wakeHalf = true;
    if ((wakeRun >= wakeHits + (strict ? 1 : 0) || sure) && millis() - wakeLastHit > WAKE_COOLDOWN_MS) {
      Serial.printf("[wake] HIT %.2f\n", score);
      wakeRun = 0;
      wakeLastHit = millis();
      wakeFlag = true;
      run_classifier_init();      // forget the averaged scores so it doesn't fire twice
    }
  }
}

void wakeBegin() {
  prerollBegin();
  for (int i = 0; i < 2; i++) if (!wakeBuf[i]) wakeBuf[i] = (int16_t*)ps_malloc(EI_CLASSIFIER_SLICE_SIZE * sizeof(int16_t));
  if (!wakeBuf[0] || !wakeBuf[1]) { Serial.println("[wake] no PSRAM for the wake word buffers"); return; }
  Serial.printf("Wake word on: say \"Hey Notch\" (model %d ms window, checks every %d ms)\n",
                EI_CLASSIFIER_RAW_SAMPLE_COUNT * 1000 / EI_CLASSIFIER_FREQUENCY,
                EI_CLASSIFIER_SLICE_SIZE * 1000 / EI_CLASSIFIER_FREQUENCY);
  bool found = false;
  Serial.print("Model labels:");
  for (size_t i = 0; i < EI_CLASSIFIER_LABEL_COUNT; i++) {
    Serial.printf(" %s", ei_classifier_inferencing_categories[i]);
    if (strcmp(ei_classifier_inferencing_categories[i], WAKE_LABEL) == 0) found = true;
  }
  Serial.println(found ? "" : "   <- WAKE_LABEL not among these, fix it in wake.h");
  // core 0 next to the eyes; Wi-Fi and the mic loop stay responsive on core 1
  xTaskCreatePinnedToCoreWithCaps(wakeTask, "wake", 16384, nullptr, 2, &wakeTaskHandle, 0, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);   // stack in PSRAM: keeps fast memory for the secure connection
}

// give it mic audio while idle (not while recording or speaking)
void wakeFeed(const int16_t* s, int n) {
  if (!wakeOn || !wakeBuf[0] || !wakeBuf[1]) return;
  for (int i = 0; i < n; i++) {
    wakeBuf[wakeWhich][wakeFill++] = s[i];
    if (wakeFill == EI_CLASSIFIER_SLICE_SIZE) {
      wakeReady = wakeBuf[wakeWhich];
      wakeWhich ^= 1;
      wakeFill = 0;
      xTaskNotifyGive(wakeTaskHandle);
    }
  }
}

// true once when the first check passes (it may still turn out not to be "Hey Notch")
bool wakeHalfHeard() { if (!wakeHalf) return false; wakeHalf = false; return true; }

// true once per "Hey Notch"
bool wakeHeard() {
  if (!wakeFlag) return false;
  wakeFlag = false;
  return true;
}

#else   // wake word off: these do nothing, so the sketch builds without the library
static volatile float wakeLastScore = 0;
bool wakeOn = false, wakeDebug = false;
void wakeBegin() { prerollBegin(); Serial.println("Wake word off (set WAKE_WORD 1 in wake.h once the model is installed)"); }
void wakeFeed(const int16_t*, int) {}
bool wakeHeard() { return false; }
bool wakeHalfHeard() { return false; }
#endif
