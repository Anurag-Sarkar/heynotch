/*
  Notch audio test for the Waveshare ESP32-S3-Touch-AMOLED-1.75

  What it checks:
    1. Both audio chips answer (ES8311 = speaker side, ES7210 = 4-channel mic side).
    2. Which of the ES7210's 4 channels are the two mics: clap or talk and watch which ones jump.
    3. Whether a channel carries a copy of the speaker signal ("loopback"), which echo cancellation needs.
       It sends a 1 kHz tone to the speaker chip for 4 s, then silence for 4 s, and compares.

  The speaker amplifier (GPIO46) stays OFF the whole time, so nothing reaches the damaged speaker pins.
  If the copy is taken before the amplifier (common), it still shows up.

  Arduino IDE: same board settings as the face sketch (ESP32S3 Dev Module, USB CDC On Boot: Enabled).
  Open the Serial Monitor at 115200.
*/
#include <Arduino.h>
#include <Wire.h>
#include <ESP_I2S.h>
#include <math.h>

#define I2C_SDA   15
#define I2C_SCL   14
#define I2S_MCLK  42
#define I2S_BCLK   9
#define I2S_WS    45
#define I2S_DOUT   8
#define I2S_DIN   10
#define PA_EN     46        // speaker amplifier enable
const bool AMP_ON = false;  // keep false until the new board arrives

const int RATE = 16000, CH = 4;
I2SClass i2s;
uint8_t es8311 = 0, es7210 = 0;
volatile bool toneOn = false;

// ---------- I2C helpers ----------
bool wr(uint8_t a, uint8_t r, uint8_t v) { Wire.beginTransmission(a); Wire.write(r); Wire.write(v); return Wire.endTransmission() == 0; }
int rd(uint8_t a, uint8_t r) {
  Wire.beginTransmission(a); Wire.write(r);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)a, 1) != 1) return -1;
  return Wire.read();
}
void upd(uint8_t a, uint8_t r, uint8_t mask, uint8_t val) { int v = rd(a, r); if (v >= 0) wr(a, r, (v & ~mask) | (val & mask)); }

void scanI2C() {
  Serial.print("I2C devices:");
  for (uint8_t a = 1; a < 127; a++) { Wire.beginTransmission(a); if (Wire.endTransmission() == 0) Serial.printf(" 0x%02X", a); }
  Serial.println();
  for (uint8_t a : {0x18, 0x19}) { Wire.beginTransmission(a); if (Wire.endTransmission() == 0) { es8311 = a; break; } }
  for (uint8_t a : {0x40, 0x41, 0x42, 0x43}) { Wire.beginTransmission(a); if (Wire.endTransmission() == 0) { es7210 = a; break; } }
  if (es8311) Serial.printf("ES8311 (speaker chip) at 0x%02X, chip id %02X %02X\n", es8311, rd(es8311, 0xFD), rd(es8311, 0xFE));
  else Serial.println("ES8311 (speaker chip) NOT found");
  if (es7210) Serial.printf("ES7210 (mic chip) at 0x%02X\n", es7210);
  else Serial.println("ES7210 (mic chip) NOT found");
}

// ---------- ES8311: slave, 16 kHz, MCLK = 256 x 16 kHz = 4.096 MHz, 16-bit I2S ----------
void initES8311() {
  uint8_t a = es8311;
  wr(a, 0x45, 0x00);
  wr(a, 0x01, 0x30); wr(a, 0x02, 0x00); wr(a, 0x03, 0x10); wr(a, 0x16, 0x24);
  wr(a, 0x04, 0x10); wr(a, 0x05, 0x00); wr(a, 0x0B, 0x00); wr(a, 0x0C, 0x00);
  wr(a, 0x10, 0x1F); wr(a, 0x11, 0x7F);
  wr(a, 0x00, 0x80);                       // slave mode, power on
  wr(a, 0x01, 0x3F);                       // clocks from the MCLK pin, all on
  // clock dividers for 4.096 MHz / 16 kHz
  wr(a, 0x02, 0x00); wr(a, 0x05, 0x00); wr(a, 0x03, 0x10); wr(a, 0x04, 0x10);
  wr(a, 0x07, 0x00); wr(a, 0x08, 0xFF); wr(a, 0x06, 0x03);
  wr(a, 0x13, 0x10); wr(a, 0x1B, 0x0A); wr(a, 0x1C, 0x6A);
  wr(a, 0x09, 0x0C); wr(a, 0x0A, 0x0C);    // 16-bit standard I2S in and out
  // start the DAC path
  wr(a, 0x17, 0xBF); wr(a, 0x0E, 0x02); wr(a, 0x12, 0x00); wr(a, 0x14, 0x1A);
  wr(a, 0x0D, 0x01); wr(a, 0x15, 0x40); wr(a, 0x37, 0x08); wr(a, 0x45, 0x00);
  wr(a, 0x32, 0xBF);                       // DAC volume 0 dB
}

// ---------- ES7210: slave, 16 kHz, all 4 channels in TDM on one data line ----------
void initES7210() {
  uint8_t a = es7210;
  wr(a, 0x00, 0xFF); delay(5); wr(a, 0x00, 0x41);          // reset
  wr(a, 0x01, 0x3F);                                        // clocks off while setting up
  wr(a, 0x09, 0x30); wr(a, 0x0A, 0x30);
  wr(a, 0x23, 0x2A); wr(a, 0x22, 0x0A); wr(a, 0x20, 0x0A); wr(a, 0x21, 0x2A);   // high-pass filters
  upd(a, 0x08, 0x01, 0x00);                                 // slave
  wr(a, 0x40, 0x43);                                        // analog power
  wr(a, 0x41, 0x70); wr(a, 0x42, 0x70);                     // mic bias
  wr(a, 0x07, 0x20);                                        // oversampling
  wr(a, 0x02, 0xC1);                                        // main clock for 4.096 MHz / 16 kHz
  wr(a, 0x04, 0x01); wr(a, 0x05, 0x00);                     // LRCK divider 256
  wr(a, 0x11, 0x60);                                        // 16-bit, I2S
  wr(a, 0x12, 0x02);                                        // TDM: all 4 channels on SDOUT1
  for (int i = 0; i < 4; i++) wr(a, 0x43 + i, 0x10 | 0x08); // each channel on, 24 dB gain
  wr(a, 0x4B, 0x00); wr(a, 0x4C, 0x00);                     // power mic 1-2 and 3-4
  for (int i = 0; i < 4; i++) wr(a, 0x47 + i, 0x08);
  wr(a, 0x06, 0x00);                                        // power up
  wr(a, 0x01, 0x00);                                        // clocks on
}

// ---------- tone / silence out, on core 0 ----------
void txTask(void *) {
  static int16_t buf[256 * CH];
  float ph = 0, step = 2 * 3.14159265f * 1000.0f / RATE;
  for (;;) {
    for (int i = 0; i < 256; i++) {
      int16_t v = toneOn ? (int16_t)(sinf(ph) * 8000) : 0;
      ph += step; if (ph > 6.2831853f) ph -= 6.2831853f;
      for (int c = 0; c < CH; c++) buf[i * CH + c] = v;
    }
    i2s.write((uint8_t *)buf, sizeof(buf));
  }
}

// ---------- analysis ----------
// per channel: overall level, and how much of it is the 1 kHz tone (Goertzel)
struct Acc { double sq = 0, gs1 = 0, gs2 = 0; double gpow = 0; long n = 0; };
float db(double p) { return 10 * log10f((float)p + 1e-12f); }

void setup() {
  Serial.begin(115200);
  delay(1500);
  Serial.println("\n=== Notch audio test ===");
  pinMode(PA_EN, OUTPUT); digitalWrite(PA_EN, AMP_ON ? HIGH : LOW);
  Serial.printf("speaker amplifier: %s\n", AMP_ON ? "ON" : "OFF (safe for the damaged speaker pins)");
  Wire.begin(I2C_SDA, I2C_SCL, 100000);
  i2s.setPins(I2S_BCLK, I2S_WS, I2S_DOUT, I2S_DIN, I2S_MCLK);
  if (!i2s.begin(I2S_MODE_TDM, RATE, I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO, 0x0F)) { Serial.println("I2S start failed"); while (true) delay(1000); }
  delay(50);
  scanI2C();
  if (es8311) initES8311();
  if (es7210) initES7210();
  if (!es7210) { Serial.println("no mic chip, stopping"); while (true) delay(1000); }
  xTaskCreatePinnedToCore(txTask, "tx", 4096, nullptr, 2, nullptr, 0);
  Serial.println("Every 4 s it switches between SILENCE and a 1 kHz TONE sent to the speaker chip.");
  Serial.println("Clap or talk near the board to see which channels are the mics.\n");
}

void loop() {
  static uint32_t phaseStart = millis();
  static Acc acc[CH], phaseAcc[2][CH];
  static uint32_t lastPrint = millis();
  static int16_t buf[256 * CH];
  const float k = 2 * cosf(2 * 3.14159265f * 1000.0f / RATE);

  size_t got = i2s.readBytes((char *)buf, sizeof(buf));
  int frames = got / (2 * CH);
  for (int c = 0; c < CH; c++) {
    double s1 = 0, s2 = 0, sq = 0;
    for (int i = 0; i < frames; i++) {
      float x = buf[i * CH + c] / 32768.0f;
      sq += x * x;
      float s0 = x + k * s1 - s2; s2 = s1; s1 = s0;
    }
    double pw = s1 * s1 + s2 * s2 - k * s1 * s2;            // tone power in this block
    acc[c].sq += sq; acc[c].gpow += pw * 2 / frames; acc[c].n += frames;
    int ph = toneOn ? 1 : 0;
    phaseAcc[ph][c].sq += sq; phaseAcc[ph][c].gpow += pw * 2 / frames; phaseAcc[ph][c].n += frames;
  }

  if (millis() - lastPrint >= 500) {
    lastPrint = millis();
    Serial.printf("%s ", toneOn ? "[TONE   ]" : "[silence]");
    for (int c = 0; c < CH; c++) {
      float lvl = db(acc[c].sq / max(1L, acc[c].n));
      int bars = constrain((int)((lvl + 80) / 4), 0, 15);
      char b[17]; for (int i = 0; i < 15; i++) b[i] = i < bars ? '#' : '.'; b[15] = 0;
      Serial.printf("ch%d %5.0f dB %s   ", c + 1, lvl, b);
      acc[c] = Acc();
    }
    Serial.println();
  }

  if (millis() - phaseStart >= 4000) {
    phaseStart = millis();
    if (toneOn) {
      // a full silence + tone cycle is done: verdict
      Serial.println("---- result (1 kHz tone level: silence -> tone) ----");
      for (int c = 0; c < CH; c++) {
        float q = db(phaseAcc[0][c].gpow / max(1L, phaseAcc[0][c].n / 256));
        float t = db(phaseAcc[1][c].gpow / max(1L, phaseAcc[1][c].n / 256));
        Serial.printf("ch%d: %6.1f -> %6.1f dB  %s\n", c + 1, q, t,
                      t - q > 15 ? "<- CARRIES THE SPEAKER SIGNAL (loopback for echo cancellation)" : "");
      }
      Serial.println("---------------------------------------------------");
      for (int p = 0; p < 2; p++) for (int c = 0; c < CH; c++) phaseAcc[p][c] = Acc();
    }
    toneOn = !toneOn;
  }
}
