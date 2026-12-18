/*
  wifi_keep.h - Wi-Fi that reconnects calmly instead of spamming.

  - One line per failed attempt (with the reason), then it waits: 1 s, 2 s, 4 s ... up to 30 s between tries.
  - Every 3rd failure it switches the radio fully off and on (clears a stuck driver).
  - After 6 failures it tries lower transmit power (helps boards with weak power supplies).
  - It always joins the strongest access point with your network name (extenders / mesh).
  - Offline for 10 minutes straight: restarts the ESP.
  - The Wi-Fi driver's own "E (...) wifi:Set status to INIT" spam is switched off.
  Uses WIFI_SSID / WIFI_PASS from the sketch.
*/
#pragma once
#include <WiFi.h>
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_wifi.h"

#define WIFI_MAX_WAIT_MS   30000UL           // longest pause between attempts
#define WIFI_ATTEMPT_MS    15000UL           // an attempt that hasn't answered by then counts as failed
#define WIFI_RESTART_MS    (10UL * 60000UL)  // offline this long: restart the ESP
#define WIFI_DEBUG         1                 // 1 = after failures, scan and print what the ESP sees, plus the
                                             //     driver's own messages (set Tools > Core Debug Level: Info)

extern const char* WIFI_SSID;
extern const char* WIFI_PASS;

static volatile bool wifiFailedFlag = false, wifiGotIpFlag = false;
static volatile uint8_t wifiLastReason = 0;
static uint32_t wifiNextTry = 0, wifiWait = 1000, wifiAttemptAt = 0, wifiOfflineSince = 0;
static int wifiFails = 0;
static bool wifiLowPower = false, wifiWasUp = false, wifiBG = false;
#define WIFI_BG_AFTER 3          // after this many refusals, join in older 802.11 b/g mode (no 'n'):
                                 // fixes many routers stuck in "WPA/WPA2 mixed" (TKIP) mode. Plenty fast for Notch.

static const char* wifiWhy(uint8_t r) {
  switch (r) {
    case 0:   return "no answer from the router";
    case 2: case 15: case 202: case 204: return "wrong password / login refused";
    case 201: return "network not found (2.4 GHz? name typo? too far?)";
    case 203: return "router refused to let it join (router busy, device limit, MAC filter or WPA3-only)";
    case 200: return "signal lost (weak signal)";
    case 8:   return "left on purpose";
    default:  return "weak signal or power problem";
  }
}

static const char* wifiAuthName(wifi_auth_mode_t a) {
  switch (a) {
    case WIFI_AUTH_OPEN: return "open";
    case WIFI_AUTH_WEP: return "WEP";
    case WIFI_AUTH_WPA_PSK: return "WPA";
    case WIFI_AUTH_WPA2_PSK: return "WPA2";
    case WIFI_AUTH_WPA_WPA2_PSK: return "WPA/WPA2";
    case WIFI_AUTH_WPA3_PSK: return "WPA3 only (ESP can struggle)";
    case WIFI_AUTH_WPA2_WPA3_PSK: return "WPA2/WPA3 mixed";
    case WIFI_AUTH_WPA2_ENTERPRISE: return "enterprise";
    default: return "other";
  }
}

// What the ESP can actually see: every access point with your network name, its channel, signal and security.
// Several entries = mesh / extenders / dual-band; a weak signal or "WPA3 only" usually explains a refusal.
static void wifiDiagnose() {
  Serial.println("[wifi] --- diagnosis: scanning ---");
  int n = WiFi.scanNetworks(false, true);
  int mine = 0;
  for (int i = 0; i < n; i++) {
    if (WiFi.SSID(i) != WIFI_SSID) continue;
    mine++;
    Serial.printf("[wifi]   %s  ch %2d  %4d dBm  %s%s\n", WiFi.BSSIDstr(i).c_str(), WiFi.channel(i), WiFi.RSSI(i),
                  wifiAuthName(WiFi.encryptionType(i)),
                  WiFi.RSSI(i) < -78 ? "  <- weak: move closer / antenna" : "");
  }
  if (!mine) Serial.printf("[wifi]   \"%s\" not visible at all (%d other networks seen): 5 GHz only? name typo?\n",
                           WIFI_SSID, n);
  else Serial.printf("[wifi]   %d access point(s) with this name; %d networks around in total (crowded air?)\n", mine, n);
  WiFi.scanDelete();
  Serial.println("[wifi] --- end of diagnosis ---");
}

static void wifiStartAttempt() {
  if (WIFI_DEBUG && (wifiFails == 2 || wifiFails % 6 == 0)) wifiDiagnose();
  if (wifiFails > 0 && wifiFails % 3 == 0) {          // every 3rd failure: full radio reset
    WiFi.disconnect(true, false);
    WiFi.mode(WIFI_OFF);
    delay(150);
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);
  } else {
    WiFi.disconnect(false, false);
  }
  if (wifiFails >= 6 && !wifiLowPower) {
    WiFi.setTxPower(WIFI_POWER_8_5dBm);
    wifiLowPower = true;
    Serial.println("[wifi] trying lower transmit power from now on");
  }
  if (!wifiBG && wifiFails >= WIFI_BG_AFTER && wifiLastReason == 203) {
    wifiBG = true;
    Serial.println("[wifi] router keeps refusing: switching to 802.11 b/g mode (helps with WPA/WPA2-mixed routers)");
  }
  if (wifiBG) esp_wifi_set_protocol(WIFI_IF_STA, WIFI_PROTOCOL_11B | WIFI_PROTOCOL_11G);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  wifiAttemptAt = millis();
}

void wifiBegin() {
  // we print our own one-line reasons; in debug mode the driver's messages stay on (they include the
  // router's exact refusal code, e.g. "assoc ... status 17" = router full)
  esp_log_level_set("wifi", WIFI_DEBUG ? ESP_LOG_INFO : ESP_LOG_NONE);
  WiFi.onEvent([](WiFiEvent_t e, WiFiEventInfo_t info) {
    if (e == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
      wifiLastReason = info.wifi_sta_disconnected.reason;
      wifiFailedFlag = true;
    } else if (e == ARDUINO_EVENT_WIFI_STA_GOT_IP) {
      wifiGotIpFlag = true;
    }
  });
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);                               // lower latency
  WiFi.setAutoReconnect(false);                       // we retry ourselves, with pauses
  WiFi.setScanMethod(WIFI_ALL_CHANNEL_SCAN);          // look at every access point with this name...
  WiFi.setSortMethod(WIFI_CONNECT_AP_BY_SIGNAL);      // ...and join the strongest one
  uint8_t mac[6];                                      // read straight from the chip (works before Wi-Fi starts)
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  Serial.printf("[wifi] this device's MAC address: %02X:%02X:%02X:%02X:%02X:%02X\n",   // for router allow-lists
                mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  Serial.printf("[wifi] connecting to %s ...\n", WIFI_SSID);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  wifiAttemptAt = millis();
  wifiOfflineSince = millis();
}

// Call often (every loop). Returns true while connected.
bool wifiKeep() {
  uint32_t now = millis();
  if (wifiGotIpFlag) {
    wifiGotIpFlag = false;
    Serial.printf("[wifi] connected, IP %s, signal %d dBm%s%s\n", WiFi.localIP().toString().c_str(), WiFi.RSSI(),
                  wifiFails ? (String(" (after ") + wifiFails + " failed attempts)").c_str() : "",
                  wifiBG ? ", b/g mode" : "");
    wifiFails = 0;
    wifiWait = 1000;
    wifiNextTry = wifiAttemptAt = 0;
    wifiOfflineSince = 0;
    wifiWasUp = true;
  }
  if (WiFi.status() == WL_CONNECTED) {
    wifiFailedFlag = false;
    return true;
  }
  if (!wifiOfflineSince) wifiOfflineSince = now;

  bool failed = false;
  if (wifiFailedFlag) {                                // the router said no / the link dropped
    wifiFailedFlag = false;
    failed = wifiNextTry == 0;                         // count it once per attempt
  } else if (wifiAttemptAt && now - wifiAttemptAt > WIFI_ATTEMPT_MS && wifiNextTry == 0) {
    wifiLastReason = 0;                                // attempt never answered
    failed = true;
  }
  if (failed) {
    wifiFails++;
    wifiAttemptAt = 0;
    if (wifiWasUp && wifiFails == 1) Serial.println("[wifi] connection lost");
    Serial.printf("[wifi] attempt %d failed - reason %u: %s. Next try in %lu s\n", wifiFails, wifiLastReason,
                  wifiWhy(wifiLastReason), (unsigned long)(wifiWait / 1000));
    wifiNextTry = now + wifiWait;
    wifiWait = wifiWait * 2 > WIFI_MAX_WAIT_MS ? WIFI_MAX_WAIT_MS : wifiWait * 2;
  }
  if (wifiNextTry && (int32_t)(now - wifiNextTry) >= 0) {
    wifiNextTry = 0;
    wifiStartAttempt();
  }
  if (now - wifiOfflineSince > WIFI_RESTART_MS) {
    Serial.println("[wifi] offline for 10 minutes - restarting the ESP");
    delay(200);
    ESP.restart();
  }
  return false;
}
