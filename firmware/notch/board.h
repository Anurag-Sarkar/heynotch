/*
  board.h - the Waveshare ESP32-S3-Touch-AMOLED-1.75 and what is wired to it.

  On the board (from Waveshare's HARDWARE_REFERENCE and our tested sketches):
    AMOLED 466x466 CO5300 (QSPI)  CS 12, CLK 38, D0-D3 4/5/6/7, RESET 39, TE 13
    touch CST9217 (I2C 0x5A)      INT 11, RESET 40
    I2C bus (shared)              SDA 15, SCL 14: ES8311 0x18, TCA9554 0x20, AXP2101 0x34, ES7210 0x40,
                                  PCF85063 0x51, CST9217 0x5A, QMI8658 0x6B
    audio I2S (shared clocks)     MCLK 42, BCLK 9, WS 45, DOUT 8 (-> ES8311 speaker), DIN 10 (<- ES7210 mics)
    speaker amplifier enable      46 (NS4150B)
    microSD (1-bit)               CLK 2, CMD 1, D0 3
    BOOT button                   0 (LOW when pressed)

  Added for the final Notch (the 8-pin header: VBUS GND 3V3 44 43 17 18 16):
    pan servo   (left/right)      GPIO 16  signal
    tilt servo  (up/down)         GPIO 17  signal
    Grove Vision AI V2 (camera)   UART on GPIO 44 / 43 (the firmware finds which way round the wires are)
    spare                         GPIO 18
*/
#pragma once
#include <freertos/FreeRTOS.h>
#include <freertos/idf_additions.h>   // xTaskCreatePinnedToCoreWithCaps: task stacks in PSRAM
#include <esp_heap_caps.h>
#include <Arduino.h>
#include <Wire.h>

#define PIN_I2C_SDA   15
#define PIN_I2C_SCL   14

#define PIN_LCD_CS    12
#define PIN_LCD_SCLK  38
#define PIN_LCD_D0     4
#define PIN_LCD_D1     5
#define PIN_LCD_D2     6
#define PIN_LCD_D3     7
#define PIN_LCD_RESET 39
#define PIN_LCD_TE    13

#define PIN_TP_INT    11
#define PIN_TP_RESET  40

#define PIN_I2S_MCLK  42
#define PIN_I2S_BCLK   9
#define PIN_I2S_WS    45
#define PIN_I2S_DOUT   8
#define PIN_I2S_DIN   10
#define PIN_PA_EN     46

#define PIN_SD_CLK     2
#define PIN_SD_CMD     1
#define PIN_SD_D0      3

#define PIN_BUTTON     0

#define PIN_SERVO_PAN  16
#define PIN_SERVO_TILT 17
#define PIN_CAM_A      44     // header pin 4 (U0RXD)
#define PIN_CAM_B      43     // header pin 5 (U0TXD)

// ---------- I2C (one bus, used by several tasks) ----------
// Wire locks each transaction, but NOT the Wire.read() calls after requestFrom(): another task's transaction in
// between overwrites what we're reading. So every user of the bus holds this lock for the whole exchange
// (I2CLock guard; it's recursive, so helpers can nest).
namespace board {

SemaphoreHandle_t i2cLock = nullptr;
struct I2CLock {
  I2CLock() { if (i2cLock) xSemaphoreTakeRecursive(i2cLock, portMAX_DELAY); }
  ~I2CLock() { if (i2cLock) xSemaphoreGiveRecursive(i2cLock); }
};

inline bool wr(uint8_t a, uint8_t r, uint8_t v) {
  I2CLock l;
  Wire.beginTransmission(a); Wire.write(r); Wire.write(v); return Wire.endTransmission() == 0;
}
inline int rd(uint8_t a, uint8_t r) {
  I2CLock l;
  Wire.beginTransmission(a); Wire.write(r);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)a, 1) != 1) return -1;
  return Wire.read();
}
inline void upd(uint8_t a, uint8_t r, uint8_t mask, uint8_t val) {
  I2CLock l;
  int v = rd(a, r); if (v >= 0) wr(a, r, (v & ~mask) | (val & mask));
}
inline bool present(uint8_t a) { I2CLock l; Wire.beginTransmission(a); return Wire.endTransmission() == 0; }

void begin() {
  i2cLock = xSemaphoreCreateRecursiveMutex();
  Wire.begin(PIN_I2C_SDA, PIN_I2C_SCL, 400000);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_PA_EN, OUTPUT); digitalWrite(PIN_PA_EN, LOW);   // speaker amplifier off until there is sound
}

void scan() {
  Serial.print("[board] I2C:");
  for (uint8_t a = 1; a < 127; a++) if (present(a)) Serial.printf(" 0x%02X", a);
  Serial.println();
}

// ---------- battery (AXP2101 power chip): read only, nothing is changed ----------
// percent: 0..100, or -1 if unknown (no battery / gauge not running). charging: true while it charges.
const uint8_t AXP = 0x34;
bool batteryRead(int& percent, bool& charging, bool& usb) {
  I2CLock l;
  int s0 = rd(AXP, 0x00), s1 = rd(AXP, 0x01), pc = rd(AXP, 0xA4);
  if (s0 < 0 || s1 < 0) return false;
  usb = s0 & 0x20;                                  // VBUS good
  bool battery = s0 & 0x08;                         // battery present
  charging = ((s1 >> 5) & 0x03) == 0x01;            // 01 = charging
  percent = (battery && pc >= 0 && pc <= 100) ? pc : -1;
  return true;
}

}  // namespace board
