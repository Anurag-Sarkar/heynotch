/*
  audio.h - Notch's ears and voice on the AMOLED board: two mics + echo cancellation, and the speaker.

  One I2S bus, both directions at once, 16 kHz, 4 x 16-bit TDM slots (tested with notch_audio_test):
    in  (ES7210):  slot 0 = mic A, slot 1 = copy of the speaker signal (echo reference), slot 2 = mic B, slot 3 = unused
    out (ES8311):  the same sample in every slot (the speaker chip plays the first one)
  If `audio test` shows a different layout: `slots <micA> <micB> <ref>` (saved).

  Mic path (its own task, core 1):
    both mics -> echo cancellation against the speaker copy (Espressif esp_aec, only while Notch has just made a sound)
              -> mixed to one channel -> micStream (the sketch reads it: wake word, streaming to the server)
    also: the last 1.5 s of both raw mics (sound direction, esp_doa), loudness for the face, and two "something
    happened" flags: a sudden loud sound (startle) and someone talking nearby (curious glance).

  Speaker path (its own task, core 1): a 40 s queue in PSRAM. The server's voice arrives at any sample rate
  (24 kHz today) and is converted to 16 kHz on the way in. Local sounds (chime, boot tune, alarm) go into the same queue.
  The amplifier is switched on when there is sound and off after a few quiet seconds (no hiss).
*/
#pragma once
#include <Arduino.h>
#include <ESP_I2S.h>
#include <Preferences.h>
#include <freertos/stream_buffer.h>
#include <algorithm>
#include "esp_aec.h"
#include "esp_doa.h"
#include "board.h"

#ifndef SPEAKER_AMP_DEFAULT
#define SPEAKER_AMP_DEFAULT 1      // 0 = never switch the speaker amplifier on (board with a damaged speaker connector)
#endif

namespace audio {

const int RATE = 16000, CH = 4;
I2SClass i2s;
uint8_t es8311 = 0, es7210 = 0;
Preferences prefs;

// ---- settings (saved in "notchaud") ----
int slotA = 0, slotB = 2, slotRef = 1;   // TDM slots of mic A, mic B, speaker copy
int refInput = 3;                        // ES7210 input (1-4) that carries the speaker copy (gets its own low gain)
int micGain = 8;                         // ES7210 gain step 0..14 (3 dB each): 8 = 24 dB
int refGain = 0;                         // gain step of the speaker copy
bool aecOn = true;
// Bluetooth set-up needs the fast internal memory the echo canceller holds: aecHold = true makes the mic task
// free it (and not make a new one) until it's set back to false. aecHeld says it has been freed.
volatile bool aecHold = false, aecHeld = false;
int aecChans = 2;                        // echo-cancel both mics (2) or only mic A (1, cheaper)
bool ampAllowed = SPEAKER_AMP_DEFAULT;
float spacingMm = 32;                    // centre of one mic hole to the other (measure it on your board)
bool flipDir = false;                    // sound direction left <-> right
float digitalGain = 1.0f;

// ---- shared state ----
StreamBufferHandle_t micStream = nullptr;   // mono 16-bit, echo-cancelled, for the sketch
volatile float micDb = -90;                 // loudness of the last 32 ms (dBFS)
volatile float slotDb[4] = {-90, -90, -90, -90};   // raw level of each TDM slot (for `audio test`)
volatile float micEnv = 0, spkEnv = 0;      // 0..1 for the face (your voice / Notch's voice)
// the mouth while Notch talks, worked out from the sound that's coming out of the speaker right now (0..1 each):
// open = how loud, wide = hissy / "ee" sounds (lots of zero crossings), round = deep "oo" / "oh" sounds (mostly lows)
volatile float lipOpen = 0, lipWide = 0, lipRound = 0;
volatile bool onsetFlag = false, voiceFlag = false;
volatile int onsetPos = 0, voicePos = 0;
volatile float onsetDb = -90;
volatile uint32_t aecUsMax = 0, aecUsSum = 0, aecBlocks = 0, rxBlocks = 0;
int blk = 512;                              // samples per block (= the echo canceller's frame, 32 ms)

// last 1.5 s of both raw mics (PSRAM), for the sound direction
const int HIST = 24000;
int16_t *histA = nullptr, *histB = nullptr;
volatile int histPos = 0;

// ---- speaker queue ----
const uint32_t RING = RATE * 40;            // 40 s
int16_t* ring = nullptr;
volatile uint32_t rHead = 0, rTail = 0;     // written (any task, under pushLock) / played (speaker task only)
volatile uint32_t clearTo = 0; volatile bool clearReq = false;   // "drop everything queued up to here" for the speaker task
volatile uint32_t voiceHead = 0;            // queue position just after the server's voice (vs the chip's own sounds)
SemaphoreHandle_t pushLock;
volatile uint32_t lastSoundMs = 0;          // when the speaker last played something that wasn't silence
volatile bool ampOn = false;
const uint32_t AMP_HOLD_MS = 8000;

// ---- volume of the chip's own sounds (follows the server's volume, see setVolumeDb in the sketch) ----
volatile float localGain = 1.0f;

// ======================================================================= codecs
void setGains() {
  for (int i = 1; i <= 4; i++) board::wr(es7210, 0x42 + i, 0x10 | (i == refInput ? refGain : micGain));
}
void initES8311() {
  uint8_t a = es8311;
  using board::wr;
  wr(a, 0x45, 0x00);
  wr(a, 0x01, 0x30); wr(a, 0x02, 0x00); wr(a, 0x03, 0x10); wr(a, 0x16, 0x24);
  wr(a, 0x04, 0x10); wr(a, 0x05, 0x00); wr(a, 0x0B, 0x00); wr(a, 0x0C, 0x00);
  wr(a, 0x10, 0x1F); wr(a, 0x11, 0x7F);
  wr(a, 0x00, 0x80);                       // slave mode, power on
  wr(a, 0x01, 0x3F);                       // clocks from the MCLK pin, all on
  wr(a, 0x02, 0x00); wr(a, 0x05, 0x00); wr(a, 0x03, 0x10); wr(a, 0x04, 0x10);   // 4.096 MHz / 16 kHz
  wr(a, 0x07, 0x00); wr(a, 0x08, 0xFF); wr(a, 0x06, 0x03);
  wr(a, 0x13, 0x10); wr(a, 0x1B, 0x0A); wr(a, 0x1C, 0x6A);
  wr(a, 0x09, 0x0C); wr(a, 0x0A, 0x0C);    // 16-bit standard I2S in and out
  wr(a, 0x17, 0xBF); wr(a, 0x0E, 0x02); wr(a, 0x12, 0x00); wr(a, 0x14, 0x1A);
  wr(a, 0x0D, 0x01); wr(a, 0x15, 0x40); wr(a, 0x37, 0x08); wr(a, 0x45, 0x00);
  wr(a, 0x32, 0xBF);                       // DAC volume 0 dB (Notch's volume is set on the server)
}
void initES7210() {
  uint8_t a = es7210;
  using board::wr;
  wr(a, 0x00, 0xFF); delay(5); wr(a, 0x00, 0x41);           // reset
  wr(a, 0x01, 0x3F);                                         // clocks off while setting up
  wr(a, 0x09, 0x30); wr(a, 0x0A, 0x30);
  wr(a, 0x23, 0x2A); wr(a, 0x22, 0x0A); wr(a, 0x20, 0x0A); wr(a, 0x21, 0x2A);   // high-pass filters
  board::upd(a, 0x08, 0x01, 0x00);                           // slave
  wr(a, 0x40, 0x43);                                         // analog power
  wr(a, 0x41, 0x70); wr(a, 0x42, 0x70);                      // mic bias
  wr(a, 0x07, 0x20);                                         // oversampling
  wr(a, 0x02, 0xC1);                                         // main clock for 4.096 MHz / 16 kHz
  wr(a, 0x04, 0x01); wr(a, 0x05, 0x00);                      // LRCK divider 256
  wr(a, 0x11, 0x60);                                         // 16-bit, I2S
  wr(a, 0x12, 0x02);                                         // TDM: all 4 channels on SDOUT1
  wr(a, 0x4B, 0x00); wr(a, 0x4C, 0x00);                      // power mics 1-2 and 3-4
  for (int i = 0; i < 4; i++) wr(a, 0x47 + i, 0x08);
  wr(a, 0x06, 0x00);                                         // power up
  wr(a, 0x01, 0x00);                                         // clocks on
  setGains();
}

void loadPrefs() {
  prefs.begin("notchaud", true);
  slotA = prefs.getInt("sa", slotA); slotB = prefs.getInt("sb", slotB); slotRef = prefs.getInt("sr", slotRef);
  refInput = prefs.getInt("ri", refInput); micGain = prefs.getInt("mg", micGain); refGain = prefs.getInt("rg", refGain);
  aecOn = prefs.getBool("aec", aecOn); aecChans = prefs.getInt("ac", aecChans);
  ampAllowed = prefs.getBool("amp", ampAllowed); spacingMm = prefs.getFloat("sp", spacingMm);
  flipDir = prefs.getBool("fl", flipDir); digitalGain = prefs.getFloat("dg", digitalGain);
  prefs.end();
}
void savePrefs() {
  prefs.begin("notchaud", false);
  prefs.putInt("sa", slotA); prefs.putInt("sb", slotB); prefs.putInt("sr", slotRef);
  prefs.putInt("ri", refInput); prefs.putInt("mg", micGain); prefs.putInt("rg", refGain);
  prefs.putBool("aec", aecOn); prefs.putInt("ac", aecChans);
  prefs.putBool("amp", ampAllowed); prefs.putFloat("sp", spacingMm);
  prefs.putBool("fl", flipDir); prefs.putFloat("dg", digitalGain);
  prefs.end();
}

// ======================================================================= speaker queue
inline uint32_t queued() { return clearReq ? rHead - clearTo : rHead - rTail; }
// ms until everything queued has been played (plus what sits in the I2S buffers, ~90 ms)
inline uint32_t msLeft() { uint32_t q = queued(); return q ? q / (RATE / 1000) + 90 : 0; }
inline bool busy() { return queued() > 0; }
// the server's voice is still playing (not just a chime or the alarm)
inline bool voiceBusy() { return (int32_t)(voiceHead - (clearReq ? clearTo : rTail)) > 0; }

void ampSet(bool on) {
  on = on && ampAllowed;
  if (on == ampOn) return;
  ampOn = on;
  digitalWrite(PIN_PA_EN, on ? HIGH : LOW);
}

// add 16 kHz samples to the queue (any task)
void push16k(const int16_t* s, int n) {
  if (!ring || !pushLock || n <= 0) return;
  xSemaphoreTake(pushLock, portMAX_DELAY);
  ampSet(true);
  for (int i = 0; i < n; i++) {
    if (rHead - rTail >= RING - 1) break;          // full: drop the rest (40 s queued means something is wrong)
    ring[rHead % RING] = s[i];
    rHead++;
  }
  xSemaphoreGive(pushLock);
}
// stop talking now: everything queued so far is dropped (sounds queued after this still play, e.g. the chime)
void clear() { if (!pushLock) return; xSemaphoreTake(pushLock, portMAX_DELAY); clearTo = rHead; clearReq = true; xSemaphoreGive(pushLock); }

// ---- converting the server's voice (e.g. 24 kHz) to 16 kHz: low-pass filter, then linear interpolation ----
struct Resampler {
  uint32_t inRate = 0;
  static const int NT = 24;
  float taps[NT], hist[NT]; int hpos = 0;
  float step = 1, frac = 0, prev = 0;
  bool filter = false;
  int16_t out[256]; int nout = 0;
  uint8_t carry = 0; bool hasCarry = false;      // an odd byte left over between WebSocket messages

  // every reply starts fresh (audio_start): no leftover byte or filter state from a reply that was cut off
  void start(uint32_t r) {
    r = constrain(r, 8000u, 48000u);
    inRate = r; step = (float)r / RATE; frac = 0; prev = 0; hpos = 0; hasCarry = false; nout = 0;
    memset(hist, 0, sizeof(hist));
    filter = r > RATE;
    if (filter) {                                   // windowed sinc, cut-off just under 8 kHz
      float fc = 7200.0f / r, sum = 0;
      for (int i = 0; i < NT; i++) {
        float m = i - (NT - 1) / 2.0f;
        float s = m == 0 ? 2 * fc : sinf(2 * PI * fc * m) / (PI * m);
        float w = 0.54f - 0.46f * cosf(2 * PI * i / (NT - 1));
        taps[i] = s * w; sum += taps[i];
      }
      for (int i = 0; i < NT; i++) taps[i] /= sum;
    }
  }
  inline void emit(float v) {
    if (nout >= 256) { push16k(out, nout); nout = 0; }
    out[nout++] = (int16_t)constrain(v, -32768.0f, 32767.0f);
  }
  inline void sample(float x) {
    float y = x;
    if (filter) {
      hist[hpos] = x; hpos = (hpos + 1) % NT;
      float acc = 0; int k = hpos;
      for (int i = 0; i < NT; i++) { acc += taps[i] * hist[k]; k = (k + 1) % NT; }
      y = acc;
    }
    while (frac <= 1.0f) { emit(prev + (y - prev) * frac); frac += step; }
    frac -= 1.0f; prev = y;
  }
  void bytes(const uint8_t* b, size_t len) {
    if (!inRate) start(24000);
    if (inRate == RATE) {                            // no conversion needed (copied: the bytes may not be 2-aligned)
      size_t i = 0;
      if (hasCarry && len) { out[0] = (int16_t)(carry | (b[0] << 8)); push16k(out, 1); i = 1; hasCarry = false; }
      while (i + 1 < len) {
        size_t n = min<size_t>((len - i) / 2, 256);
        memcpy(out, b + i, n * 2);
        push16k(out, n);
        i += n * 2;
      }
      if (i < len) { carry = b[i]; hasCarry = true; }
      voiceHead = rHead;
      return;
    }
    size_t i = 0;
    if (hasCarry && len) { sample((int16_t)(carry | (b[0] << 8))); i = 1; hasCarry = false; }
    for (; i + 1 < len; i += 2) sample((int16_t)(b[i] | (b[i + 1] << 8)));
    if (i < len) { carry = b[i]; hasCarry = true; }
    if (nout) { push16k(out, nout); nout = 0; }
    voiceHead = rHead;
  }
} voice;

// ---- the chip's own sounds, made at 16 kHz straight into the queue ----
// notes: {pitch Hz, length s, pause after s}. A soft "pluck" (quick attack, gentle fade) with a bit of 2nd harmonic.
void playNotes(const float (*notes)[3], int count, float volume) {
  static int16_t buf[256];
  for (int n = 0; n < count; n++) {
    float f = notes[n][0], ph = 0, ph2 = 0;
    int total = (int)(RATE * notes[n][1]), attack = (int)(RATE * 0.005f), gap = (int)(RATE * notes[n][2]);
    float tau = RATE * notes[n][1] * 0.45f;
    for (int i = 0; i < total + gap; i += 256) {
      int m = min(256, total + gap - i);
      for (int j = 0; j < m; j++) {
        int k = i + j;
        float env = k >= total ? 0 : (k < attack ? (float)k / attack : expf(-(k - attack) / tau));
        if (k < total && total - k < 64) env *= (total - k) / 64.0f;
        buf[j] = (int16_t)((sinf(ph) + 0.25f * sinf(ph2)) * volume * env * 0.8f);
        ph += 2 * PI * f / RATE;  if (ph > 2 * PI) ph -= 2 * PI;
        ph2 += 4 * PI * f / RATE; if (ph2 > 2 * PI) ph2 -= 2 * PI;
      }
      push16k(buf, m);
    }
  }
  memset(buf, 0, sizeof(buf));
  push16k(buf, 256);
}
// two quick rising notes with 8 ms fades: "I'm listening"
void chime(float volume) {
  static int16_t buf[256];
  const float notes[2][2] = {{880.0f, 0.07f}, {1320.0f, 0.09f}};
  const float fade = RATE * 0.008f;
  float ph = 0;
  for (auto& nt : notes) {
    int total = (int)(RATE * nt[1]);
    for (int i = 0; i < total; i += 256) {
      int m = min(256, total - i);
      for (int j = 0; j < m; j++) {
        int k = i + j;
        float env = fminf(1.0f, fminf((float)k, (float)(total - k)) / fade);
        buf[j] = (int16_t)(sinf(ph) * volume * env);
        ph += 2 * PI * nt[0] / RATE; if (ph > 2 * PI) ph -= 2 * PI;
      }
      push16k(buf, m);
    }
  }
  memset(buf, 0, sizeof(buf));
  push16k(buf, 256);
}

// ======================================================================= tasks
void speakerTask(void*) {
  static int16_t frame[256 * CH];
  // ~96 ms delay (6 blocks of 16 ms): what we write now comes out of the speaker after the I2S buffers (~90 ms)
  const int DLY = 6;
  struct Lip { float env, open, wide, round; } hist[DLY] = {};
  int eh = 0; float lp = 0; int16_t prevS = 0;
  for (;;) {
    if (clearReq) { xSemaphoreTake(pushLock, portMAX_DELAY); if ((int32_t)(clearTo - rTail) > 0) rTail = clearTo; clearReq = false; xSemaphoreGive(pushLock); }
    uint32_t avail = rHead - rTail, take = min<uint32_t>(avail, 256);
    if (avail && !ampOn) ampSet(true);
    float sq = 0, lowSq = 0; int zc = 0; bool sound = false;
    for (int i = 0; i < 256; i++) {
      int16_t s = 0;
      if (i < (int)take) { s = ring[(rTail + i) % RING]; if (s > 40 || s < -40) sound = true; }
      sq += (float)s * s;
      lp += 0.27f * ((float)s - lp); lowSq += lp * lp;              // below ~800 Hz
      if ((s >= 0) != (prevS >= 0) && abs(s - prevS) > 60) zc++;    // zero crossings (ignoring tiny noise)
      prevS = s;
      for (int c = 0; c < CH; c++) frame[i * CH + c] = s;
    }
    rTail += take;
    if (sound) lastSoundMs = millis();
    float db = 10 * log10f(sq / 256 / 1073741824.0f + 1e-12f);
    Lip& now = hist[eh];
    now.env = constrain((db + 45) / 30, 0.0f, 1.0f);
    now.open = constrain((db + 44) / 22, 0.0f, 1.0f);
    float zcr = zc / 256.0f, low = sq > 1 ? lowSq / sq : 0;
    now.wide = now.open > 0.05f ? constrain((zcr - 0.06f) / 0.16f, 0.0f, 1.0f) : 0;
    now.round = now.open > 0.05f ? constrain((low - 0.72f) / 0.22f, 0.0f, 1.0f) * (1 - now.wide) : 0;
    eh = (eh + 1) % DLY;
    const Lip& out = hist[eh];                        // the oldest one: what's coming out of the speaker now
    float e = out.env;
    spkEnv = e > spkEnv ? spkEnv * 0.3f + e * 0.7f : spkEnv * 0.85f + e * 0.15f;
    lipOpen = out.open; lipWide = out.wide; lipRound = out.round;
    if (!avail && ampOn && millis() - lastSoundMs > AMP_HOLD_MS) ampSet(false);
    i2s.write((uint8_t*)frame, sizeof(frame));        // waits for room: this is what paces the speaker
  }
}

// ======================================================================= music (so Notch can dance)
// Music = sound that keeps going, with a beat that repeats at a steady tempo. Every 32 ms block the sound is split
// into 4 bands (bass, low-mid, mid, treble) and an "onset" is how much the bands got louder at once: drums, plucks
// and chords hit several bands together and repeat; a voice mostly moves one band and never keeps time.
// Every 0.5 s it looks at the last 6 s and asks:
//   sound   - was there sound most of the time (> 75%)?
//   beat    - do the onsets repeat at 60-190 BPM (autocorrelation > musicBeatMin)?
//   tempo   - is it the same tempo as the last few looks (talk wanders, songs keep time)?
//   dips    - few sudden quiet gaps (talking stops between words and sentences, songs don't)?
//   spiky   - are the onsets sharp hits standing well above the in-between (a fan or an air conditioner is a steady
//             hiss: every block jitters a little, nothing stands out)? Two measures: kurtosis, and loud hits (95th
//             percentile) vs. the typical block (median). Songs with a smooth texture and no hits get missed: better
//             than dancing to the AC.
// All yes N times in a row = music; four clear no-s = it stopped. Tested on 10 real songs through a phone, a
// laptop and a speaker across a room, against talking, video calls, fans and AC hum (scratch tests, not on the robot).
// While music plays, lastBeatMs follows the onsets that land near where the next beat should be.
volatile bool music = false;
volatile uint32_t beatMs = 500, lastBeatMs = 0;
volatile float musicScore = 0, musicActive = 0, musicDips = 0, musicSpiky = 0, musicHits = 0;
volatile int musicSteady = 0;
bool musicShow = false;
bool musicEager = false;                    // "Notch, dance": two yes-es in a row are enough (it was asked)
float musicMinDb = -52;                     // quieter than this counts as a gap
float musicBeatMin = .18f, musicDipMax = .20f, musicSpikyMin = 6.0f, musicHitsMin = 5.5f;
const int MH = 192;                         // 6.1 s of 32 ms blocks
static float onsetH[MH], levH[MH];
static int mhPos = 0, mhCount = 0, musicRun = 0, musicOff = 0;
static float onMean = 0, onVar = 1;
static int lagH[5] = {0}, lagN = 0, lagPos = 0;
// Butterworth band filters at 16 kHz (2nd order; the two middle bands are band-passes = two stages each)
struct Biq { float b0, b1, b2, a1, a2, z1, z2; };
static Biq bq[6] = {
  {0.00146031631f, 0.00292063261f, 0.00146031631f, -1.88903308f, 0.894874345f, 0, 0},   // bass  < 200 Hz
  {0.0118576826f, 0.0237153653f, 0.0118576826f, -1.70984482f, 0.777579136f, 0, 0},      // low-mid 200-800
  {1.f, -2.f, 1.f, -1.91397427f, 0.921621788f, 0, 0},
  {0.113986681f, 0.227973362f, 0.113986681f, -0.689215377f, 0.418264233f, 0, 0},        // mid 800-3000
  {1.f, -2.f, 1.f, -1.6110083f, 0.718813046f, 0, 0},
  {0.418163346f, -0.836326692f, 0.418163346f, -0.462938025f, 0.209715358f, 0, 0},       // treble > 3000
};
static const int BQ_FIRST[4] = {0, 1, 3, 5}, BQ_COUNT[4] = {1, 2, 2, 1};
static float bandPrev[4] = {-90, -90, -90, -90};
static inline float biq(Biq& f, float x) {      // transposed direct form II
  float y = f.b0 * x + f.z1; f.z1 = f.b1 * x - f.a1 * y + f.z2; f.z2 = f.b2 * x - f.a2 * y; return y;
}
void musicFeed(const int16_t* pcm, int n, float db, uint32_t now) {
  float on = 0;
  for (int b = 0; b < 4; b++) {
    double q = 0;
    for (int i = 0; i < n; i++) {
      float y = pcm[i];
      for (int k = BQ_FIRST[b]; k < BQ_FIRST[b] + BQ_COUNT[b]; k++) y = biq(bq[k], y);
      q += (double)y * y;
    }
    float e = fmaxf(-75.f, 10 * log10f((float)(q / n) / 1073741824.0f + 1e-12f));   // below the hiss: ignore
    on += fmaxf(0, e - bandPrev[b]); bandPrev[b] = e;
  }
  onsetH[mhPos] = on; levH[mhPos] = db; mhPos = (mhPos + 1) % MH;
  onMean += (on - onMean) * .05f; onVar += ((on - onMean) * (on - onMean) - onVar) * .05f;
  // follow the beat: a clear onset near where the next beat is due
  if (music) {
    uint32_t since = now - lastBeatMs;
    if (on > onMean + 2 * sqrtf(onVar) && db > musicMinDb && since > beatMs * 6 / 10) lastBeatMs = now;
    else if (since > beatMs * 3 / 2) lastBeatMs += beatMs;   // no clear hit: keep the beat going
  }
  if (++mhCount < 16) return;
  mhCount = 0;
  int active = 0; float mean = 0;
  for (int i = 0; i < MH; i++) { if (levH[i] > musicMinDb) active++; mean += onsetH[i]; }
  mean /= MH;
  static float x[MH], srt[MH];
  double s0 = 0, s4 = 0;
  for (int i = 0; i < MH; i++) { x[i] = onsetH[(mhPos + i) % MH] - mean; double v2 = (double)x[i] * x[i]; s0 += v2; s4 += v2 * v2; }
  float spiky = s0 > 1e-6 ? (float)(s4 / MH / ((s0 / MH) * (s0 / MH))) : 0;   // kurtosis: hits vs. smooth hiss
  float best = 0; int bestLag = 16; float rl[32] = {0};
  if (s0 > 1e-3) for (int lag = 10; lag <= 31; lag++) {
    double r = 0; for (int i = lag; i < MH; i++) r += x[i] * x[i - lag];
    rl[lag] = (float)(r / s0);
    if (rl[lag] > best) { best = rl[lag]; bestLag = lag; }
  }
  // a beat at half speed always looks strong too (every 2nd beat lines up): prefer the faster one when it's close
  int half = (bestLag + 1) / 2;
  for (int h = half - 1; h <= half + 1; h++) if (h >= 10 && h < bestLag && rl[h] >= best * .6f) { bestLag = h; break; }
  // quiet dips: blocks more than 10 dB under the loud part (the 80th percentile) of the last 6 s
  memcpy(srt, onsetH, sizeof(srt)); std::sort(srt, srt + MH);
  float hits = srt[(int)(MH * .95f)] / (srt[MH / 2] + .1f);       // loud hits vs. the typical block
  memcpy(srt, levH, sizeof(srt)); std::sort(srt, srt + MH);
  float p80 = srt[(int)(MH * .8f)]; int dipN = 0;
  for (int i = 0; i < MH; i++) if (levH[i] < p80 - 10) dipN++;
  float dips = (float)dipN / MH;
  // same tempo as the last few looks (or double / half of it)
  int steady = 0;
  for (int i = 0; i < lagN; i++) { int P = lagH[i]; if (abs(bestLag - P) <= 1 || abs(bestLag - 2 * P) <= 1 || abs(2 * bestLag - P) <= 1) steady++; }
  lagH[lagPos] = bestLag; lagPos = (lagPos + 1) % 5; if (lagN < 5) lagN++;
  float frac = (float)active / MH;
  musicActive = frac; musicScore = best; musicDips = dips; musicSpiky = spiky; musicHits = hits; musicSteady = steady;
  bool yes = frac > .75f && best > musicBeatMin && steady >= 3 && dips < musicDipMax && spiky > musicSpikyMin && hits > musicHitsMin;
  musicRun = yes ? musicRun + 1 : 0;
  if (!music && musicRun >= (musicEager ? 2 : 3)) { music = true; beatMs = bestLag * 32; lastBeatMs = now; musicOff = 0; }
  else if (music) {
    if (frac < .55f || best < .10f || dips > .35f) { if (++musicOff >= 4) music = false; }
    else { musicOff = 0; if (best > .25f) beatMs = (uint32_t)(beatMs * .7f + bestLag * 32 * .3f); }
  }
  if (musicShow) Serial.printf("[music] sound %.0f%% | beat %.2f at %d BPM | tempo kept %d/5 | dips %.0f%% | spiky %.1f | hits %.1f | %s\n",
                               frac * 100, best, 60000 / (bestLag * 32), steady, dips * 100, spiky, hits, music ? "MUSIC" : "no music");
}

// ======================================================================= little sounds of its own (life.h)
// a hum: soft sine with a slow start and end, a touch of 2nd harmonic and vibrato, like "mmm-mm-mmm"
void hum(const float (*notes)[2], int count, float volume) {
  static int16_t buf[256];
  float ph = 0, ph2 = 0, vib = 0;
  for (int n = 0; n < count; n++) {
    float f = notes[n][0]; int total = (int)(RATE * notes[n][1]);
    for (int i = 0; i < total; i += 256) {
      int m = min(256, total - i);
      for (int j = 0; j < m; j++) {
        int k = i + j;
        float env = fminf(1.0f, fminf(k / (RATE * .04f), (total - k) / (RATE * .07f)));
        if (f <= 0) env = 0;                                 // a rest
        vib += 2 * PI * 5.2f / RATE;
        float ff = f * (1 + .012f * sinf(vib));
        ph += 2 * PI * ff / RATE; if (ph > 2 * PI) ph -= 2 * PI;
        ph2 += 4 * PI * ff / RATE; if (ph2 > 2 * PI) ph2 -= 2 * PI;
        buf[j] = (int16_t)((sinf(ph) + .3f * sinf(ph2)) * volume * env * .75f);
      }
      push16k(buf, m);
    }
  }
}
// a pitch glide (hiccup "hic", the "ah" before a sneeze)
void glide(float f0, float f1, float dur, float volume, float noiseMix = 0) {
  static int16_t buf[256];
  int total = (int)(RATE * dur); float ph = 0, lp = 0;
  for (int i = 0; i < total; i += 256) {
    int m = min(256, total - i);
    for (int j = 0; j < m; j++) {
      int k = i + j; float t = (float)k / total;
      float env = fminf(1.0f, fminf(k / (RATE * .01f), (total - k) / (RATE * .03f)));
      float f = f0 + (f1 - f0) * t;
      ph += 2 * PI * f / RATE; if (ph > 2 * PI) ph -= 2 * PI;
      float nz = (float)(esp_random() & 0xFFFF) / 32768.0f - 1; lp += (nz - lp) * .35f;
      buf[j] = (int16_t)(((1 - noiseMix) * (sinf(ph) + .4f * sinf(2 * ph)) * .7f + noiseMix * lp * 1.6f) * volume * env);
    }
    push16k(buf, m);
  }
}
// "choo": a burst of breathy noise, loud at the start and fading
void choo(float dur, float volume) {
  static int16_t buf[256];
  int total = (int)(RATE * dur); float lp = 0, hp = 0, prev = 0;
  for (int i = 0; i < total; i += 256) {
    int m = min(256, total - i);
    for (int j = 0; j < m; j++) {
      int k = i + j;
      float env = fminf(1.0f, k / (RATE * .008f)) * expf(-3.2f * k / total);
      float nz = (float)(esp_random() & 0xFFFF) / 32768.0f - 1;
      lp += (nz - lp) * .55f; hp = lp - prev; prev = lp;      // a "ch" band: not too hissy, not too dull
      buf[j] = (int16_t)((hp * 1.4f + lp * .5f) * volume * env);
    }
    push16k(buf, m);
  }
}

// ---- named sounds for activities (activity.h): all made here, nothing to store ----
const float HUM1[][2] = {{392, .22f}, {440, .22f}, {494, .3f}, {0, .08f}, {440, .2f}, {392, .4f}};
const float HUM2[][2] = {{523, .18f}, {587, .18f}, {659, .36f}, {0, .1f}, {587, .18f}, {523, .18f}, {494, .42f}};
const float HUM3[][2] = {{330, .3f}, {392, .2f}, {440, .2f}, {392, .3f}, {0, .1f}, {330, .5f}};
void wavFile(const char* path, float gain);           // below: a 16-bit mono WAV from the robot's flash
// true if it knows the sound. volume: 0..1 of a normal "pop" (the server's volume applies on top)
bool sound(const char* n, float volume = 1) {
  float v = 4200 * volume * localGain;
  auto is = [&](const char* k) { return !strcmp(n, k); };
  if (!strncmp(n, "file:", 5)) { wavFile(n + 5, volume); return true; }
  if (is("pop")) glide(600, 1400, .05f, v);
  else if (is("ding")) { const float N[][3] = {{1568, .35f, 0}}; playNotes(N, 1, v * .8f); }
  else if (is("boing")) { glide(180, 520, .16f, v); glide(520, 240, .18f, v * .8f); }
  else if (is("page")) { glide(2600, 1400, .13f, v * .55f, .9f); }
  else if (is("whoosh")) { glide(300, 900, .32f, v * .7f, .95f); }
  else if (is("tick")) glide(2200, 1900, .015f, v * .7f);
  else if (is("click")) glide(1500, 900, .02f, v * .8f);
  else if (is("beep")) glide(1000, 1000, .08f, v * .7f);
  else if (is("beeps")) { glide(880, 880, .07f, v * .6f); glide(1175, 1175, .07f, v * .6f); glide(1568, 1568, .1f, v * .6f); }
  else if (is("zap")) glide(1800, 180, .22f, v * .7f, .2f);
  else if (is("snore")) { glide(90, 130, .7f, v * .8f, .55f); }
  else if (is("chomp")) { choo(.06f, v * 1.2f); glide(200, 150, .05f, v * .5f); }
  else if (is("slurp")) glide(300, 950, .38f, v * .7f, .55f);
  else if (is("whistle")) { glide(1200, 1900, .28f, v * .6f); glide(1900, 1300, .3f, v * .6f); }
  else if (is("splash")) choo(.45f, v * 1.4f);
  else if (is("ring")) { for (int i = 0; i < 6; i++) glide(i & 1 ? 1800 : 1400, i & 1 ? 1800 : 1400, .06f, v * .55f); }
  else if (is("tada")) { const float N[][3] = {{523, .1f, .02f}, {659, .1f, .02f}, {784, .1f, .02f}, {1047, .35f, 0}}; playNotes(N, 4, v * .9f); }
  else if (is("buzz")) glide(210, 250, .5f, v * .45f, .25f);
  else if (is("clap")) { choo(.03f, v * 1.5f); }
  else if (is("drum")) glide(120, 45, .16f, v * 1.1f, .1f);
  else if (is("bubble")) glide(400, 950, .06f, v * .7f);
  else if (is("sparkle")) { const float N[][3] = {{1568, .08f, 0}, {2093, .08f, 0}, {2637, .16f, 0}}; playNotes(N, 3, v * .6f); }
  else if (is("aww")) glide(520, 290, .5f, v * .7f, .15f);
  else if (is("yay")) { glide(420, 820, .22f, v * .8f, .1f); glide(820, 880, .18f, v * .8f, .1f); }
  else if (is("oops")) { glide(700, 420, .16f, v * .7f); glide(520, 360, .16f, v * .7f); }
  else if (is("shutter")) { glide(1500, 900, .02f, v * .8f); choo(.05f, v * .8f); }
  else if (is("ahh")) glide(330, 430, .35f, v * .5f, .35f);
  else if (is("choo")) choo(.34f, v * 1.2f);
  else if (is("hiccup")) glide(900, 1250, .07f, v * .6f);
  else if (is("om")) { const float N[][2] = {{131, 2.2f}}; hum(N, 1, v * .6f); }
  else if (is("hum")) { int t = esp_random() % 3; if (t == 0) hum(HUM1, 6, v * .6f); else if (t == 1) hum(HUM2, 7, v * .6f); else hum(HUM3, 6, v * .6f); }
  else return false;
  return true;
}

void micTask(void*) {
  aec_handle_t* aec = nullptr;
  int aecMadeCh = 0;
  int16_t *raw = (int16_t*)heap_caps_malloc(blk * CH * 2, MALLOC_CAP_INTERNAL);
  int16_t *in = (int16_t*)heap_caps_aligned_alloc(16, blk * 2 * 2, MALLOC_CAP_INTERNAL);
  int16_t *ref = (int16_t*)heap_caps_aligned_alloc(16, blk * 2, MALLOC_CAP_INTERNAL);
  int16_t *out = (int16_t*)heap_caps_aligned_alloc(16, blk * 2 * 2, MALLOC_CAP_INTERNAL);
  int16_t *mono = (int16_t*)heap_caps_malloc(blk * 2, MALLOC_CAP_INTERNAL);
  if (!raw || !in || !ref || !out || !mono) { Serial.println("[audio] out of memory for the mic task"); vTaskDelete(nullptr); }
  bool aecFailed = false;
  float bg = -60; int voiceRun = 0; uint32_t lastOnset = 0, lastVoice = 0;
  for (;;) {
    size_t got = i2s.readBytes((char*)raw, blk * CH * 2);
    int n = got / (2 * CH);
    if (n < blk) continue;
    rxBlocks++;
    int16_t *a = in, *b = in + blk;
    for (int c = 0; c < CH; c++) {
      double q = 0; for (int i = 0; i < blk; i += 2) q += (double)raw[i * CH + c] * raw[i * CH + c];
      float d = 10 * log10f((float)(q / (blk / 2)) / 1073741824.0f + 1e-12f);
      slotDb[c] = slotDb[c] * 0.7f + d * 0.3f;
    }
    for (int i = 0; i < blk; i++) {
      a[i] = raw[i * CH + slotA]; b[i] = raw[i * CH + slotB]; ref[i] = raw[i * CH + slotRef];
      histA[(histPos + i) % HIST] = a[i]; histB[(histPos + i) % HIST] = b[i];
    }
    histPos = (histPos + blk) % HIST;

    // echo cancellation, only around the time Notch makes a sound (it costs CPU, and there's nothing to cancel otherwise)
    bool recent = busy() || millis() - lastSoundMs < 1500;
    int16_t *oa = a, *ob = b;
    if (aecHold) { if (aec) { aec_destroy(aec); aec = nullptr; aecMadeCh = 0; } aecHeld = true; }
    else aecHeld = false;
    if (aecOn && recent && !aecFailed && !aecHold) {
      if (!aec || aecMadeCh != aecChans) {
        if (aec) aec_destroy(aec);
        aec = aec_create(RATE, 4, aecChans, AEC_MODE_SR_LOW_COST);
        aecMadeCh = aecChans;
        if (!aec) { aecFailed = true; Serial.println("[audio] echo canceller couldn't start (memory?): off"); }
        if (aec && aec_get_chunksize(aec) != blk) { Serial.printf("[audio] echo canceller wants %d-sample frames, not %d: off\n", aec_get_chunksize(aec), blk); aec_destroy(aec); aec = nullptr; aecOn = false; }
      }
      if (aec) {
        uint32_t t = micros();
        aec_process(aec, in, ref, out);
        uint32_t us = micros() - t; aecUsSum += us; aecBlocks++; if (us > aecUsMax) aecUsMax = us;
        oa = out; if (aecChans == 2) ob = out + blk;
      }
    }
    // one channel: both mics together (the noise in each is different, your voice is the same: a little cleaner)
    double sq = 0;
    for (int i = 0; i < blk; i++) {
      float v = aecChans == 2 || !(aecOn && recent && aec) ? ((float)oa[i] + ob[i]) * 0.5f : (float)oa[i];
      int32_t s = (int32_t)(v * digitalGain);
      s = constrain(s, -32768, 32767);
      mono[i] = (int16_t)s; sq += (double)s * s;
    }
    float db = 10 * log10f((float)(sq / blk) / 1073741824.0f + 1e-12f);
    micDb = db;
    float e = constrain((db + 50) / 35, 0.0f, 1.0f);
    micEnv = e > micEnv ? micEnv * 0.4f + e * 0.6f : micEnv * 0.85f + e * 0.15f;
    // background level: follows quiet quickly, loud slowly
    if (db < bg) bg = bg * 0.8f + db * 0.2f; else bg += 0.03f;
    bool spkNear = recent;                              // don't react to Notch's own voice
    uint32_t now = millis();
    if (!spkNear) musicFeed(mono, blk, db, now);       // music (dancing): not while Notch itself makes sound
    if (!spkNear && !music && db > -38 && db - bg > 16 && now - lastOnset > 3000) {
      lastOnset = now; onsetDb = db; onsetPos = histPos; onsetFlag = true;
    }
    if (!spkNear && !music && db > -52 && db - bg > 9) voiceRun += 32; else voiceRun = max(0, voiceRun - 16);
    if (voiceRun >= 320 && now - lastVoice > 6000) { lastVoice = now; voicePos = histPos; voiceFlag = true; voiceRun = 0; }
    xStreamBufferSend(micStream, mono, blk * 2, 0);    // full (sketch busy): drop, never block the mics
  }
}

// ======================================================================= sound direction
doa_handle_t* doa = nullptr;
const int DOA_N = 1024;
void makeDoa() {
  if (doa) esp_doa_destroy(doa);
  doa = esp_doa_create(RATE, 5, spacingMm / 1000.0f, DOA_N);
}
static int16_t da[DOA_N], dbb[DOA_N];
static float levelDb(const int16_t* s, int n) { double q = 0; for (int i = 0; i < n; i++) q += (double)s[i] * s[i]; return 10 * log10f((float)(q / n) / 1073741824.0f + 1e-12f); }
// direction (0 = one end of the mic line, 90 = straight ahead (or behind), 180 = the other end) of the loudest part
// of the `spanMs` before history position `end`. -1 = no clear sound.
float direction(int end, int spanMs = 1200) {
  if (!doa) return -1;
  int span = spanMs * (RATE / 1000);
  float best = -200, angs[24], dbs[24]; int na = 0;
  for (int off = span; off >= DOA_N && na < 24; off -= DOA_N / 2) {
    int st = end - off; while (st < 0) st += HIST;
    for (int i = 0; i < DOA_N; i++) { int k = (st + i) % HIST; da[i] = histA[k]; dbb[i] = histB[k]; }
    float d = levelDb(da, DOA_N);
    angs[na] = esp_doa_process(doa, da, dbb); dbs[na] = d; na++;
    if (d > best) best = d;
  }
  if (!na || best < -60) return -1;
  float pick[24]; int np = 0;
  for (int i = 0; i < na; i++) if (dbs[i] > best - 8) pick[np++] = angs[i];
  std::sort(pick, pick + np);
  float ang = np ? pick[np / 2] : 90;
  return flipDir ? 180 - ang : ang;
}

// ======================================================================= start / test
bool begin() {
  loadPrefs();
  pushLock = xSemaphoreCreateMutex();
  ring = (int16_t*)ps_malloc(RING * 2);
  histA = (int16_t*)ps_malloc(HIST * 2); histB = (int16_t*)ps_malloc(HIST * 2);
  if (!ring || !histA || !histB) { Serial.println("[audio] no PSRAM: Tools > PSRAM > OPI PSRAM"); return false; }
  memset(histA, 0, HIST * 2); memset(histB, 0, HIST * 2);
  static uint8_t* sbStore = (uint8_t*)ps_malloc(RATE * 2 * 2 + 1);   // 2 s of mono
  static StaticStreamBuffer_t sbStruct;
  if (!sbStore) { Serial.println("[audio] no memory for the mic buffer"); return false; }
  micStream = xStreamBufferCreateStatic(RATE * 2 * 2, blk * 2, sbStore, &sbStruct);

  i2s.setPins(PIN_I2S_BCLK, PIN_I2S_WS, PIN_I2S_DOUT, PIN_I2S_DIN, PIN_I2S_MCLK);
  if (!i2s.begin(I2S_MODE_TDM, RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, 0x0F)) { Serial.println("[audio] I2S start failed"); return false; }
  delay(50);
  for (uint8_t a : {0x18, 0x19}) if (board::present(a)) { es8311 = a; break; }
  for (uint8_t a : {0x40, 0x41, 0x42, 0x43}) if (board::present(a)) { es7210 = a; break; }
  if (es8311) initES8311(); else Serial.println("[audio] speaker chip (ES8311) not found");
  if (es7210) initES7210(); else Serial.println("[audio] mic chip (ES7210) not found");
  makeDoa();
  xTaskCreatePinnedToCoreWithCaps(speakerTask, "spk", 4096, nullptr, 5, nullptr, 1, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);   // stack in PSRAM
  // core 0: the mics + echo cancellation are the heaviest audio work; core 1 is kept for the face (and the speaker)
  if (es7210) xTaskCreatePinnedToCore(micTask, "mic", 6144, nullptr, 6, nullptr, 0);
  Serial.printf("[audio] mic gain %d dB, echo cancel %s (%d mic%s), speaker amp %s, mics %.0f mm apart\n",
                micGain * 3, aecOn ? "on" : "off", aecChans, aecChans == 2 ? "s" : "", ampAllowed ? "allowed" : "OFF", spacingMm);
  return es7210 != 0;
}

// a 16-bit mono WAV from the robot's flash (FATFS), any sample rate (converted like the server's voice)
void wavFile(const char* path, float gain) {
  extern bool wavOpen(const char* path, uint8_t** data, size_t* len, uint32_t* rate);
  uint8_t* d = nullptr; size_t n = 0; uint32_t rate = 16000;
  if (!wavOpen(path, &d, &n, &rate)) { Serial.printf("[sound] can't play %s (16-bit mono WAV in the robot's flash)\n", path); return; }
  if (gain != 1) { int16_t* p = (int16_t*)d; for (size_t i = 0; i < n / 2; i++) p[i] = (int16_t)constrain(p[i] * gain * localGain, -32768.0f, 32767.0f); }
  static Resampler r; r.start(rate); r.bytes(d, n);
  free(d);
}

void printStats() {
  Serial.printf("[audio] mic blocks %u, echo cancel %u blocks avg %.1f ms (max %.1f ms of 32), queue %u ms, amp %s, level %.0f dB\n",
                (unsigned)rxBlocks, (unsigned)aecBlocks, aecBlocks ? aecUsSum / 1000.0f / aecBlocks : 0.0f, aecUsMax / 1000.0f,
                (unsigned)msLeft(), ampOn ? "on" : "off", micDb);
  aecUsSum = aecBlocks = aecUsMax = 0; rxBlocks = 0;
}

// `audio test`: 1 kHz tone into the speaker chip for 3 s, then quiet for 3 s, and the level of each of the 4 slots.
// The slot that jumps with the tone is the speaker copy (echo reference); the mic slots jump when you clap.
void test() {
  Serial.println("[audio test] 3 s quiet (clap now: the two mic slots jump), then a soft 1 kHz tone into the speaker chip");
  Serial.println("             (the slot that jumps with the tone is the speaker copy for echo cancellation)");
  for (int k = 0; k < 6; k++) {
    delay(500);
    Serial.printf("  [quiet]  slot0 %5.0f dB  slot1 %5.0f dB  slot2 %5.0f dB  slot3 %5.0f dB\n", slotDb[0], slotDb[1], slotDb[2], slotDb[3]);
  }
  static int16_t tone[RATE / 10]; float ph = 0;
  for (int k = 0; k < 30; k++) {
    for (int i = 0; i < RATE / 10; i++) { tone[i] = (int16_t)(sinf(ph) * 6000); ph += 2 * PI * 1000 / RATE; if (ph > 2 * PI) ph -= 2 * PI; }
    push16k(tone, RATE / 10);
  }
  for (int k = 0; k < 6; k++) {
    delay(500);
    Serial.printf("  [tone ]  slot0 %5.0f dB  slot1 %5.0f dB  slot2 %5.0f dB  slot3 %5.0f dB\n", slotDb[0], slotDb[1], slotDb[2], slotDb[3]);
  }
  Serial.printf("  now: mic A = slot %d, mic B = slot %d, speaker copy = slot %d. Change with: slots <micA> <micB> <ref>\n", slotA, slotB, slotRef);
}

// free the echo canceller's memory (for Bluetooth set-up) and wait until it's done; false = give it back
void holdAec(bool hold) {
  aecHold = hold;
  if (!hold) return;
  for (int i = 0; i < 40 && !aecHeld; i++) delay(10);   // the mic task notices within one 32 ms block
}
}  // namespace audio
