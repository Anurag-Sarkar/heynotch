# Notch robots: factory, selling and setup

How a robot goes from your desk to a buyer, and what keeps it safe.

## How a robot proves who it is

- On its **first start** the robot makes its own key pair (ECDSA P-256) with the chip's hardware random generator,
  and keeps it in flash (`identity.h`). The private key never leaves the robot.
- Its **serial** is `NTCH-` + the last 3 bytes of the chip's MAC address, for example `NTCH-1A2B3C`.
- It connects to `wss://SERVER_HOST/robot`. The server sends a random challenge, and the robot signs
  `<challenge>:<serial>` with its key. The server keeps only the **public** key, so nothing on the server, in the
  firmware or on the network lets anyone pretend to be that robot.
- A board with the same serial but a different key (a clone) is refused, and so is a bad signature.
- You can **block** a robot on the admin page; it can't come back until unblocked.

## Making a robot (per unit)

1. Flash the firmware with `secrets.h` containing only `SERVER_HOST` (leave `WIFI_SSID` and `WIFI_PASS` as `""`).
2. Turn it on. With no Wi-Fi it opens the setup network `Notch-XXXXXX`. Join it from a phone, enter your
   workshop Wi-Fi, and let it connect once.
3. It appears on the server's **Robots** page (`https://<your server>/robots`, admin PIN) as **waiting**.
4. When it's sold, type the buyer's email and click **Mark sold**.
5. Before shipping: Serial Monitor `r` + Enter forgets your workshop Wi-Fi, so the buyer starts with Wi-Fi setup.

Erasing the whole flash makes a **new** key. The server then sees an unknown robot with the same serial and refuses it
as a clone. Click **Forget** on the Robots page first, then it shows up as waiting again.

### Protect the key on units you sell (do this on production boards only)

Without these, someone with the board and a USB cable could read the key out of flash and pretend to be **that one
robot** (only that one, and you can block it). These two ESP32-S3 features stop that:

- **Flash encryption**: the flash contents (including the key) are encrypted with a key burned into the chip.
- **Secure Boot v2**: the chip runs only firmware signed with your signing key, so modified firmware can't use the
  robot's key.

> **These burn eFuses: they can't be undone.** A mistake can leave a board that only accepts your signed firmware,
> or none at all. Practise on a spare board first, keep the signing key safe and backed up, and don't do it on your
> only development board.

The usual route is an ESP-IDF build of the firmware (Arduino as an ESP-IDF component), with
`CONFIG_SECURE_BOOT_V2_ENABLED`, `CONFIG_SECURE_FLASH_ENC_ENABLED` and the "Release" flash-encryption mode set in
`menuconfig`. See Espressif's guides for the ESP32-S3: "Secure Boot v2" and "Flash Encryption".

## What the buyer does

1. Turns the robot on. The screen shows **Wi-Fi setup: join Notch-XXXXXX**.
2. Joins that network from their phone. The setup page opens by itself (or go to `http://192.168.4.1`). They pick
   their home Wi-Fi, type the password, and tap **Save**. The robot restarts and joins it.
3. The screen shows **Add me in the app** and a 6-digit code (a new one every 15 minutes).
4. In the Notch app: **Create an account** with the email they bought with. Then **Settings > Add your Notch**, and type
   the code. The robot can only be added by the account with that email, and only with the code from its screen.
5. **Settings > Add a computer** shows a code. In Notch Desktop on their computer: **Settings > Phone & pairing >
   Connect**, then type it.

The robot moved or the Wi-Fi changed? If it can't join for a minute at start-up, it opens the setup network again.

## Today's limit

This server runs **one** Notch brain (memory, chats, settings): the owner's, the first account made on it. Other
accounts can sign in, add robots and computers, but their devices aren't let into Notch until each account gets its
own brain. Nobody ever sees the owner's things. Per-account brains are the next step before selling to a second
customer.
