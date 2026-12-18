# Notch face (ESP32-S3-Touch-AMOLED-1.75)

Plays the moods and animations from the Notch face studio on the Waveshare 1.75" round AMOLED board:
the fluid eyes, idle blinking and glancing, random antics, sleepiness, effects.

## Flash it
1. Arduino IDE 2 -> Boards Manager -> **esp32 by Espressif** (3.x).
2. Library Manager -> **GFX Library for Arduino** (Moon On Our Nation), 1.6.4 or newer.
3. Open `notch_face/notch_face.ino`. Tools menu:
   - Board: **ESP32S3 Dev Module**
   - USB CDC On Boot: **Enabled**
   - Flash Size: **16MB (128Mb)**
   - PSRAM: **OPI PSRAM**
   - Partition Scheme: **16M Flash (3MB APP/9.9MB FATFS)**
4. Plug the board in with USB-C, pick its port, Upload. (If upload won't start: hold BOOT, tap RESET, release BOOT.)
5. Serial Monitor at 115200: type `list`, then e.g. `mood happy`, `anim Print finished!`, `fx hearts`.

BOOT button = boop (5 quick taps = dizzy). Left alone for 45 s it yawns and falls asleep; a press wakes it.

## Use your own designs from the studio
Studio -> Export / import -> download or copy the JSON, then either:
- save it as **notch_face.json** on a microSD card, put it in the board, reboot; or
- paste it into the Serial Monitor input and press Enter (use "Copy one line" in the studio). It's saved on the board.

`reset` in the Serial Monitor goes back to the built-in face.

## Notes
- Only the area around the eyes is redrawn each frame, so it runs smoothly; the fps is printed every 10 s.
  For even smoother motion try `QSPI_HZ 80000000` in the .ino.
- Touch, mouth shapes and neon pixel mode aren't on the robot yet (the studio's default face uses none of them).
- `face_engine.h` is the same engine as the studio; Notch's main firmware will use it to show the server's moods.
