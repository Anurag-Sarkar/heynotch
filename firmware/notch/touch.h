/*
  touch.h - the touch screen (CST9217, I2C 0x5A, INT GPIO 11, RESET GPIO 40).

    tap          boop (and what the BOOT button's tap does: stop an alarm, interrupt Notch, unmute, end a chat)
    hold ~0.8 s  start a hands-free chat (like saying "Hey Notch")
    stroke it    petting: the eyes follow your finger, and Notch likes it

  Read only when the chip signals a touch on its INT pin. If the chip doesn't answer the way we expect, touch just turns
  itself off and everything else works (`touch` in the Serial Monitor shows what it sees).
*/
#pragma once
#include <Arduino.h>
#include <Wire.h>
#include "board.h"
#include "imu_wobble.h"      // a tap shakes the head a little: tell the motion sensor it's us

namespace touch {

const uint8_t ADDR = 0x5A;
volatile bool ok = false, show = false;
volatile bool intFlag = false;
volatile bool down = false;
volatile int x = 0, y = 0;                  // last finger position (0..465)
enum TEv : uint8_t { T_TAP, T_HOLD, T_PET_START, T_PET_END };
QueueHandle_t evQ;
uint32_t badReads = 0;

void IRAM_ATTR onInt() { intFlag = true; }

// one report: true if it answered; *pressed / px / py when a finger is down
bool readPoint(bool& pressed, int& px, int& py) {
  uint8_t b[15] = {0};
  board::I2CLock l;
  Wire.beginTransmission(ADDR); Wire.write(0xD0); Wire.write(0x00);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)ADDR, (int)sizeof(b)) != (int)sizeof(b)) return false;
  for (size_t i = 0; i < sizeof(b); i++) b[i] = Wire.read();
  Wire.beginTransmission(ADDR); Wire.write(0xD0); Wire.write(0x00); Wire.write(0xAB); Wire.endTransmission();   // "read it"
  if (b[6] != 0xAB) return false;
  int n = b[5] & 0x7F;
  pressed = n > 0 && (b[0] & 0x0F) == 0x06;
  if (pressed) { px = (b[1] << 4) | (b[3] >> 4); py = (b[2] << 4) | (b[3] & 0x0F); }
  return true;
}

void task(void*) {
  uint32_t downAt = 0, lastReport = 0; int sx = 0, sy = 0; float travel = 0; bool held = false, petting = false;
  int lx = 0, ly = 0;
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(15));
    uint32_t now = millis();
    if (intFlag || down) {
      intFlag = false;
      bool pressed = false; int px = 0, py = 0;
      bool good = readPoint(pressed, px, py);
      if (!good) { if (++badReads > 200 && !ok) { vTaskDelete(nullptr); } }
      if (good) { badReads = 0; ok = true; lastReport = now; }
      if (good && pressed) {
        x = px; y = py;
        imu::quietUntil = now + 600;      // fingers on the screen move the head: not "picked up"
        if (!down) { down = true; downAt = now; sx = lx = px; sy = ly = py; travel = 0; held = false; petting = false; }
        else { travel += hypotf(px - lx, py - ly); lx = px; ly = py; }
        if (show) Serial.printf("[touch] %d, %d\n", px, py);
        if (!petting && travel > 60) { petting = true; TEv e = T_PET_START; xQueueSend(evQ, &e, 0); }
        if (!held && !petting && now - downAt > 800 && hypotf(px - sx, py - sy) < 30) { held = true; TEv e = T_HOLD; xQueueSend(evQ, &e, 0); }
      } else if (down && ((good && !pressed) || now - lastReport > 150)) {
        down = false;
        if (petting) { TEv e = T_PET_END; xQueueSend(evQ, &e, 0); }
        else if (!held && now - downAt < 400) { TEv e = T_TAP; xQueueSend(evQ, &e, 0); }
      }
    }
  }
}

void begin() {
  evQ = xQueueCreate(8, sizeof(TEv));
  pinMode(PIN_TP_RESET, OUTPUT);
  digitalWrite(PIN_TP_RESET, LOW); delay(10); digitalWrite(PIN_TP_RESET, HIGH); delay(60);
  pinMode(PIN_TP_INT, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_TP_INT), onInt, FALLING);
  bool p = board::present(ADDR);
  Serial.printf("[touch] CST9217 %s\n", p ? "found" : "not answering yet (it wakes on the first touch)");
  xTaskCreatePinnedToCoreWithCaps(task, "touch", 3072, nullptr, 2, nullptr, 0, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);   // stack in PSRAM
}

bool command(const String& c) {
  if (c == "touch") { show = !show; Serial.printf("[touch] %s, printing points %s\n", ok ? "working" : "no answer yet", show ? "on" : "off"); return true; }
  return false;
}

}  // namespace touch
