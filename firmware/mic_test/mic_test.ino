/*
  INMP441 mic test v2 - reads BOTH channels so we can see where the mic is.
  Open Tools > Serial Monitor (115200), stay quiet, then talk/clap.

  Wiring: SCK->7, WS->9, SD->8, L/R->GND, VDD->3V3, GND->GND
*/
#include <ESP_I2S.h>

#define PIN_I2S_SCK 7
#define PIN_I2S_WS  9
#define PIN_I2S_SD  8

I2SClass i2s;
int32_t raw[512];   // interleaved: L, R, L, R ...

void setup() {
  Serial.begin(115200);
  delay(1500);
  i2s.setPins(PIN_I2S_SCK, PIN_I2S_WS, -1, PIN_I2S_SD);
  if (!i2s.begin(I2S_MODE_STD, 16000, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO)) {
    Serial.println("I2S init failed");
    while (true) delay(1000);
  }
  Serial.println("Reading both channels...");
}

void loop() {
  size_t got = i2s.readBytes((char*)raw, sizeof(raw));
  int n = got / 4;
  int32_t lmin = INT32_MAX, lmax = INT32_MIN, rmin = INT32_MAX, rmax = INT32_MIN;
  int lzero = 0, rzero = 0;
  for (int i = 0; i + 1 < n; i += 2) {
    int32_t l = raw[i] >> 8, r = raw[i + 1] >> 8;
    if (l < lmin) lmin = l; if (l > lmax) lmax = l; if (l == 0) lzero++;
    if (r < rmin) rmin = r; if (r > rmax) rmax = r; if (r == 0) rzero++;
  }
  Serial.printf("LEFT level:%8ld   RIGHT level:%8ld   (zeros L:%d R:%d)   first raw: %08lx %08lx\n",
                (long)(lmax - lmin), (long)(rmax - rmin), lzero, rzero,
                (unsigned long)raw[0], (unsigned long)raw[1]);
  delay(200);
}
