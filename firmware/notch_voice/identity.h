/*
  identity.h - this robot's own identity: a serial number and a key pair that never leaves the chip.

  - The first time it starts, the robot makes an ECDSA P-256 key pair from the chip's hardware random generator and
    keeps it in its flash (Preferences "notch": id_priv / id_pub). Erasing the flash makes a new identity, which the
    server sees as a new, unknown robot.
  - The serial is NTCH- plus the last 3 bytes of the chip's MAC address (printed on the box / shown on the screen).
  - To connect, the server sends a random challenge; the robot signs "<challenge>:<serial>" with its private key.
    The server only stores the PUBLIC key, so nothing on the server, in this code or on the network lets anyone else
    pretend to be this robot. For sale units, also turn on flash encryption (FACTORY.md) so the key can't be read out
    of a stolen board either.

  Uses mbedTLS from the ESP32 core (Arduino-ESP32 3.x).
*/
#pragma once
#include <Preferences.h>
#include "esp_mac.h"
#include "esp_random.h"
#include "mbedtls/version.h"
#include "mbedtls/ecp.h"
#include "mbedtls/ecdsa.h"
#include "mbedtls/sha256.h"
#include "mbedtls/base64.h"

extern Preferences prefs;

char robotSerial[16];
static uint8_t robotPriv[32];
static uint8_t robotPub[65];
char robotPubB64[96];

static int idRandom(void*, unsigned char* out, size_t n) {
  esp_fill_random(out, n);        // true random once the radio is on (it is, by the time we sign)
  return 0;
}

static bool idMakeKey() {
  mbedtls_ecp_keypair kp;
  mbedtls_ecp_group grp;
  mbedtls_mpi d;
  mbedtls_ecp_point Q;
  mbedtls_ecp_keypair_init(&kp);
  mbedtls_ecp_group_init(&grp);
  mbedtls_mpi_init(&d);
  mbedtls_ecp_point_init(&Q);
  size_t olen = 0;
  bool ok = mbedtls_ecp_gen_key(MBEDTLS_ECP_DP_SECP256R1, &kp, idRandom, nullptr) == 0 &&
            mbedtls_ecp_export(&kp, &grp, &d, &Q) == 0 &&
            mbedtls_mpi_write_binary(&d, robotPriv, sizeof(robotPriv)) == 0 &&
            mbedtls_ecp_point_write_binary(&grp, &Q, MBEDTLS_ECP_PF_UNCOMPRESSED, &olen, robotPub, sizeof(robotPub)) == 0 &&
            olen == sizeof(robotPub);
  mbedtls_ecp_point_free(&Q);
  mbedtls_mpi_free(&d);
  mbedtls_ecp_group_free(&grp);
  mbedtls_ecp_keypair_free(&kp);
  return ok;
}

// Call once in setup(), after prefs.begin().
void identityBegin() {
  uint8_t mac[6];
  esp_efuse_mac_get_default(mac);
  snprintf(robotSerial, sizeof(robotSerial), "NTCH-%02X%02X%02X", mac[3], mac[4], mac[5]);
  if (prefs.getBytes("id_priv", robotPriv, sizeof(robotPriv)) != sizeof(robotPriv) ||
      prefs.getBytes("id_pub", robotPub, sizeof(robotPub)) != sizeof(robotPub)) {
    Serial.println("[id] first start: making this robot's key (a few seconds)...");
    if (!idMakeKey()) { Serial.println("[id] couldn't make a key"); return; }
    prefs.putBytes("id_priv", robotPriv, sizeof(robotPriv));
    prefs.putBytes("id_pub", robotPub, sizeof(robotPub));
  }
  size_t olen = 0;
  mbedtls_base64_encode((unsigned char*)robotPubB64, sizeof(robotPubB64) - 1, &olen, robotPub, sizeof(robotPub));
  robotPubB64[olen] = 0;
  Serial.printf("[id] serial %s\n", robotSerial);
}

// Signs text with this robot's key: writes the signature (base64) into out. Returns false on error.
bool identitySign(const char* text, char* out, size_t outLen) {
  uint8_t hash[32];
#if MBEDTLS_VERSION_NUMBER >= 0x03000000
  mbedtls_sha256((const unsigned char*)text, strlen(text), hash, 0);
#else
  mbedtls_sha256_ret((const unsigned char*)text, strlen(text), hash, 0);
#endif
  mbedtls_ecp_keypair kp;
  mbedtls_ecp_keypair_init(&kp);
  uint8_t sig[MBEDTLS_ECDSA_MAX_LEN];
  size_t slen = 0;
  bool ok = mbedtls_ecp_read_key(MBEDTLS_ECP_DP_SECP256R1, &kp, robotPriv, sizeof(robotPriv)) == 0;
#if MBEDTLS_VERSION_NUMBER >= 0x03000000
  ok = ok && mbedtls_ecdsa_write_signature(&kp, MBEDTLS_MD_SHA256, hash, sizeof(hash), sig, sizeof(sig), &slen,
                                           idRandom, nullptr) == 0;
#else
  ok = ok && mbedtls_ecdsa_write_signature(&kp, MBEDTLS_MD_SHA256, hash, sizeof(hash), sig, &slen,
                                           idRandom, nullptr) == 0;
#endif
  mbedtls_ecp_keypair_free(&kp);
  size_t olen = 0;
  ok = ok && mbedtls_base64_encode((unsigned char*)out, outLen - 1, &olen, sig, slen) == 0;
  if (ok) out[olen] = 0;
  return ok;
}
