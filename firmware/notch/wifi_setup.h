/*
  wifi_setup.h - set up a new Notch from the Notch app over Bluetooth: what a buyer does with a new Notch.

  - No Wi-Fi saved (or the saved one can't be joined for a minute, or `r` in the Serial Monitor): the robot restarts
    into set-up. Only the display and Bluetooth run; it advertises "Notch-XXXXXX" and shows that name.
  - The Notch app finds it, asks it to scan, shows the Wi-Fi list and sends the Wi-Fi name + password + a ticket for the
    signed-in account (ble_setup.h). Wi-Fi is switched on only for the scan and the join. It joins, says if the
    password is wrong, saves it all (Preferences "notch": wifi_ssid / wifi_pass / claim_tk) and restarts; the server
    then adds it to that account with no code.
  - Nobody connects within 5 minutes: it restarts and tries the saved Wi-Fi again (the router may just have been slow).
  WIFI_SSID / WIFI_PASS in secrets.h still work as a built-in default (handy while developing; leave them "" for units
  you sell).
*/
#pragma once
#include <WiFi.h>
#include <Preferences.h>
#include "ble_setup.h"

extern Preferences prefs;
extern const char* WIFI_SSID;
extern const char* WIFI_PASS;
void eyesText(const char* top, const char* big, const char* bottom);
void eyesTextOff();

static String wifiSavedSsid, wifiSavedPass;
#define WIFI_SETUP_IDLE_MS (5UL * 60000UL)

// Before wifiBegin(): use the Wi-Fi saved from the phone, else the one in secrets.h. False = none at all.
bool wifiChooseNetwork() {
  wifiSavedSsid = prefs.getString("wifi_ssid", "");
  wifiSavedPass = prefs.getString("wifi_pass", "");
  if (wifiSavedSsid.length()) {
    WIFI_SSID = wifiSavedSsid.c_str();
    WIFI_PASS = wifiSavedPass.c_str();
    Serial.printf("[wifi] using the Wi-Fi set up from the phone: %s\n", WIFI_SSID);
    return true;
  }
  return WIFI_SSID && WIFI_SSID[0] && strcmp(WIFI_SSID, "your-wifi-name") != 0;
}

void wifiForget() {
  prefs.remove("wifi_ssid");
  prefs.remove("wifi_pass");
}


// Join a Wi-Fi: 0 joined, 1 wrong password, 2 not found (it must be 2.4 GHz), 3 couldn't join.
static volatile uint8_t wifiSetupReason = 0;
static int wifiSetupJoin(const String& ssid, const String& pass) {
  static bool hooked = false;
  if (!hooked) {
    hooked = true;
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) { wifiSetupReason = info.wifi_sta_disconnected.reason; },
                 ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  }
  auto authFail = [](uint8_t r) {
    return r == WIFI_REASON_AUTH_FAIL || r == WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT || r == WIFI_REASON_HANDSHAKE_TIMEOUT ||
           r == WIFI_REASON_AUTH_EXPIRE || r == WIFI_REASON_MIC_FAILURE;
  };
  wifiSetupReason = 0;
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid.c_str(), pass.length() ? pass.c_str() : nullptr);
  uint32_t t0 = millis();
  int result = 3;
  while (millis() - t0 < 25000) {
    if (WiFi.status() == WL_CONNECTED) return 0;
    uint8_t r = wifiSetupReason;
    if (millis() - t0 > 8000 && authFail(r)) { result = 1; break; }
    if (millis() - t0 > 12000 && r == WIFI_REASON_NO_AP_FOUND) { result = 2; break; }
    delay(50);
  }
  if (result == 3) result = authFail(wifiSetupReason) ? 1 : wifiSetupReason == WIFI_REASON_NO_AP_FOUND ? 2 : 3;
  WiFi.disconnect(false, false);
  return result;
}

// Bluetooth set-up. Never returns (restarts when done, or after 5 minutes with nobody connected).
void wifiSetupPortal(const char* serial) {
  String name = String("Notch-") + (strlen(serial) > 5 ? serial + 5 : serial);
  if (!bleSetupBegin(serial, "wifi", "")) {
    Serial.println("[setup] Bluetooth couldn't start: restarting in 10 s to try again");
    eyesText("Set-up problem", "Restarting", "Bluetooth didn't start");
    delay(10000);
    ESP.restart();
  }
  Serial.printf("[setup] open the Notch app and add \"%s\" over Bluetooth\n", name.c_str());
  eyesText("Set me up in", "Notch app", name.c_str());

  bool wifiOn = false;
  auto wifiUp = [&]() { if (!wifiOn) { WiFi.mode(WIFI_STA); delay(100); wifiOn = true; } };
  wifiUp();                                    // a first Wi-Fi list, ready when the app connects
  int n0 = WiFi.scanNetworks();
  bleSetupNetworks(n0);
  Serial.printf("[setup] Wi-Fi on for scanning (%d networks), %u bytes of internal memory left\n", n0,
                (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));

  uint32_t lastSeen = millis();
  for (;;) {
    char cmd[600];
    if (BLEDevice::getServer() && BLEDevice::getServer()->getConnectedCount() > 0) lastSeen = millis();
    if (bleSetupTake(cmd, sizeof(cmd))) {
      lastSeen = millis();
      String ssid, pass, ticket;
      if (strstr(cmd, "\"scan\"")) {
        wifiUp();
        bleSetupStatus("scanning");
        bleSetupNetworks(WiFi.scanNetworks());
        bleSetupStatus("scanned");
      } else if (bleJsonField(cmd, "s", ssid) && ssid.length()) {
        bleJsonField(cmd, "p", pass);
        bleJsonField(cmd, "t", ticket);
        wifiUp();
        bleSetupStatus("joining", ssid.c_str());
        eyesText("Joining Wi-Fi", ssid.c_str(), "");
        int r = wifiSetupJoin(ssid, pass);
        if (r == 0) {
          prefs.putString("wifi_ssid", ssid);
          prefs.putString("wifi_pass", pass);
          if (ticket.length() && ticket.length() <= 64) prefs.putString("claim_tk", ticket);
          bleSetupStatus("joined", ssid.c_str());
          eyesText("Joined", ssid.c_str(), "restarting");
          Serial.printf("[setup] joined \"%s\": restarting\n", ssid.c_str());
          delay(1500);                         // let the app read "joined"
          ESP.restart();
        }
        bleSetupStatus("failed", r == 1 ? "Wrong password?" : r == 2 ? "Can't find it. Notch needs a 2.4 GHz Wi-Fi." : "Couldn't join it. Try again.");
        eyesText("Set me up in", "Notch app", name.c_str());
      } else {
        bleSetupStatus("failed", "Choose a Wi-Fi first.");
      }
    }
    if (millis() - lastSeen > WIFI_SETUP_IDLE_MS) { Serial.println("[setup] nobody came: restarting"); delay(200); ESP.restart(); }
    delay(10);
  }
}
