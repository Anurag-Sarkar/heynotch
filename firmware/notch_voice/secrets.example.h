// Copy this file to secrets.h (same folder) and fill it in. secrets.h stays out of git.
const char* WIFI_SSID   = "your-wifi-name";
const char* WIFI_PASS   = "your-wifi-password";
const char* SERVER_IP   = "192.168.1.70";   // the computer running Notch's server (ipconfig / System Settings > Wi-Fi)
                                             // (give that computer a fixed address in your router)

// Away from home (optional): the robot tries SERVER_IP first and, if it can't reach it, connects through your
// website instead. ROBOT_TOKEN must be the same as ROBOT_TOKEN in the server's .env. Leave both "" = home only.
const char* SERVER_HOST = "";                      // e.g. "notch.example.com" (no https://, no slash)
const char* ROBOT_TOKEN = "";                      // a long random secret
