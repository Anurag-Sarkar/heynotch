/*
  wifi_setup.h - set up Wi-Fi from a phone, no code changes: what a buyer does with a new Notch.

  - No Wi-Fi saved (or the saved one can't be joined for a minute at start-up): the robot opens its own Wi-Fi network
    "Notch-XXXXXX" and shows that name on its screen.
  - Join it from a phone; a page opens by itself (or go to http://192.168.4.1). Pick the home Wi-Fi, type the
    password, Save. The robot remembers it (Preferences "notch": wifi_ssid / wifi_pass), restarts and joins it.
  - Or, with no Wi-Fi to join: Notch Desktop (or the Notch app) finds it over Bluetooth, shows the Wi-Fi list, and
    sends the Wi-Fi + a ticket for the signed-in account (ble_setup.h). It joins, says if the password is wrong,
    saves it all and restarts; the server then adds it to that account with no code.
  - Nobody joins within 5 minutes: it restarts and tries the saved Wi-Fi again (the router may just have been slow).
  - Serial Monitor: r + Enter forgets the saved Wi-Fi and opens the setup network.
  WIFI_SSID / WIFI_PASS in secrets.h still work as a built-in default (handy while developing; leave them "" for units
  you sell).
*/
#pragma once
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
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

// Join a Wi-Fi while the set-up network stays up (for the Bluetooth set-up): 0 joined, 1 wrong password,
// 2 not found (it must be 2.4 GHz), 3 couldn't join. Keeps the set-up page answering meanwhile.
static volatile uint8_t wifiSetupReason = 0;
static int wifiSetupJoin(const String& ssid, const String& pass, DNSServer& dns, WebServer& web) {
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
    dns.processNextRequest();
    web.handleClient();
    delay(50);
  }
  if (result == 3) result = authFail(wifiSetupReason) ? 1 : wifiSetupReason == WIFI_REASON_NO_AP_FOUND ? 2 : 3;
  WiFi.disconnect(false, false);     // keep the set-up network up
  return result;
}

static String wifiHtml(const String& s) {
  String o;
  for (char ch : s) {
    if (ch == '<') o += "&lt;"; else if (ch == '>') o += "&gt;"; else if (ch == '&') o += "&amp;";
    else if (ch == '"') o += "&quot;"; else o += ch;
  }
  return o;
}

// Opens the "Notch-XXXXXX" network and the setup page. Never returns (restarts when done or after 5 idle minutes).
void wifiSetupPortal(const char* serial) {
  String apName = String("Notch-") + (strlen(serial) > 5 ? serial + 5 : serial);
  Serial.printf("[wifi] setup: join the Wi-Fi \"%s\" from your phone, then open http://192.168.4.1\n", apName.c_str());
  eyesText("Set me up in", "Notch app", apName.c_str());

  WiFi.disconnect(true);
  delay(200);
  WiFi.mode(WIFI_AP_STA);
  int n = WiFi.scanNetworks();
  String options;
  for (int i = 0; i < n && i < 25; i++) {
    String s = WiFi.SSID(i);
    if (!s.length() || options.indexOf("value=\"" + wifiHtml(s) + "\"") >= 0) continue;
    options += "<option value=\"" + wifiHtml(s) + "\">" + wifiHtml(s) + " (" + String(WiFi.RSSI(i)) + " dBm)</option>";
  }
  WiFi.softAP(apName.c_str());
  delay(300);
  IPAddress ip = WiFi.softAPIP();
  if (bleSetupBegin(serial, "wifi", "")) bleSetupNetworks(n);   // and over Bluetooth (ble_setup.h)
  uint32_t screenAt = millis();
  bool screenAlt = false;

  DNSServer dns;
  dns.start(53, "*", ip);            // every name points here, so phones show the page by themselves
  WebServer web(80);
  bool done = false;
  uint32_t lastSeen = millis();

  auto page = [&]() {
    lastSeen = millis();
    String h = F("<!doctype html><html><head><meta name=viewport content='width=device-width,initial-scale=1'>"
                 "<title>Set up Notch</title><style>body{font:17px -apple-system,Segoe UI,sans-serif;background:#111;"
                 "color:#eee;margin:0;padding:28px}h1{font-weight:600}label{display:block;margin:18px 0 6px;color:#aaa}"
                 "select,input{width:100%;box-sizing:border-box;font-size:17px;padding:12px;border-radius:10px;"
                 "border:1px solid #333;background:#1b1b1b;color:#eee}button{margin-top:24px;width:100%;padding:14px;"
                 "font-size:17px;border:0;border-radius:12px;background:#eee;color:#111}p{color:#999}</style></head><body>"
                 "<h1>Set up Notch</h1><p>Choose your home Wi-Fi (2.4 GHz). Notch remembers it and restarts.</p>"
                 "<form method=post action=/save><label>Wi-Fi</label><select name=s>");
    h += options;
    h += F("<option value=''>Other (type it below)</option></select><label>Or type its name</label>"
           "<input name=o autocomplete=off autocapitalize=none><label>Password</label>"
           "<input name=p type=password autocomplete=off><button>Save and connect</button></form></body></html>");
    web.send(200, "text/html", h);
  };
  web.on("/", HTTP_GET, page);
  web.on("/save", HTTP_POST, [&]() {
    String ssid = web.arg("o").length() ? web.arg("o") : web.arg("s");
    ssid.trim();
    if (!ssid.length()) { web.send(400, "text/html", "<meta name=viewport content='width=device-width'>Pick a Wi-Fi first. <a href=/>Back</a>"); return; }
    prefs.putString("wifi_ssid", ssid);
    prefs.putString("wifi_pass", web.arg("p"));
    web.send(200, "text/html", "<meta name=viewport content='width=device-width,initial-scale=1'><body style='font:17px "
             "sans-serif;background:#111;color:#eee;padding:28px'><h2>Saved</h2><p>Notch is restarting and joining <b>" +
             wifiHtml(ssid) + "</b>. You can go back to your Wi-Fi now.</p></body>");
    done = true;
  });
  web.onNotFound([&]() {             // captive portal: any address the phone tries leads to the page
    web.sendHeader("Location", String("http://") + ip.toString() + "/", true);
    web.send(302, "text/plain", "");
  });
  web.begin();

  while (!done) {
    dns.processNextRequest();
    web.handleClient();
    if (WiFi.softAPgetStationNum() > 0) lastSeen = millis();
    if (millis() - screenAt > 4000) {          // two ways in: the app (Bluetooth), or this Wi-Fi from a phone
      screenAt = millis();
      screenAlt = !screenAlt;
      if (screenAlt) eyesText("Or join this Wi-Fi", apName.c_str(), "from your phone");
      else eyesText("Set me up in", "Notch app", apName.c_str());
    }
    char cmd[600];
    if (bleOn && BLEDevice::getServer() && BLEDevice::getServer()->getConnectedCount() > 0) lastSeen = millis();
    if (bleOn && bleSetupTake(cmd, sizeof(cmd))) {
      lastSeen = millis();
      String ssid, pass, ticket;
      if (strstr(cmd, "\"scan\"")) {
        bleSetupStatus("scanning");
        bleSetupNetworks(WiFi.scanNetworks());
        bleSetupStatus("scanned");
      } else if (bleJsonField(cmd, "s", ssid) && ssid.length()) {
        bleJsonField(cmd, "p", pass);
        bleJsonField(cmd, "t", ticket);
        bleSetupStatus("joining", ssid.c_str());
        eyesText("Joining Wi-Fi", ssid.c_str(), "");
        int r = wifiSetupJoin(ssid, pass, dns, web);
        if (r == 0) {
          prefs.putString("wifi_ssid", ssid);
          prefs.putString("wifi_pass", pass);
          if (ticket.length() && ticket.length() <= 64) prefs.putString("claim_tk", ticket);
          bleSetupStatus("joined", ssid.c_str());
          eyesText("Joined", ssid.c_str(), "restarting");
          Serial.printf("[wifi] joined \"%s\" (set up over Bluetooth): restarting\n", ssid.c_str());
          delay(1500);                 // let the app read "joined"
          done = true;
        } else {
          bleSetupStatus("failed", r == 1 ? "Wrong password?" : r == 2 ? "Can't find it. Notch needs a 2.4 GHz Wi-Fi." : "Couldn't join it. Try again.");
          screenAt = 0;
        }
      } else {
        bleSetupStatus("failed", "Choose a Wi-Fi first.");
      }
    }
    if (millis() - lastSeen > WIFI_SETUP_IDLE_MS) { Serial.println("[wifi] nobody came: restarting"); break; }
    delay(5);
  }
  delay(1500);
  ESP.restart();
}
