/*
  screen.h - the face on the 1.75" round AMOLED: the studio's fluid face engine (face_engine.h), drawn in its own task.

  Same drawing path as the tested notch_face sketch: only the changed area is painted, in 24-row strips in fast
  internal RAM, core 1 paints one strip while core 0 sends the previous one by DMA, synced to the panel's refresh.

  Anything that changes the face (moods, animations, effects, text) goes through a small queue, so the drawing task is
  the only one that ever touches the engine. Gaze (lookX/lookY), Notch's voice (talk) and yours (listen) are plain
  numbers the other parts of the robot set.

  Studio faces: put notch_face.json on a microSD card, or paste it into the Serial Monitor (saved in flash).
*/
#pragma once
#include <Arduino.h>
#include <Arduino_GFX_Library.h>
#include <SD_MMC.h>
#include <FFat.h>
#include <driver/spi_master.h>
#include <Preferences.h>
#include "board.h"
#include "face_engine.h"
#include "face_json.h"
#include "default_face.h"
#include "imu_wobble.h"

namespace screen {

#define QSPI_HZ 80000000
Arduino_DataBus* bus = new Arduino_ESP32QSPI(PIN_LCD_CS, PIN_LCD_SCLK, PIN_LCD_D0, PIN_LCD_D1, PIN_LCD_D2, PIN_LCD_D3, true);
Arduino_CO5300* gfx = new Arduino_CO5300(bus, PIN_LCD_RESET, 0, face::SW, face::SW, 6, 0, 0, 0);
face::Engine eng;

// ---- what the rest of the robot sets ----
volatile float lookX = 0, lookY = 0;   // px from the centre
volatile bool lookOn = false;
volatile float talk = 0, listen = 0;   // 0..1
// the talking mouth: on while Notch speaks; open / wide / round follow its voice (audio.h lipOpen/lipWide/lipRound)
volatile bool mouthOn = false;
volatile float mouthOpen = 0, mouthWide = 0, mouthRound = 0;
int mouthMode = 2;                     // 0 = never, 1 = only while talking, 2 = always, with each mood's own mouth
                                       // (saved: `mouth off|talking|always`)
volatile uint8_t overlay = 0;          // 0 = none, 1 = connecting to Wi-Fi, 2 = thinking (set by the sketch)
volatile uint8_t overlayTest = 0;      // `test wifi` / `test think`: show one now, whatever the sketch says (0 = off)
volatile uint32_t statusColor = 0;     // small dot at the bottom: 0 = none (all fine)
volatile bool showStats = false;
volatile float fps = 0;

// ---- commands to the drawing task ----
enum CmdKind : uint8_t { C_MOOD, C_ANIM, C_FX, C_BOOP, C_TOUCH, C_SLEEP, C_TEXT, C_TEXT_OFF, C_BRIGHT, C_BASE, C_JSON, C_IDLE, C_ANTICS, C_SLEEP_AFTER, C_LIST, C_END_THINK,
               C_PROP_SHOW, C_PROP_IMG, C_PROP_MOVE, C_PROP_BOB, C_PROP_HIDE, C_PROP_TRACK, C_MARKS, C_WAKE, C_PERK };
struct Cmd { CmdKind k; uint32_t ms; char a[40]; float f[5]; const void* p; };
QueueHandle_t cmdQ;
String* pendingJson = nullptr;          // a whole face file to load (owned by the drawing task once queued)
char textLines[3][48];

void post(CmdKind k, const char* a = "", uint32_t ms = 0, const void* p = nullptr, float f0 = 0, float f1 = 0, float f2 = 0,
          float f3 = 0, float f4 = 0) {
  if (!cmdQ) return;
  Cmd c; c.k = k; c.ms = ms; strlcpy(c.a, a ? a : "", sizeof(c.a)); c.p = p;
  c.f[0] = f0; c.f[1] = f1; c.f[2] = f2; c.f[3] = f3; c.f[4] = f4;
  xQueueSend(cmdQ, &c, 0);
}
// props (activity.h): small pictures over the face. The sprite must stay in memory while it's shown (the pack does).
void propShow(const char* id, const face::Engine::Sprite* s, float x, float y, float scale, int mode) { post(C_PROP_SHOW, id, 0, s, x, y, scale, mode); }
void propImg(const char* id, const face::Engine::Sprite* s) { post(C_PROP_IMG, id, 0, s); }
void propMove(const char* id, float x, float y, uint32_t ms, int ease, float arc) { post(C_PROP_MOVE, id, ms, nullptr, x, y, (float)ease, arc); }
void propBob(const char* id, float amp, float ms) { post(C_PROP_BOB, id, 0, nullptr, amp, ms); }
void propHide(const char* id, int mode) { post(C_PROP_HIDE, id, 0, nullptr, (float)mode); }
void propTrack(const char* id) { post(C_PROP_TRACK, id); }

// ---- the server's emotion names (Haiku picks them) -> a studio mood + a little animation for big feelings ----
struct Feel { const char *name, *mood, *anim; };
const Feel FEELS[] = {
  {"neutral", "neutral", nullptr}, {"happy", "happy", nullptr}, {"sad", "sad", nullptr}, {"sleepy", "sleepy", nullptr},
  {"surprised", "surprised", "Surprise jump"}, {"curious", "curious", "Curious tilt"}, {"thinking", "thinking", nullptr},
  {"listening", "listening", nullptr}, {"joy", "joy", "Happy hop"}, {"angry", "angry", "Angry steam"},
  {"love", "love", "Love struck"}, {"excited", "excited", "Happy hop"}, {"confused", "confused", nullptr},
  {"skeptical", "suspicious", nullptr}, {"scared", "scared", nullptr}, {"annoyed", "angry", nullptr},
  {"shy", "shy", "Shy blush"}, {"proud", "smug", nullptr}, {"laughing", "joy", "Happy hop"},
  {"focused", "squint", nullptr}, {"tired", "sleepy", nullptr}, {"smug", "smug", nullptr},
};

// mood for `ms` (0 = until the next one), then back to the base mood (neutral, or listening while it listens)
void mood(const char* name, uint32_t ms = 0) { post(C_MOOD, name, ms); }
void anim(const char* name) { post(C_ANIM, name); }
void fx(const char* name) { post(C_FX, name); }
void boop() { post(C_BOOP); }
void poke() { post(C_TOUCH); }          // something happened: stay awake / wake up
void sleep() { post(C_SLEEP); }
void endThinking() { post(C_END_THINK); }   // leave the "thinking" face, if it's still showing (keeps any newer mood)
void base(const char* name) { post(C_BASE, name); }
// "Hey Notch": the listening face this instant (over any passing mood or antic), ears up, colour there at once
void wakeFace() { post(C_WAKE, "listening"); }
// the wake word half-heard ("did someone say my name?"): a small perk, no colour change
void perkUp() { post(C_PERK); }
void brightness(int v) { char b[8]; snprintf(b, sizeof(b), "%d", v); post(C_BRIGHT, b); }
bool setupOnly = false;      // beginSetup(): display on, plain text only (no face, no tasks, almost no memory)
void drawText();
void text(const char* top, const char* big, const char* bottom) {
  strlcpy(textLines[0], top ? top : "", 48); strlcpy(textLines[1], big ? big : "", 48); strlcpy(textLines[2], bottom ? bottom : "", 48);
  if (setupOnly) { drawText(); return; }
  post(C_TEXT);
}
void textOff() { if (!setupOnly) post(C_TEXT_OFF); }

// ======================================================================= display internals (from notch_face.ino)
const int BAND_ROWS = 12;   // 2 strips of 12 rows in fast internal RAM (~22 KB): leaves room for Bluetooth set-up
uint16_t* bands[2] = {nullptr, nullptr};
enum { SEND_SLOW, SEND_FAST, SEND_DMA };
int sendMode = SEND_DMA;
struct Job { int buf, x0, y0, w, h; bool first, last; int fx0, fy0, fx1, fy1; };
QueueHandle_t jobQ;
SemaphoreHandle_t freeBand[2], frameDone;
volatile uint32_t sendUsSum = 0;
bool syncOn = true;
volatile uint32_t teLast = 0, tePeriod = 0, teCount = 0;
float usPerPx = 0.10f;
uint32_t syncWaitSum = 0, tornRisk = 0;
void IRAM_ATTR onTE() {
  uint32_t now = micros(), p = now - teLast;
  if (teLast && p > 8000 && p < 40000) tePeriod = tePeriod ? (tePeriod * 7 + p) / 8 : p;
  teLast = now; teCount++;
}
bool teAlive() { return tePeriod && micros() - teLast < 100000; }
void waitForSweep(int y0, int y1, int px) {
  if (!syncOn || !teAlive()) return;
  uint32_t T = tePeriod, t0 = micros();
  int h = max(1, y1 - y0);
  float sendUs = px * usPerPx;
  float sweep = (float)face::SW / T, ours = h / fmaxf(sendUs, 1.0f);
  float gap = T * (1 - (float)h / face::SW);
  float allowed = ours >= sweep ? 1e9f : gap * sweep / (sweep - ours);
  float startAt = (float)y1 / face::SW * T;
  if (sendUs > allowed * 0.85f) { startAt = 0; tornRisk++; }
  for (;;) {
    uint32_t phase = (micros() - teLast) % T;
    float wait = startAt - phase; if (wait < 0) wait += T;
    if (wait < 150 || wait > T - 150) break;
    if (wait > 2500) vTaskDelay(1); else delayMicroseconds((uint32_t)wait);
  }
  syncWaitSum += micros() - t0;
}

spi_device_handle_t lcd = nullptr;
spi_transaction_ext_t trs[8]; int trNext = 0, inFlight = 0; bool firstChunk = true;
const int COL_OFFSET = 6, MAX_CHUNK = 16384, QDEPTH = 4;
bool dmaBegin() {
  spi_device_interface_config_t dc; memset(&dc, 0, sizeof(dc));
  dc.command_bits = 8; dc.address_bits = 24; dc.mode = 0; dc.clock_speed_hz = QSPI_HZ;
  dc.spics_io_num = -1; dc.flags = SPI_DEVICE_HALFDUPLEX; dc.queue_size = QDEPTH;
  if (spi_bus_add_device(SPI2_HOST, &dc, &lcd) != ESP_OK) { lcd = nullptr; return false; }
  return true;
}
void lcdReg4(uint8_t reg, uint16_t a, uint16_t b) {
  spi_transaction_t t; memset(&t, 0, sizeof(t));
  t.flags = SPI_TRANS_USE_TXDATA; t.cmd = 0x02; t.addr = (uint32_t)reg << 8; t.length = 32;
  t.tx_data[0] = a >> 8; t.tx_data[1] = a & 255; t.tx_data[2] = b >> 8; t.tx_data[3] = b & 255;
  digitalWrite(PIN_LCD_CS, LOW); spi_device_polling_transmit(lcd, &t); digitalWrite(PIN_LCD_CS, HIGH);
}
void dmaWaitOne() { spi_transaction_t* r; spi_device_get_trans_result(lcd, &r, portMAX_DELAY); inFlight--; }
void dmaWaitAll() { while (inFlight) dmaWaitOne(); }
void dmaPixels(const uint16_t* p, int npx) {
  const uint8_t* b = (const uint8_t*)p; int bytes = npx * 2;
  while (bytes > 0) {
    int n = min(bytes, MAX_CHUNK);
    if (inFlight >= QDEPTH) dmaWaitOne();
    spi_transaction_ext_t& t = trs[trNext]; trNext = (trNext + 1) & 7; memset(&t, 0, sizeof(t));
    if (firstChunk) { t.base.flags = SPI_TRANS_MODE_QIO; t.base.cmd = 0x32; t.base.addr = 0x002C00; firstChunk = false; }
    else { t.base.flags = SPI_TRANS_MODE_QIO | SPI_TRANS_VARIABLE_CMD | SPI_TRANS_VARIABLE_ADDR | SPI_TRANS_VARIABLE_DUMMY;
           t.command_bits = 0; t.address_bits = 0; t.dummy_bits = 0; }
    t.base.tx_buffer = b; t.base.length = n * 8;
    spi_device_queue_trans(lcd, (spi_transaction_t*)&t, portMAX_DELAY); inFlight++;
    b += n; bytes -= n;
  }
}
void sendTask(void*) {
  Job j;
  for (;;) {
    if (xQueueReceive(jobQ, &j, portMAX_DELAY) != pdTRUE) continue;
    uint32_t t = micros();
    uint16_t* b = bands[j.buf];
    if (sendMode != SEND_SLOW) {
      uint32_t* d = (uint32_t*)b; int n = j.w * j.h / 2;
      for (int i = 0; i < n; i++) { uint32_t v = d[i]; d[i] = ((v & 0x00FF00FFu) << 8) | ((v >> 8) & 0x00FF00FFu); }
    }
    if (sendMode == SEND_DMA && lcd) {
      if (j.first) {
        spi_device_acquire_bus(lcd, portMAX_DELAY);
        lcdReg4(0x2A, j.fx0 + COL_OFFSET, j.fx1 - 1 + COL_OFFSET);
        lcdReg4(0x2B, j.fy0, j.fy1 - 1);
        digitalWrite(PIN_LCD_CS, LOW); firstChunk = true;
      }
      dmaPixels(b, j.w * j.h);
      dmaWaitAll();
      if (j.last) { digitalWrite(PIN_LCD_CS, HIGH); spi_device_release_bus(lcd); }
    } else if (sendMode != SEND_SLOW) {
      gfx->draw16bitBeRGBBitmap(j.x0, j.y0, b, j.w, j.h);
    } else {
      gfx->draw16bitRGBBitmap(j.x0, j.y0, b, j.w, j.h);
    }
    sendUsSum += micros() - t;
    xSemaphoreGive(freeBand[j.buf]);
    if (j.last) xSemaphoreGive(frameDone);
  }
}

// ======================================================================= faces from the studio
const char* SAVE_PATH = "/notch_face.json";
bool ffatOk = false;
bool loadText(const char* src, size_t n, const char* from) {
  std::string err;
  if (!face::loadFaceJson(eng, src, n, err)) { Serial.printf("[face] couldn't use %s: %s\n", from, err.c_str()); return false; }
  Serial.printf("[face] %u moods, %u animations from %s\n", (unsigned)eng.moods.size(), (unsigned)eng.anims.size(), from);
  eng.begin(millis());
  return true;
}
bool loadFile(fs::FS& fs, const char* path, const char* from) {
  File f = fs.open(path, "r");
  if (!f) return false;
  size_t n = f.size();
  char* buf = (char*)ps_malloc(n + 1);
  if (!buf) { f.close(); return false; }
  f.read((uint8_t*)buf, n); buf[n] = 0; f.close();
  bool ok = loadText(buf, n, from);
  free(buf);
  return ok;
}
void saveFace(const String& t) {
  if (!ffatOk) { Serial.println("[face] not saved (pick the partition scheme with FATFS to keep it)"); return; }
  File f = FFat.open(SAVE_PATH, "w");
  if (!f) return;
  f.print(t); f.close();
  Serial.println("[face] saved, used after a reboot too");
}
void loadFace() {
  ffatOk = FFat.begin(true);
  SD_MMC.setPins(PIN_SD_CLK, PIN_SD_CMD, PIN_SD_D0);
  if (SD_MMC.begin("/sdcard", true) && SD_MMC.exists(SAVE_PATH)) {
    if (loadFile(SD_MMC, SAVE_PATH, "the microSD card")) {
      if (ffatOk) { File s = SD_MMC.open(SAVE_PATH); File d = FFat.open(SAVE_PATH, "w");
        if (s && d) { uint8_t b[512]; size_t k; while ((k = s.read(b, sizeof(b))) > 0) d.write(b, k); } if (s) s.close(); if (d) d.close(); }
      return;
    }
  }
  if (ffatOk && FFat.exists(SAVE_PATH) && loadFile(FFat, SAVE_PATH, "the saved face")) return;
  loadText(DEFAULT_FACE_JSON, strlen(DEFAULT_FACE_JSON), "the built-in face");
}
// a face file from the Serial Monitor or the server: loaded by the drawing task
void loadJson(const String& j) { if (pendingJson) return; pendingJson = new String(j); post(C_JSON); }

// ======================================================================= drawing task
bool textOn = false;
std::string baseMood = "neutral";
uint32_t moodUntil = 0;

void drawText() {
  gfx->fillScreen(0x0000);
  const int maxW = 340;
  int y[3] = {150, 205, 300};
  for (int i = 0; i < 3; i++) {
    const char* s = textLines[i];
    int len = strlen(s); if (!len) continue;
    int size = i == 1 ? 5 : 3;
    while (size > 1 && len * 6 * size > maxW) size--;
    gfx->setTextSize(size);
    gfx->setTextColor(i == 1 ? 0xFFFF : 0xB5B6);
    gfx->setCursor(face::SC - len * 6 * size / 2, y[i] + (i == 1 ? 0 : 0));
    gfx->print(s);
  }
}
void printList();
void applyFeel(const char* name, uint32_t ms) {
  uint32_t now = millis();
  for (auto& f : FEELS) if (!strcmp(f.name, name)) {
    eng.touched(now);
    eng.setMoodByName(f.mood);
    if (f.anim) eng.playByName(f.anim, now);
    moodUntil = ms ? now + ms : 0;
    return;
  }
  eng.touched(now);
  if (eng.setMoodByName(name)) { moodUntil = ms ? now + ms : 0; return; }   // any mood from the studio file
  eng.playByName(name, now);                                                  // or an animation's name
}
void handle(const Cmd& c) {
  uint32_t now = millis();
  switch (c.k) {
    case C_MOOD: applyFeel(c.a, c.ms); break;
    case C_ANIM: eng.touched(now); eng.playByName(c.a, now); break;
    case C_FX: eng.touched(now); eng.burstByName(c.a); break;
    case C_BOOP: eng.boop(now); break;
    case C_TOUCH: eng.touched(now); break;
    case C_SLEEP: eng.sleepNow(now); break;
    case C_BASE: baseMood = c.a; if (!moodUntil) eng.setMoodByName(baseMood); break;
    case C_WAKE: baseMood = c.a; moodUntil = 0; eng.touched(now); eng.setMoodByName(baseMood); eng.colorKick(.6f); eng.perk(1); break;
    case C_PERK: if (!eng.isAsleep()) eng.perk(.45f); break;
    case C_TEXT: textOn = true; drawText(); break;
    case C_TEXT_OFF: if (textOn) { textOn = false; gfx->fillScreen(0x0000); eng.begin(now); eng.setMoodByName(baseMood); } break;
    case C_BRIGHT: gfx->setBrightness(constrain(atoi(c.a), 0, 255)); break;
    case C_IDLE: eng.idleLife = c.a[0] == '1'; break;
    case C_ANTICS: eng.antics = c.a[0] == '1'; break;
    case C_SLEEP_AFTER: eng.sleepAfterMs = c.ms; break;
    case C_LIST: printList(); break;            // the engine's lists belong to this task
    case C_PROP_SHOW: eng.propShow(c.a, (const face::Engine::Sprite*)c.p, c.f[0], c.f[1], c.f[2], (int)c.f[3]); break;
    case C_PROP_IMG: eng.propImg(c.a, (const face::Engine::Sprite*)c.p); break;
    case C_PROP_MOVE: eng.propMove(c.a, c.f[0], c.f[1], c.ms, (int)c.f[2], c.f[3]); break;
    case C_PROP_BOB: eng.propBob(c.a, c.f[0], c.f[1]); break;
    case C_PROP_HIDE: eng.propHide(c.a, (int)c.f[0]); break;
    case C_PROP_TRACK: eng.propTrack(c.a); break;
    case C_MARKS: eng.fxBlock = c.ms ? 0 : (1u << face::FX_SHOCK) | (1u << face::FX_EXCLAIM) | (1u << face::FX_QUESTION); break;
    case C_END_THINK: if (!strcmp(eng.moodName(), "thinking")) { moodUntil = 0; eng.setMoodByName(baseMood); } break;
    case C_JSON: if (pendingJson) { if (loadText(pendingJson->c_str(), pendingJson->length(), "a pasted face")) saveFace(*pendingJson); delete pendingJson; pendingJson = nullptr; } break;
  }
}

void drawTask(void*) {
  srand(esp_random());                     // rand() is per task: the face's glances and antics differ every start
  uint32_t last = millis(), fpsT = millis(), dotT = 0; int frames = 0;
  uint32_t lastDot = 1;
  for (;;) {
    Cmd c;
    while (xQueueReceive(cmdQ, &c, 0) == pdTRUE) handle(c);
    uint32_t now = millis();
    float dt = min(50.0f, (float)(now - last)); last = now;
    if (textOn) { vTaskDelay(pdMS_TO_TICKS(30)); continue; }
    if (moodUntil && (int32_t)(now - moodUntil) >= 0) { moodUntil = 0; eng.setMoodByName(baseMood); }

    eng.lookX = lookX; eng.lookY = lookY; eng.lookOn = lookOn;
    eng.talk = talk; eng.listen = listen;
    eng.mouthOn = mouthOn; eng.mouthOpen = mouthOpen; eng.mouthWide = mouthWide; eng.mouthRound = mouthRound;
    eng.mouthMode = mouthMode; eng.overlay = overlayTest ? overlayTest : overlay;
    imu::update(eng, now, dt);
    eng.update(now, dt);
    eng.prepare();
    int x0 = eng.dx0, y0 = eng.dy0, x1 = eng.dx1, y1 = eng.dy1, w = x1 - x0, area = w * (y1 - y0);
    waitForSweep(y0, y1, area);
    uint32_t t3 = micros();
    int k = 0;
    for (int y = y0; y < y1; y += BAND_ROWS) {
      int r = min(BAND_ROWS, y1 - y);
      xSemaphoreTake(freeBand[k], portMAX_DELAY);
      eng.renderBand(bands[k], w, x0, y, x1, y + r);
      Job j{k, x0, y, w, r, y == y0, y + r >= y1, x0, y0, x1, y1};
      xQueueSend(jobQ, &j, portMAX_DELAY);
      k ^= 1;
    }
    xSemaphoreTake(frameDone, portMAX_DELAY);
    uint32_t t4 = micros();
    if (area > 4000) usPerPx = usPerPx * .9f + .1f * (float)(t4 - t3) / area;
    // status dot (offline / muted ...), refreshed once a second (the face may have painted over it)
    uint32_t col = statusColor;
    if (now - dotT > 1000 || col != lastDot) {
      dotT = now; lastDot = col;
      uint16_t c565 = ((col >> 8) & 0xF800) | ((col >> 5) & 0x07E0) | ((col >> 3) & 0x001F);
      gfx->fillCircle(face::SC, face::SW - 26, 7, col ? c565 : 0x0000);
    }
    frames++;
    if (now - fpsT > 5000) {
      fps = frames * 1000.0f / (now - fpsT);
      if (showStats) Serial.printf("[face] %.1f fps, %s, send %.1f ms/frame\n", fps, eng.nowName().c_str(), sendUsSum / 1000.0f / frames);
      frames = 0; fpsT = now; sendUsSum = 0; syncWaitSum = 0; tornRisk = 0;
    }
    if (!syncOn || !teAlive()) { uint32_t spent = millis() - now; if (spent < 16) vTaskDelay(pdMS_TO_TICKS(16 - spent)); }
    else vTaskDelay(1);                     // let the sketch's loop (same core, same priority) have a turn
  }
}

// set-up mode: just the display, for a few lines of text. Leaves the fast memory for Bluetooth.
void beginSetup() {
  if (!gfx->begin(QSPI_HZ)) Serial.println("[screen] display begin() failed");
  gfx->fillScreen(0x0000);
  gfx->setBrightness(220);
  setupOnly = true;
}

void begin() {
  if (!gfx->begin(QSPI_HZ)) Serial.println("[screen] display begin() failed");
  gfx->fillScreen(0x0000);
  gfx->setBrightness(220);
  bus->beginWrite(); bus->writeC8D8(0x35, 0x00); bus->endWrite();   // refresh pulse (TE) on
  pinMode(PIN_LCD_TE, INPUT);
  attachInterrupt(digitalPinToInterrupt(PIN_LCD_TE), onTE, RISING);
  for (int i = 0; i < 2; i++) bands[i] = (uint16_t*)heap_caps_malloc(face::SW * BAND_ROWS * 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
  if (!bands[0] || !bands[1]) { Serial.println("[screen] not enough internal memory for the face strips"); return; }
  jobQ = xQueueCreate(2, sizeof(Job));
  cmdQ = xQueueCreate(32, sizeof(Cmd));
  for (int i = 0; i < 2; i++) { freeBand[i] = xSemaphoreCreateBinary(); xSemaphoreGive(freeBand[i]); }
  frameDone = xSemaphoreCreateBinary();
  bool marks = false;
  { Preferences pr; pr.begin("notchface", true); sendMode = pr.getInt("send", SEND_DMA); mouthMode = pr.getInt("mouth", 2); marks = pr.getBool("marks", false); pr.end(); }
  if (marks) eng.fxBlock = 0;
  if (!dmaBegin() && sendMode == SEND_DMA) sendMode = SEND_FAST;
  xTaskCreatePinnedToCore(sendTask, "send", 4096, nullptr, 7, nullptr, 0);   // mostly waits for the DMA: high priority keeps frames on time
  loadFace();
  eng.sleepAfterMs = 120000;              // the robot dozes off after 2 quiet minutes with nobody around
  imu::begin();
  xTaskCreatePinnedToCore(drawTask, "face", 8192, nullptr, 2, nullptr, 1);   // core 1, above the main loop
}

void printList() {
  Serial.print("moods: "); for (auto& m : eng.moods) Serial.printf("%s, ", m.name.c_str());
  Serial.print("\nanimations: "); for (auto& a : eng.anims) Serial.printf("%s, ", a.name.c_str());
  Serial.print("\neffects: "); for (int i = 0; i < face::NFX; i++) Serial.printf("%s, ", face::FXNAME[i]);
  Serial.print("\nserver emotions: "); for (auto& f : FEELS) Serial.printf("%s, ", f.name);
  Serial.println();
}

// Serial Monitor words for the face. True = handled.
bool command(const String& c) {
  String arg = c.indexOf(' ') > 0 ? c.substring(c.indexOf(' ') + 1) : "";
  arg.trim();
  if (imu::command(c)) return true;
  if (c == "list") { post(C_LIST); return true; }
  if (c.startsWith("mood ")) { mood(arg.c_str(), 6000); return true; }
  if (c.startsWith("anim ")) { anim(arg.c_str()); return true; }
  if (c.startsWith("fx ")) { fx(arg.c_str()); return true; }
  if (c == "boop") { boop(); return true; }
  if (c == "sleep") { sleep(); return true; }
  if (c.startsWith("idle ")) { post(C_IDLE, arg == "on" ? "1" : "0"); return true; }
  if (c.startsWith("antics ")) { post(C_ANTICS, arg == "on" ? "1" : "0"); return true; }
  if (c.startsWith("brightness ")) { brightness(arg.toInt()); return true; }
  if (c.startsWith("doze ")) { post(C_SLEEP_AFTER, "", (uint32_t)(arg.toFloat() * 1000)); Serial.printf("dozes off after %.0f s alone\n", arg.toFloat()); return true; }
  if (c == "face stats") { showStats = !showStats; return true; }
  if (c == "mouth off" || c == "mouth talking" || c == "mouth always") {
    mouthMode = c == "mouth off" ? 0 : c == "mouth always" ? 2 : 1;
    Preferences pr; pr.begin("notchface", false); pr.putInt("mouth", mouthMode); pr.end();
    Serial.printf("mouth: %s (saved)\n", mouthMode == 0 ? "off" : mouthMode == 2 ? "always" : "while talking");
    return true;
  }
  if (c == "marks on" || c == "marks off") {   // the studio's shock ring, "!" and "?" on moods and animations
    bool on = c == "marks on"; post(C_MARKS, "", on ? 1 : 0);
    Preferences pr; pr.begin("notchface", false); pr.putBool("marks", on); pr.end();
    Serial.printf("ring / ! / ? from moods and animations: %s (saved)\n", on ? "on" : "off");
    return true;
  }
  if (c == "test wifi" || c == "test think" || c == "test off") {   // see the overlays without waiting for them
    overlayTest = c == "test wifi" ? 1 : c == "test think" ? 2 : 0; return true;
  }
  if (c == "sync on" || c == "sync off") { syncOn = c == "sync on"; return true; }
  if (c == "send dma" || c == "send fast" || c == "send slow") {
    int m = c == "send dma" ? SEND_DMA : c == "send fast" ? SEND_FAST : SEND_SLOW;
    if (m == SEND_DMA && !lcd) { Serial.println("send: dma isn't available"); return true; }
    sendMode = m; Preferences pr; pr.begin("notchface", false); pr.putInt("send", sendMode); pr.end();
    Serial.println("send mode saved");
    return true;
  }
  if (c == "face reset") { if (ffatOk) FFat.remove(SAVE_PATH); loadJson(String(DEFAULT_FACE_JSON)); return true; }
  return false;
}

}  // namespace screen

// used by wifi_setup.h and the sign-in messages
void eyesText(const char* top, const char* big, const char* bottom) { screen::text(top, big, bottom); }
void eyesTextOff() { screen::textOff(); }
