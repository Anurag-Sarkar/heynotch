/*
  ble_setup.h - set up a new Notch from Notch Desktop (or the Notch app) over Bluetooth LE: no Wi-Fi to join, no code.

  The ESP32-S3 has Bluetooth LE (no classic Bluetooth, which isn't needed). The robot advertises "Notch-XXXXXX" with
  the service below while it needs setting up:
    - "wifi"  mode: no Wi-Fi yet (inside wifi_setup.h's set-up loop: only the display and Bluetooth run).
              The app asks for a scan, shows the list, and sends the Wi-Fi name + password + a one-time claim ticket
              from the signed-in account. The robot joins (it says if the password is wrong), saves it all, restarts,
              and hands the ticket to the server on its first sign-in: it lands in that account, no code.
    - "claim" mode: online but not in an account yet (the screen shows a code). The app sends just the ticket; the
              robot passes it to the server, which adds it to the account. Bluetooth stops once it's ready.

  GATT (also in PROTOCOL.md):
    service  e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630001
    info     ...0002  read          {"serial":"NTCH-ABC123","fw":"2.1.0","mode":"wifi"|"claim","wifi":"<joined ssid>"}
    control  ...0003  write         {"cmd":"scan"} | {"cmd":"join","s":"<ssid>","p":"<password>","t":"<ticket>"}
                                    | {"cmd":"claim","t":"<ticket>"}
    status   ...0004  read, notify  {"state":"ready|scanning|scanned|joining|joined|failed|claiming|claimed","why":""}
    networks ...0005  read          [{"s":"<ssid>","r":-55,"l":1}, ...]  strongest first, at most ~500 bytes

  Writes arrive on the Bluetooth task; they're copied here and handled from the main loop (bleSetupTake()).
*/
#pragma once
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#if defined(CONFIG_BLUEDROID_ENABLED)
#include <BLE2902.h>
#endif

#define NOTCH_BLE_SERVICE  "e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630001"
#define NOTCH_BLE_INFO     "e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630002"
#define NOTCH_BLE_CONTROL  "e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630003"
#define NOTCH_BLE_STATUS   "e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630004"
#define NOTCH_BLE_NETWORKS "e4a1f3c0-6b7d-4f1e-9a2b-4e6f74630005"
#define BLE_MIN_HEAP 45000          // don't start Bluetooth (NimBLE, fast internal memory) with less free than this
const char* fwVersion();            // notch_voice.ino

static bool bleOn = false;
static BLECharacteristic *bleStatusCh = nullptr, *bleNetsCh = nullptr, *bleInfoCh = nullptr;
static char bleCmd[600];
static volatile bool bleCmdNew = false;
static portMUX_TYPE bleMux = portMUX_INITIALIZER_UNLOCKED;

class NotchBleControl : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    String v = c->getValue();
    portENTER_CRITICAL(&bleMux);
    size_t n = v.length() < sizeof(bleCmd) - 1 ? v.length() : sizeof(bleCmd) - 1;
    memcpy(bleCmd, v.c_str(), n);
    bleCmd[n] = 0;
    bleCmdNew = true;
    portEXIT_CRITICAL(&bleMux);
  }
};

class NotchBleServer : public BLEServerCallbacks {
  void onConnect(BLEServer*) override { Serial.println("[ble] an app connected"); }
  void onDisconnect(BLEServer*) override {
    Serial.println("[ble] the app left");
    if (bleOn) BLEDevice::startAdvertising();      // stay findable until set-up is done
  }
};

// JSON string escaping for SSIDs (quotes, backslashes, control characters)
static String bleJsonEsc(const String& s) {
  String o;
  for (size_t i = 0; i < s.length(); i++) {
    char ch = s[i];
    if (ch == '"' || ch == '\\') { o += '\\'; o += ch; }
    else if ((uint8_t)ch < 0x20) { char b[8]; snprintf(b, sizeof(b), "\\u%04x", ch); o += b; }
    else o += ch;
  }
  return o;
}

void bleSetupInfo(const char* serial, const char* mode, const char* wifiName) {
  if (!bleInfoCh) return;
  String info = String("{\"serial\":\"") + serial + "\",\"fw\":\"" + fwVersion() + "\",\"mode\":\"" + mode +
                "\",\"wifi\":\"" + bleJsonEsc(wifiName ? wifiName : "") + "\"}";
  bleInfoCh->setValue(info);
}

// Start advertising. mode "wifi" (needs Wi-Fi) or "claim" (online, not in an account yet). False = not started.
bool bleSetupBegin(const char* serial, const char* mode, const char* wifiName) {
  if (bleOn) { bleSetupInfo(serial, mode, wifiName); return true; }
  audio::holdAec(true);                        // set-up doesn't need echo cancellation: lend its memory to Bluetooth
  size_t freeInt = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
  // Wi-Fi set-up runs alone (nothing else starts until it restarts), so it can go lower than claim mode
  size_t need = strcmp(mode, "wifi") == 0 ? 30000 : BLE_MIN_HEAP;
  if (freeInt < need) {
    Serial.printf("[ble] not starting Bluetooth set-up: only %u bytes of internal memory free (largest piece %u)\n",
                  (unsigned)freeInt, (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    audio::holdAec(false);
    return false;
  }
  String name = String("Notch-") + (strlen(serial) > 5 ? serial + 5 : serial);
  static bool bleBroken = false;               // the Bluetooth stack failed to start once: don't try again (it would crash)
  if (bleBroken) { audio::holdAec(false); return false; }
  BLEDevice::init(name);
  if (!BLEDevice::getInitialized()) {
    bleBroken = true;
    Serial.printf("[ble] Bluetooth couldn't start (%u bytes of internal memory free): use the Wi-Fi set-up page instead\n",
                  (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    audio::holdAec(false);
    return false;
  }
  BLEDevice::setMTU(247);
  BLEServer* srv = BLEDevice::createServer();
  if (!srv) {
    bleBroken = true;
    Serial.println("[ble] Bluetooth server couldn't start: use the Wi-Fi set-up page instead");
    audio::holdAec(false);
    return false;
  }
  srv->setCallbacks(new NotchBleServer());
  BLEService* svc = srv->createService(NOTCH_BLE_SERVICE);
  bleInfoCh = svc->createCharacteristic(NOTCH_BLE_INFO, BLECharacteristic::PROPERTY_READ);
  BLECharacteristic* ctl = svc->createCharacteristic(NOTCH_BLE_CONTROL, BLECharacteristic::PROPERTY_WRITE);
  ctl->setCallbacks(new NotchBleControl());
  bleStatusCh = svc->createCharacteristic(NOTCH_BLE_STATUS, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
#if defined(CONFIG_BLUEDROID_ENABLED)
  bleStatusCh->addDescriptor(new BLE2902());     // NimBLE adds this by itself
#endif
  bleNetsCh = svc->createCharacteristic(NOTCH_BLE_NETWORKS, BLECharacteristic::PROPERTY_READ);
  bleNetsCh->setValue("[]");
  bleStatusCh->setValue("{\"state\":\"ready\",\"why\":\"\"}");
  bleOn = true;
  bleSetupInfo(serial, mode, wifiName);
  svc->start();
  BLEAdvertising* adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(NOTCH_BLE_SERVICE);
  adv->setScanResponse(true);                  // the name goes in the scan response (the service UUID fills the ad)
  BLEDevice::startAdvertising();
  Serial.printf("[ble] set-up over Bluetooth: \"%s\" (%s), %u bytes of internal memory left\n", name.c_str(), mode, (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
  return true;
}

void bleSetupEnd() {
  if (!bleOn) return;
  bleOn = false;
  bleStatusCh = bleNetsCh = bleInfoCh = nullptr;
  BLEDevice::deinit(true);                     // give the memory back for the audio and the TLS connection
  audio::holdAec(false);                       // echo cancellation can have its memory again
  Serial.printf("[ble] Bluetooth set-up off, %u bytes of internal memory free\n", (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
}

void bleSetupStatus(const char* state, const char* why = "") {
  if (!bleStatusCh) return;
  String s = String("{\"state\":\"") + state + "\",\"why\":\"" + bleJsonEsc(why) + "\"}";
  bleStatusCh->setValue(s);
  bleStatusCh->notify();
  Serial.printf("[ble] status %s %s\n", state, why);
}

// The Wi-Fi networks around, strongest first, one entry per name (call after WiFi.scanNetworks()).
void bleSetupNetworks(int n) {
  if (!bleNetsCh) return;
  String out = "[";
  int added = 0;
  for (int i = 0; i < n; i++) {
    String s = WiFi.SSID(i);
    if (!s.length()) continue;
    String esc = bleJsonEsc(s);
    if (out.indexOf("\"s\":\"" + esc + "\"") >= 0) continue;      // the same name on several access points
    String item = String(added ? "," : "") + "{\"s\":\"" + esc + "\",\"r\":" + WiFi.RSSI(i) + ",\"l\":" +
                  (WiFi.encryptionType(i) == WIFI_AUTH_OPEN ? 0 : 1) + "}";
    if (out.length() + item.length() > 500) break;
    out += item;
    added++;
  }
  out += "]";
  bleNetsCh->setValue(out);
}

// The latest command the app wrote (copied into out). False = nothing new.
bool bleSetupTake(char* out, size_t n) {
  if (!bleCmdNew) return false;
  portENTER_CRITICAL(&bleMux);
  strncpy(out, bleCmd, n - 1);
  out[n - 1] = 0;
  bleCmdNew = false;
  portEXIT_CRITICAL(&bleMux);
  return true;
}

// "key":"value" from a JSON command, with \" and \\ unescaped (SSIDs and passwords can hold anything)
bool bleJsonField(const char* msg, const char* key, String& out) {
  String pat = String("\"") + key + "\"";
  const char* p = strstr(msg, pat.c_str());
  if (!p) return false;
  p += pat.length();
  while (*p == ' ' || *p == ':') p++;
  if (*p != '"') return false;
  p++;
  out = "";
  while (*p && *p != '"') {
    if (*p == '\\' && p[1]) {
      p++;
      if (*p == 'u' && strlen(p) >= 5) { char h[5] = {p[1], p[2], p[3], p[4], 0}; out += (char)strtol(h, nullptr, 16); p += 5; continue; }
      out += *p == 'n' ? '\n' : *p == 't' ? '\t' : *p;
      p++;
      continue;
    }
    out += *p++;
  }
  return true;
}
