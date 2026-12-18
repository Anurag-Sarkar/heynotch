/*
  Notch face for the Waveshare ESP32-S3-Touch-AMOLED-1.75 (466x466 round AMOLED, CO5300).
  Plays the moods and animations you design in the Notch face studio.

  Arduino IDE:
    Board: "ESP32S3 Dev Module"   (esp32 by Espressif, version 3.x)
    USB CDC On Boot: Enabled      Flash Size: 16MB      PSRAM: OPI PSRAM
    Partition Scheme: "16M Flash (3MB APP/9.9MB FATFS)"   (so a face you send can be saved)
    Library: "GFX Library for Arduino" by Moon On Our Nation (1.6.4 or newer)

  Change the face without reflashing (export notch_face.json in the studio), either:
    - copy notch_face.json to a microSD card and reboot, or
    - paste the JSON into the Serial Monitor (115200 baud). It is saved and used from then on.

  Serial Monitor commands: list | mood happy | anim Boop | fx hearts | boop | idle on|off | antics on|off
                           brightness 0-255 | reset (back to the built-in face)
  BOOT button: boop (tap fast 5 times: dizzy). Leave it alone 45 s: it gets sleepy and dozes off.
  Motion: move the screen and the face lags behind, then springs back. Shake it hard: dizzy. Pick it up: it wakes.
    wobble 0..2 (0 = off, 1 = normal)   imu show / imu hide (print readings)
    feel: show the settings   kick: push the face to try them   feel reset: back to defaults
    jelly 0..200  how far it lags when you move it (px per 0.1 g, default 25)
    tilt 0..200   how far it slides downhill at 90 degrees (px, default 70)
    bounce 0..1   0 = no overshoot, 1 = very jelly (default 0.6)
    hz 0.5..6     wobbles per second (default 2.2, lower = heavier)
    reach 10..200 furthest from the centre (px, default 90)
    stretch 0..4  how much the eyes stretch while moving (default 1)
    If the face moves the wrong way: imu flipx | imu flipy | imu swap (saved)
  send dma | send fast | send slow   (dma is fastest; if the picture is garbled type send fast, if colours are wrong send slow)
  sync on | sync off      (sync = no sideways split while the face moves)
*/
#include <Arduino.h>
#include <Arduino_GFX_Library.h>
#include <SD_MMC.h>
#include <driver/spi_master.h>
#include <Preferences.h>
#include <FFat.h>
#include "face_engine.h"
#include "face_json.h"
#include "default_face.h"
#include "imu_wobble.h"

// ---- board pins (Waveshare HARDWARE_REFERENCE for ESP32-S3-Touch-AMOLED-1.75) ----
#define LCD_CS     12
#define LCD_SCLK   38
#define LCD_SDIO0   4
#define LCD_SDIO1   5
#define LCD_SDIO2   6
#define LCD_SDIO3   7
#define LCD_RESET  39
#define SD_CLK      2
#define SD_CMD      1
#define SD_D0       3
#define BOOT_BTN    0
#define LCD_TE     13      // the panel pulses this at the start of every refresh
#define QSPI_HZ  80000000      // if the picture glitches, use 40000000

// shared = true: the library lets go of the bus between its calls, so our own fast sender below can use it too
Arduino_DataBus *bus = new Arduino_ESP32QSPI(LCD_CS, LCD_SCLK, LCD_SDIO0, LCD_SDIO1, LCD_SDIO2, LCD_SDIO3, true);
// the trailing 6 is the panel's column offset (same as Waveshare's own examples)
Arduino_CO5300 *gfx = new Arduino_CO5300(bus, LCD_RESET, 0 /*rotation*/, face::SW, face::SW, 6, 0, 0, 0);

face::Engine eng;
// The face is painted in strips of BAND_ROWS rows in fast internal RAM (no PSRAM at all):
// core 1 paints one strip while core 0 sends the previous one to the screen.
const int BAND_ROWS = 24;
uint16_t *bands[2] = {nullptr, nullptr};
// How strips get to the screen (saved; change with "send dma | send fast | send slow"):
//   dma  = our own sender: big 16 KB transfers queued in the background (fastest)
//   fast = the library, with the bytes pre-swapped
//   slow = the library, plain
enum { SEND_SLOW, SEND_FAST, SEND_DMA };
int sendMode = SEND_DMA;
struct Job { int buf, x0, y0, w, h; bool first, last; int fx0, fy0, fx1, fy1; };
QueueHandle_t jobQ;
SemaphoreHandle_t freeBand[2], frameDone;
volatile uint32_t sendUsSum = 0;

// ---- tear-free sending ----
// The panel redraws itself top to bottom about 60 times a second. If we write an area while that sweep passes
// through it, the top shows the new frame and the bottom the old one (a sideways split). So we start each send
// just after the sweep has passed the area, and finish before it comes round again.
bool syncOn = true;
volatile uint32_t teLast = 0, tePeriod = 0, teCount = 0;
float usPerPx = 0.10f;                 // how long a frame takes per pixel, learned from real frames
uint32_t syncWaitSum = 0, tornRisk = 0;
void IRAM_ATTR onTE() {
  uint32_t now = micros(), p = now - teLast;
  if (teLast && p > 8000 && p < 40000) tePeriod = tePeriod ? (tePeriod * 7 + p) / 8 : p;
  teLast = now; teCount++;
}
bool teAlive() { return tePeriod && micros() - teLast < 100000; }
// waits until the panel's sweep has just passed the bottom of rows y0..y1 (when the frame fits before it comes back)
void waitForSweep(int y0, int y1, int px) {
  if (!syncOn || !teAlive()) return;
  uint32_t T = tePeriod, t0 = micros();
  int h = max(1, y1 - y0);
  float sendUs = px * usPerPx;                                      // whole frame, painting included
  // We start just after the sweep has passed our last row and write top to bottom. When the sweep comes round
  // again it enters our area *behind* the row we are writing, so the picture is still whole as long as the
  // sweep never overtakes that row before we finish.
  float sweep = (float)face::SW / T;                                // rows per microsecond
  float ours = h / fmaxf(sendUs, 1.0f);                             // rows per microsecond we write
  float gap = T * (1 - (float)h / face::SW);                        // time until the sweep is back at our first row
  float allowed = ours >= sweep ? 1e9f : gap * sweep / (sweep - ours);
  float startAt = (float)y1 / face::SW * T;                         // sweep has just passed our last row
  if (sendUs > allowed * 0.85f) { startAt = 0; tornRisk++; }        // really too big: start at the top of a refresh instead
  for (;;) {
    uint32_t phase = (micros() - teLast) % T;
    float wait = startAt - phase; if (wait < 0) wait += T;
    if (wait < 150 || wait > T - 150) break;
    if (wait > 2500) vTaskDelay(1); else delayMicroseconds((uint32_t)wait);
  }
  syncWaitSum += micros() - t0;
}
const char *SAVE_PATH = "/notch_face.json";
bool ffatOk = false;
String line, json; int jsonDepth = 0;

bool loadText(const char *src, size_t n, const char *from) {
  std::string err;
  if (!face::loadFaceJson(eng, src, n, err)) { Serial.printf("face: couldn't use %s: %s\n", from, err.c_str()); return false; }
  Serial.printf("face: %u moods, %u animations from %s\n", (unsigned)eng.moods.size(), (unsigned)eng.anims.size(), from);
  eng.begin(millis());
  return true;
}

bool loadFile(fs::FS &fs, const char *path, const char *from) {
  File f = fs.open(path, "r");
  if (!f) return false;
  size_t n = f.size();
  char *buf = (char *)ps_malloc(n + 1);
  if (!buf) { f.close(); return false; }
  f.read((uint8_t *)buf, n); buf[n] = 0; f.close();
  bool ok = loadText(buf, n, from);
  free(buf);
  return ok;
}

void saveFace(const String &text) {
  if (!ffatOk) { Serial.println("face: not saved (pick the FATFS partition scheme to keep it after a reboot)"); return; }
  File f = FFat.open(SAVE_PATH, "w");
  if (!f) return;
  f.print(text); f.close();
  Serial.println("face: saved, it will be used after a reboot too");
}

void loadFace() {
  ffatOk = FFat.begin(true);
  SD_MMC.setPins(SD_CLK, SD_CMD, SD_D0);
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

// ---- our own QSPI sender for the CO5300 ----
// Same wire format as the library (register writes: cmd 0x02 on one line; pixels: cmd 0x32 then 4-line data),
// but whole 16 KB pieces queued to DMA instead of 2 KB pieces sent one by one.
spi_device_handle_t lcd = nullptr;
spi_transaction_ext_t trs[8]; int trNext = 0, inFlight = 0; bool firstChunk = true;
const int COL_OFFSET = 6, MAX_CHUNK = 16384, QDEPTH = 4;
bool dmaBegin() {
  spi_device_interface_config_t dc; memset(&dc, 0, sizeof(dc));
  dc.command_bits = 8; dc.address_bits = 24; dc.mode = 0; dc.clock_speed_hz = QSPI_HZ;
  dc.spics_io_num = -1; dc.flags = SPI_DEVICE_HALFDUPLEX; dc.queue_size = QDEPTH;
  if (spi_bus_add_device(SPI2_HOST, &dc, &lcd) != ESP_OK) { lcd = nullptr; return false; }
  int khz = 0; spi_device_get_actual_freq(lcd, &khz);
  Serial.printf("screen link: %d MHz\n", khz / 1000);
  return true;
}
void lcdReg4(uint8_t reg, uint16_t a, uint16_t b) {
  spi_transaction_t t; memset(&t, 0, sizeof(t));
  t.flags = SPI_TRANS_USE_TXDATA; t.cmd = 0x02; t.addr = (uint32_t)reg << 8; t.length = 32;
  t.tx_data[0] = a >> 8; t.tx_data[1] = a & 255; t.tx_data[2] = b >> 8; t.tx_data[3] = b & 255;
  digitalWrite(LCD_CS, LOW); spi_device_polling_transmit(lcd, &t); digitalWrite(LCD_CS, HIGH);
}
void dmaWaitOne() { spi_transaction_t *r; spi_device_get_trans_result(lcd, &r, portMAX_DELAY); inFlight--; }
void dmaWaitAll() { while (inFlight) dmaWaitOne(); }
void dmaPixels(const uint16_t *p, int npx) {
  const uint8_t *b = (const uint8_t *)p; int bytes = npx * 2;
  while (bytes > 0) {
    int n = min(bytes, MAX_CHUNK);
    if (inFlight >= QDEPTH) dmaWaitOne();
    spi_transaction_ext_t &t = trs[trNext]; trNext = (trNext + 1) & 7; memset(&t, 0, sizeof(t));
    if (firstChunk) { t.base.flags = SPI_TRANS_MODE_QIO; t.base.cmd = 0x32; t.base.addr = 0x002C00; firstChunk = false; }
    else { t.base.flags = SPI_TRANS_MODE_QIO | SPI_TRANS_VARIABLE_CMD | SPI_TRANS_VARIABLE_ADDR | SPI_TRANS_VARIABLE_DUMMY;
           t.command_bits = 0; t.address_bits = 0; t.dummy_bits = 0; }
    t.base.tx_buffer = b; t.base.length = n * 8;
    spi_device_queue_trans(lcd, (spi_transaction_t *)&t, portMAX_DELAY); inFlight++;
    b += n; bytes -= n;
  }
}

// core 0: sends each painted strip while core 1 paints the next one
void sendTask(void *) {
  Job j;
  for (;;) {
    if (xQueueReceive(jobQ, &j, portMAX_DELAY) != pdTRUE) continue;
    uint32_t t = micros();
    uint16_t *b = bands[j.buf];
    if (sendMode != SEND_SLOW) {
      // w is even, so each row is a whole number of 32-bit words: swap each pixel's two bytes (the screen wants high byte first)
      uint32_t *d = (uint32_t *)b; int n = j.w * j.h / 2;
      for (int i = 0; i < n; i++) { uint32_t v = d[i]; d[i] = ((v & 0x00FF00FFu) << 8) | ((v >> 8) & 0x00FF00FFu); }
    }
    if (sendMode == SEND_DMA && lcd) {
      if (j.first) {   // one window for the whole changed area; the strips then stream into it in order
        spi_device_acquire_bus(lcd, portMAX_DELAY);
        lcdReg4(0x2A, j.fx0 + COL_OFFSET, j.fx1 - 1 + COL_OFFSET);
        lcdReg4(0x2B, j.fy0, j.fy1 - 1);
        digitalWrite(LCD_CS, LOW); firstChunk = true;
      }
      dmaPixels(b, j.w * j.h);
      dmaWaitAll();
      if (j.last) { digitalWrite(LCD_CS, HIGH); spi_device_release_bus(lcd); }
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

void command(String c) {
  c.trim(); if (!c.length()) return;
  String arg = c.indexOf(' ') > 0 ? c.substring(c.indexOf(' ') + 1) : "";
  arg.trim();
  uint32_t now = millis();
  if (imu::command(c)) {}
  else if (c == "sync on") { syncOn = true; Serial.println("sync: on"); }
  else if (c == "sync off") { syncOn = false; Serial.println("sync: off"); }
  else if (c == "send dma" || c == "send fast" || c == "send slow") {
    int m = c == "send dma" ? SEND_DMA : c == "send fast" ? SEND_FAST : SEND_SLOW;
    if (m == SEND_DMA && !lcd) { Serial.println("send: dma isn't available on this board, keeping the current one"); return; }
    sendMode = m; Preferences pr; pr.begin("notchface", false); pr.putInt("send", sendMode); pr.end();
    Serial.printf("send: %s (saved)\n", m == SEND_DMA ? "dma" : m == SEND_FAST ? "fast" : "slow");
  }
  else if (c == "list") {
    Serial.print("moods: "); for (auto &m : eng.moods) Serial.printf("%s, ", m.name.c_str());
    Serial.print("\nanimations: "); for (auto &a : eng.anims) Serial.printf("%s, ", a.name.c_str());
    Serial.print("\neffects: "); for (int i = 0; i < face::NFX; i++) Serial.printf("%s, ", face::FXNAME[i]); Serial.println();
  } else if (c.startsWith("mood ")) { eng.touched(now); Serial.println(eng.setMoodByName(arg.c_str()) ? "ok" : "no such mood (type list)"); }
  else if (c.startsWith("anim ")) { eng.touched(now); Serial.println(eng.playByName(arg.c_str(), now) ? "ok" : "no such animation (type list)"); }
  else if (c.startsWith("fx ")) { eng.touched(now); eng.burstByName(arg.c_str()); }
  else if (c == "boop") eng.boop(now);
  else if (c.startsWith("idle ")) eng.idleLife = arg == "on";
  else if (c.startsWith("antics ")) eng.antics = arg == "on";
  else if (c.startsWith("brightness ")) gfx->setBrightness(constrain(arg.toInt(), 0, 255));
  else if (c == "reset") { if (ffatOk) FFat.remove(SAVE_PATH); loadText(DEFAULT_FACE_JSON, strlen(DEFAULT_FACE_JSON), "the built-in face"); }
  else Serial.println("commands: list | mood <name> | anim <name> | fx <name> | boop | idle on|off | antics on|off | brightness 0-255 | wobble 0-2 | feel | kick | jelly/tilt/bounce/hz/reach/stretch <n> | imu show|hide|flipx|flipy|swap | reset | or paste a notch_face.json");
}

// Reads the Serial Monitor: commands, or a pasted face JSON (collected until its braces close)
void readSerial() {
  while (Serial.available()) {
    char ch = Serial.read();
    if (jsonDepth > 0 || (ch == '{' && json.length() == 0 && line.length() == 0)) {
      json += ch;
      if (ch == '{') jsonDepth++; else if (ch == '}') jsonDepth--;
      if (jsonDepth == 0) {
        Serial.printf("face: got %u bytes of JSON\n", (unsigned)json.length());
        if (loadText(json.c_str(), json.length(), "the Serial Monitor")) saveFace(json);
        json = "";
      }
      continue;
    }
    if (ch == '\n' || ch == '\r') { command(line); line = ""; }
    else line += ch;
  }
}

void setup() {
  Serial.setRxBufferSize(8192);   // room for a pasted face
  Serial.begin(115200);
  pinMode(BOOT_BTN, INPUT_PULLUP);
  if (!gfx->begin(QSPI_HZ)) Serial.println("display: begin() failed");
  gfx->fillScreen(0x0000);
  gfx->setBrightness(220);
  // turn on the panel's refresh pulse (TE) and listen to it
  bus->beginWrite(); bus->writeC8D8(0x35, 0x00); bus->endWrite();
  pinMode(LCD_TE, INPUT);
  attachInterrupt(digitalPinToInterrupt(LCD_TE), onTE, RISING);
  for (int i = 0; i < 2; i++) bands[i] = (uint16_t *)heap_caps_malloc(face::SW * BAND_ROWS * 2, MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA);
  if (!bands[0] || !bands[1]) { Serial.println("not enough internal memory for the face strips"); while (true) delay(1000); }
  jobQ = xQueueCreate(2, sizeof(Job));
  for (int i = 0; i < 2; i++) { freeBand[i] = xSemaphoreCreateBinary(); xSemaphoreGive(freeBand[i]); }
  frameDone = xSemaphoreCreateBinary();
  { Preferences pr; pr.begin("notchface", true); sendMode = pr.getInt("send", SEND_DMA); pr.end(); }
  if (!dmaBegin()) { Serial.println("screen: own sender not available, using the library"); if (sendMode == SEND_DMA) sendMode = SEND_FAST; }
  Serial.printf("screen: sending with %s. If the picture is garbled, type: send fast\n", sendMode == SEND_DMA ? "dma" : sendMode == SEND_FAST ? "fast" : "slow");
  xTaskCreatePinnedToCore(sendTask, "send", 4096, nullptr, 2, nullptr, 0);
  randomSeed(esp_random()); srand(esp_random());
  loadFace();
  imu::begin();
  Serial.println("Notch face ready. Type list to see moods and animations.");
}

void loop() {
  static uint32_t last = millis(), fpsT = millis(); static int frames = 0; static bool btnPrev = true;   // fps counted from the first frame
  uint32_t now = millis();
  float dt = min(50.0f, (float)(now - last)); last = now;

  bool btn = digitalRead(BOOT_BTN);
  if (!btn && btnPrev) eng.boop(now);
  btnPrev = btn;
  readSerial();

  static uint32_t tImu = 0, tPrep = 0, tPaint = 0, tFrame = 0, px = 0;
  uint32_t t0 = micros();
  imu::update(eng, now, dt);
  uint32_t t1 = micros();
  eng.update(now, dt);
  eng.prepare();                                   // move everything on and find the area that changed
  uint32_t t2 = micros();
  int x0 = eng.dx0, y0 = eng.dy0, x1 = eng.dx1, y1 = eng.dy1, w = x1 - x0, area = w * (y1 - y0);
  waitForSweep(y0, y1, area);                      // start just after the screen's sweep has passed this area
  uint32_t t3 = micros(), paint = 0;
  int k = 0;
  for (int y = y0; y < y1; y += BAND_ROWS) {
    int r = min(BAND_ROWS, y1 - y);
    xSemaphoreTake(freeBand[k], portMAX_DELAY);    // wait until core 0 has sent what was in this strip
    uint32_t p0 = micros();
    eng.renderBand(bands[k], w, x0, y, x1, y + r);
    paint += micros() - p0;
    Job j{k, x0, y, w, r, y == y0, y + r >= y1, x0, y0, x1, y1};
    xQueueSend(jobQ, &j, portMAX_DELAY);
    k ^= 1;
  }
  xSemaphoreTake(frameDone, portMAX_DELAY);        // whole frame is on the screen
  uint32_t t4 = micros();
  if (area > 4000) usPerPx = usPerPx * .9f + .1f * (float)(t4 - t3) / area;
  tImu += t1 - t0; tPrep += t2 - t1; tPaint += paint; tFrame += t4 - t3; px += area;

  frames++;
  if (now - fpsT > 5000) {
    Serial.printf("face: %.1f fps  (prepare %.1f ms, paint %.1f ms, send %.1f ms, whole frame %.1f ms, motion %.2f ms, %u px)  %s\n",
                  frames * 1000.0f / (now - fpsT), tPrep / 1000.0f / frames, tPaint / 1000.0f / frames, sendUsSum / 1000.0f / frames,
                  tFrame / 1000.0f / frames, tImu / 1000.0f / frames, (unsigned)(px / frames), eng.nowName().c_str());
    if (syncOn) {
      if (teAlive()) Serial.printf("sync: screen refreshes at %.1f Hz, waited %.1f ms per frame, %u of %d frames too big to fit\n",
                                   1e6f / tePeriod, syncWaitSum / 1000.0f / frames, (unsigned)tornRisk, frames);
      else Serial.println("sync: no refresh pulse from the screen on GPIO13, sending without sync");
    }
    syncWaitSum = 0; tornRisk = 0;
    if (imu::ok) Serial.printf("imu: %u reads, %u failed, slowest read %.1f ms\n", (unsigned)imu::reads, (unsigned)imu::fails, imu::maxReadUs / 1000.0f);
    frames = 0; fpsT = now; tImu = tPrep = tPaint = tFrame = px = 0; sendUsSum = 0; imu::reads = imu::fails = 0; imu::maxReadUs = 0;
  }
  if (!syncOn || !teAlive()) { uint32_t spent = millis() - now; if (spent < 16) delay(16 - spent); }   // at most about 60 fps
}
