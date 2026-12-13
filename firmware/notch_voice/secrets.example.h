// Copy this file to secrets.h (same folder) and fill it in. secrets.h stays out of git.

// Your Notch website: the robot connects to wss://SERVER_HOST/robot and signs in with its own key (identity.h).
const char* SERVER_HOST = "notch.example.com";     // no https://, no slash

// Optional built-in Wi-Fi (handy while developing). Leave both "" for robots you sell: the buyer sets Wi-Fi up from
// their phone (the robot opens a "Notch-XXXXXX" network; see wifi_setup.h).
const char* WIFI_SSID   = "";
const char* WIFI_PASS   = "";
