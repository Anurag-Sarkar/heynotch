/*
  led.h - status light on the RGB LED (WS2812 on GPIO 48, the one built into most ESP32-S3 boards).

    waiting  (idle)            slow blue breathing
    listening (recording)      steady green
    speaking (Notch talks)     green breathing, faster
    offline  (no Wi-Fi/server) slow dim red blink
    booting                    rainbow sweep that settles

  Runs in its own small task, so it never slows the mic or Wi-Fi.
  Change colours/speeds below. LED_BRIGHT = how bright the brightest point is (0-255; 40 is plenty).
*/
#pragma once
#include <Arduino.h>

#define LED_PIN     48
#define LED_BRIGHT  40

enum LedState { LED_IDLE, LED_LISTEN, LED_SPEAK, LED_OFFLINE, LED_BOOT };
volatile LedState ledState = LED_OFFLINE;

static void ledShow(float r, float g, float b, float level) {
  level = constrain(level, 0.0f, 1.0f);
  level = level * level;                                  // our eyes see brightness non-linearly: smoother fades
  rgbLedWrite(LED_PIN, (uint8_t)(r * LED_BRIGHT * level), (uint8_t)(g * LED_BRIGHT * level),
              (uint8_t)(b * LED_BRIGHT * level));
}

// 0..1..0 smoothly over `period` ms, never fully dark (floor)
static float ledBreath(uint32_t now, float period, float floor) {
  float s = 0.5f - 0.5f * cosf(2 * PI * (float)(now % (uint32_t)period) / period);
  return floor + (1 - floor) * s;
}

static void ledTask(void*) {
  LedState shown = LED_OFFLINE;
  float level = 0, fadeFrom = 0;                          // short cross-fade when the state changes
  uint32_t changedAt = 0;
  while (true) {
    uint32_t now = millis();
    LedState st = ledState;
    if (st != shown) { shown = st; changedAt = now; fadeFrom = level; }
    float target, r = 0, g = 0, b = 0;
    switch (st) {
      case LED_IDLE:    b = 1;               target = ledBreath(now, 4000, 0.08f); break;   // slow blue
      case LED_LISTEN:  g = 1;               target = 1.0f;                           break;   // steady green
      case LED_SPEAK:   g = 1; b = 0.15f;    target = ledBreath(now, 1100, 0.25f); break;   // green breathing
      case LED_BOOT: {                                                                        // rainbow sweep
        float h = fmodf((now - changedAt) / 900.0f, 1.0f) * 6, x = 1 - fabsf(fmodf(h, 2) - 1);
        int seg = (int)h;
        r = seg == 0 || seg == 5 ? 1 : seg == 1 || seg == 4 ? x : 0;
        g = seg == 1 || seg == 2 ? 1 : seg == 0 || seg == 3 ? x : 0;
        b = seg == 3 || seg == 4 ? 1 : seg == 2 || seg == 5 ? x : 0;
        target = 0.9f;
        break;
      }
      default:          r = 1;               target = (now / 1000) % 3 == 0 ? 0.35f : 0.0f; break; // dim red blink
    }
    float t = min(1.0f, (now - changedAt) / 250.0f);      // 250 ms blend into the new state
    level = fadeFrom + (target - fadeFrom) * t;
    ledShow(r, g, b, level);
    vTaskDelay(pdMS_TO_TICKS(20));                        // ~50 updates a second
  }
}

void ledBegin() {
  rgbLedWrite(LED_PIN, 0, 0, 0);
  xTaskCreatePinnedToCore(ledTask, "led", 2048, nullptr, 1, nullptr, 0);
}
