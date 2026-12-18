# Notch: the final robot firmware

Board: **Waveshare ESP32-S3-Touch-AMOLED-1.75**, plus a **Seeed Grove Vision AI V2** camera and **two servos** (pan and tilt).

Everything the first Notch (`notch_voice`) did still works the same way with the same server:

- "Hey Notch", hands-free chats, hold BOOT to talk, meetings, recording wake-word clips
- signing in with its own key, setting up Wi-Fi from a phone or Bluetooth, the claim code on screen
- Notch's voice, the chime, the boot tune, the timer alarm, volume, mute, status

On top of that:

| Part | What it does |
|---|---|
| Face | Your studio face on the round AMOLED. Moods, animations and effects come from the studio JSON. The eyes follow whoever it is looking at, bounce while Notch talks and swell a little while you talk. They jiggle when the head moves or you move the robot, startle at a clap, and doze off after 2 minutes with nobody around. While it connects, small Wi-Fi arcs light up above the eyes. While it thinks, three little lights orbit above them. It has a mouth with each mood's own expression (smile, frown, "o", smirk, "hmm"...), and while it talks the mouth follows the words: wide open on "aa", wide and flat on "ee", small and round on "oo", closed between words. The listening face comes on only after it has finished talking. |
| Ears | Two mics with **echo cancellation**: you can say "Hey Notch" while it is talking and it stops and listens. It works out which side a voice or clap came from and turns that way. |
| Head | Pan and tilt servos. The eyes move first and the head follows with a soft, springy overshoot. It nods, shakes, wiggles and perks up, bobs while it talks, breathes, droops when sad or asleep, and looks around when bored. |
| Camera | Person detection on the Grove Vision AI V2. It notices when someone **sits down** and when they **leave**, and follows you in spells. It sends **photos** to the server on arrival, every ~30 min while you're there, and whenever the server asks. |
| Touch | Tap = boop. Hold = start talking. Stroke = petting (the eyes follow your finger). |
| Activities | 32 little scenes it acts out on its own, with pixel-art props: reading with a magnifier (then an idea bulb), juggling, playing ball, coffee, catching a fly, blowing bubbles, headphones, a video game (win or lose), counting sheep and stargazing (at night), solving a puzzle, a snack, watering a plant, painting, a magic trick, a sneeze, a phone call, a selfie, the weather changing, fishing, building blocks, a workout, meditating, dreaming of pizza, a present, an alarm clock, typing, a paper plane, guitar, a self check. They come from an activity pack (`server/life_pack.json`): the robot downloads the server's pack whenever it changes, so new ones need no reflashing. No SD card needed (~36 KB). |
| Dance on request | "Notch, dance!": it says it will, then listens for music for 45 s, counted from when it has finished talking. A song starts: it dances. None: it tells you no music was playing. While it waits, the Serial Monitor shows what its ears hear every 5 s. |
| Life | When nothing's going on, every 25-70 s it does something on its own (an activity ~60% of the time, or one of these): looks around, a curious tilt, stretches, hums a tune, sneezes, hiccups, daydreams, wiggles, blinks, peeks, dozes off when left alone. **Music playing → it dances** (head bobs on the beat, sways, eyes bounce, music notes). Someone sits down → a greeting; a face very close → "peekaboo"; you've sat there a long time → a check-in; you leave → it looks sad. Now and then it asks the server for **a line of its own** (a joke, a fun fact, "nice song!"): Haiku writes it, at most one every 20 min, never in quiet hours. No SD card needed. |

The robot only reports what it sees and hears. **The server decides what to do with it**: the morning brief when it's you, "here's what you missed" after you come back, "time to sleep" at night, noticing you look tired. The server doesn't handle these new messages yet (see "Talking to the server"). That's the software part, done next, without reflashing.

## 1. Flash it

1. Arduino IDE 2, **Boards Manager**: install *esp32 by Espressif* 3.x (tested to compile with 3.3.7).
2. **Library Manager**: install *GFX Library for Arduino* (1.6.4+) and *WebSockets* by Markus Sattler. Also add your Edge Impulse **notch_inferencing** library (the same one as before).
3. Copy `secrets.example.h` to `secrets.h` and set `SERVER_HOST`.
4. Open `notch/notch.ino`. In the **Tools** menu:
   - Board: **ESP32S3 Dev Module**
   - USB CDC On Boot: **Enabled**
   - Flash Size: **16MB (128Mb)**
   - PSRAM: **OPI PSRAM**
   - Partition Scheme: **16M Flash (3MB APP/9.9MB FATFS)**
5. Upload. If it won't start uploading: hold BOOT, tap RESET, then let go of BOOT.

The board gets its own new key and serial (`NTCH-xxxxxx`). It shows up on the Robots page as **waiting**. Mark it sold to your email, and add it in the app with the code on its screen (FACTORY.md).

> **Speaker:** the firmware switches the speaker amplifier on when there's sound. If your board's speaker connector is still damaged, type `amp off` in the Serial Monitor once (it's saved), or set `SPEAKER_AMP_DEFAULT 0` at the top of `audio.h`.

## 2. Wire it

The 8-pin header on the board, from pin 1: `VBUS  GND  3V3  GPIO44  GPIO43  GPIO17  GPIO18  GPIO16`

| From | To |
|---|---|
| Pan servo signal (left/right) | **GPIO 16** (header pin 8) |
| Tilt servo signal (up/down) | **GPIO 17** (header pin 6) |
| Servo + and - | A **separate 5 V supply** that can give 2 A or more. For example, a 5 V boost from the battery. Put a 470-1000 µF capacitor across it. **Join its GND to the board's GND.** Don't power servos from the board's 3V3. |
| Grove Vision AI V2: 3V3 / GND | Board 3V3 (pin 3) / GND (pin 2) |
| Grove Vision AI V2: TX and RX (XIAO-style pins) | GPIO 44 and GPIO 43 (pins 4 and 5). Either way round works: the firmware tries both. |
| Spare | GPIO 18 (pin 7) |

On the Grove Vision AI V2, flash a **person detection** model with SenseCraft AI first. "Person" should be class 0; if not, use `cam class <n>`.

## 3. First power-on checks (Serial Monitor, 115200, Enter after each)

1. **`audio test`** prints the level of the 4 mic-chip slots: 3 s of quiet (clap!), then 3 s of a soft tone.
   - The two slots that jump when you clap are the mics. The slot that jumps with the tone is the speaker copy used for echo cancellation.
   - The expected layout is mic A = 0, speaker copy = 1, mic B = 2. If yours differs, use `slots <micA> <micB> <ref>`.
   - If the speaker copy sounds distorted or the mics are too quiet or loud, adjust with `refgain` and `gain`.
   - While Notch talks, `audio` shows how long echo cancellation takes per 32 ms block. If the average gets near 32 ms, use `aec 1` (one mic).
   - Say "Hey Notch" while Notch is talking: it should stop and listen. If it cuts itself off when nobody spoke, use `bargein off`.
2. **`dir`**: clap on your right, then type `dir`. The answer is in degrees, where 90 = in front. Clapping on your right should give more than 90.
   - If it gives less than 90, type `flip`.
   - Measure the distance between the two mic holes and type `spacing <mm>`. That makes the direction more accurate.
   All directions use one rule: **+ = towards YOUR right (as you face Notch) and up**, the way the eyes move on the screen.
3. **`servo`**, then `look 30 0`, `look -30 0`, `look 0 15`:
   - `look 30 0` must turn the head towards your right, and `look 0 15` must tilt it up. If not: `servo flip pan` or `servo flip tilt`.
   - Not straight ahead at rest: `servo center <pan> <tilt>` (servo degrees, usually around 90).
   - Hits the case: `servo range <pan> <tilt>` (how far each way).
4. **`cam`** should say *found*. Sit in front of it, and `cam show` prints what it sees.
   - Move to your right: the printed yaw should go up (+) and the eyes should follow you. If they don't: `cam flip x` (or `cam flip y` for up/down).
   - If the camera is on the base rather than the moving head: `cam head off`.
5. **`touch`**, then touch the screen: it prints the points.
6. **`status`** gives the whole picture: fps, memory, camera, servos.

All of these are saved, so you only do them once per robot.

## 4. Serial Monitor commands

Type `help` for the full list.

**Talking**

- Modes: `c` command (hold BOOT), `h` hands-free, `m` meeting, `w` wake clips, `n` background clips
- `k` turns the wake word on/off, `d` shows wake scores, `u` mutes, `+` / `-` changes volume, `r` forgets Wi-Fi

**Audio**

- `audio`, `audio test`, `amp on|off`
- `aec on|off`: echo cancellation on/off. `aec 1|2`: run it on one mic or both.
- `gain 0-14`, `refgain 0-14`, `refinput 1-4`, `slots a b r`
- `spacing <mm>`, `flip`, `dir`
- `duplex on|off`: send the echo-cancelled mic while Notch talks, instead of silence
- `bargein on|off`: whether "Hey Notch" can cut Notch off
- `talkover on|off`: in a hands-free chat, just talking over Notch stops it and it listens (default on)
- `talkover show`: while Notch talks, print the mic level, the speaker copy, its leftover echo and how much louder you are
- `talkover db <n>`: how much louder than its leftover echo your voice must be (default 10; higher = harder to trigger)

**Life**

- `life` (what it's doing, and the list), `life on|off`, `life sounds on|off` (hum, sneeze, hiccups)
- `life every <min s> <max s>` (how often it does something on its own, default 25-70)
- `life talk <min>` (how often it asks for a line of its own, default 30; 0 = never), `life do talk` (ask now)
- `life do <name>`: do one now (e.g. `life do sneeze`, `life do hum`)
- `music show`: what the music detector hears every 0.5 s: how much of it is sound, beat strength and tempo, whether the tempo held, quiet dips (talking), and how spiky the hits are (a fan or AC is smooth). Music = sound > 75%, beat > 0.18, same tempo 3 of the last 5 looks, dips < 20%, spiky > 6 and hits > 5.5, three times in a row (twice after "dance")
- `act` (list the activities and where the pack came from), `act <name>` (play one now, e.g. `act juggle`), `act stop`, `act reload`
- `dance`: listen for music for 30 s and dance ("Notch, dance" does this for 45 s)
- `marks on|off`: the studio's shock ring, "!" and "?" on moods and animations (off by default)

**Making activities:** edit `server/life_pack.json` (or put your own in the server's `data/life_pack.json`). Each one is
a timeline of steps: `mood`, `anim`, `fx`, `gesture`, `look`, `sound` (pop, ding, boing, page, whoosh, tick, click, beep,
beeps, zap, snore, chomp, slurp, whistle, splash, ring, tada, buzz, clap, drum, bubble, sparkle, aww, yay, oops, shutter,
ahh, choo, hiccup, om, hum, or `file:/sounds/x.wav` in the robot's flash), `say` (asks the server for a line about it),
and props: `show` / `img` / `move` / `bob` / `hide` / `track` (the eyes and head follow it). Props are pixel art: rows of
characters plus a palette (see the file). `server/life_pack_make.py` is how the 32 were made; after changing the pack run
`python3 firmware/notch/make_default_life.py` to update the copy built into the firmware.

**Face**

- `list`, `mood <name>`, `anim <name>`, `fx <name>`, `boop`, `sleep`
- `doze <s>`: how long alone before it falls asleep
- `brightness`, `face stats`, `send dma|fast|slow`, `sync on|off`
- `mouth always|talking|off`: the mouth (default: always, with each mood's expression; `talking` = only while it talks; saved)
- `test wifi` / `test think` / `test off`: show the connecting or thinking animation now, to see it
- Feel of the jiggle: `wobble`, `jelly`, `tilt`, `bounce`, `hz`, `reach`, `stretch`, `feel`, `kick`
- Motion sensor: `imu show|hide|flipx|flipy|swap`
- `face reset` goes back to the built-in face. Paste a studio JSON to load your own.

**Head**

- `servo`, `servo on|off`, `servo center`, `servo range`, `servo flip pan|tilt`
- `servo hold on|off`: keep the servos powered when still
- `servo spring <hz> <damping>`: lower damping = more bounce
- `servo speed`, `servo eyes <px/deg>`
- `look <yaw> <pitch>`, `nod`, `shake`, `wiggle`, `perk`, `lookaround`

**Camera**

- `cam`, `cam on|off`, `cam photo`, `cam show`
- `cam fov`, `cam flip x|y`, `cam score`, `cam class`
- `cam away <s>`: nobody seen this long = left (default 90)
- `cam arrive <ms>`: seen this long = sat down (default 2500)
- `cam checkin <min>`: a photo every ~N minutes while you're there; 0 = never (default 30)
- `cam follow off|spells|always`
- `cam head on|off`
- `cam res 240|480|640`: photo size; bigger is clearer but slower
- `cam AT+...`: send any command straight to the module

## 5. Talking to the server

An older server ignores everything new, so this firmware works with today's server as it is.

**Robot → server (new)**

| Message | When |
|---|---|
| `{"type":"presence","state":"arrived","away_s":3600}` | Someone sat down and stayed about 2.5 s. `away_s` is how long nobody was there; -1 = first time since start-up. |
| `{"type":"presence","state":"left","stayed_s":1800}` | Nobody seen for `away_s` (90 s). |
| `{"type":"photo","reason":"arrived\|checkin\|asked","id":"...","mime":"image/jpeg","w":240,"h":240,"present":true,"data":"<base64>"}` | A photo is taken. `id` echoes a `photo_request`. While muted, no photos are sent. |
| `{"type":"photo","id":"...","error":"no camera\|muted\|busy\|offline\|no picture\|too big"}` | A photo it couldn't take or send. Every `photo_request` gets exactly one answer. Ids may only use letters, digits, `-` and `_`. |
| `{"type":"event","what":"petted\|picked_up\|shaken"}` | Touch / motion sensor |
| `{"type":"muse","why":"idle\|sitting_long\|music\|asked","present":true,"music":false,"present_min":40}` | It's idle: the server may answer with a line of its own (MUSE / MUSE_MIN_GAP_MIN in .env) |
| `{"type":"dance_result","result":"dancing\|no_music"}` | After a `dance` request: it heard a song, or none came (then Notch says so) |
| `wake` gains `"doa"` and `"barge_in"` | Direction of "Hey Notch" (90 = in front, -1 = unclear), and whether it cut Notch off |
| `start` from touch-and-hold has no `wake` field | It's a plain hands-free chat. After "Hey Notch" said over Notch's own voice it's `"wake":true,"preroll":false` (no audio from before the beep). |
| `status` gains `hw`, `psram`, `battery`, `charging`, `usb`, `camera`, `present`, `servos`, `touch`, `face_fps`, `cam_fps` | Every 30 s |
| `auth` gains `"hw":"amoled-1.75"` and `"caps":[...]` | Sign-in |

**Server → robot (new)**

| Message | Does |
|---|---|
| `{"type":"face","mood":"love","anim":"Happy hop","fx":"hearts","ms":4000}` | Any studio mood, animation or effect, or one of the server's emotion names |
| `{"type":"look","yaw":-20,"pitch":5,"ms":3000}` or `{"type":"look","at":"person"\|"center"}` | Look somewhere (degrees, + = towards the viewer's right / up) |
| `{"type":"gesture","name":"nod\|shake\|wiggle\|perk\|lookaround"}` | Head gesture |
| `{"type":"photo_request","id":"abc"}` | Take a photo now: the answer is a `photo` with that id |
| `{"type":"sleep"}` / `{"type":"wake_up"}` | Doze off / wake up |
| `{"type":"dance","wait_s":45}` | Listen for music this long (from when Notch has finished talking) and dance to it (the server's `dance` tool) |
| `{"type":"activity","name":"juggle"}` | Play an activity now |
| `{"type":"life_pack","hash":"..."}` | The server's activity pack (sent on sign-in): downloaded from `/robot/life.json` when it changed |
| `device_config` gains `duplex`, `barge_in`, `talk_over`, `camera`, `servos`, `checkin_min`, `away_s`, `follow` (`off\|spells\|always`), `brightness`, `life`, `life_sounds`, `muse_min` | Settings from the website |

**For the software part:** the server should handle `presence` and `photo`:

- Recognise the owner on the server (the photo, not the robot).
- On "arrived" in the morning: the daily brief.
- On "arrived" after a goodbye: "here's what you missed".
- At night: suggest sleep.
- On "checkin": read the mood and adjust (`face` / `look` / what it says).

The robot already does the rest.

## How it's built

| File | What's in it |
|---|---|
| `notch.ino` | Main loop: server messages, modes, wake word, buttons, the "senses" (presence, sounds, touch, motion) |
| `audio.h` | ES8311 + ES7210 on one TDM bus, mic task (echo cancellation esp_aec, mixing, levels, startle/voice detection), speaker queue (40 s, any rate → 16 kHz), sound direction (esp_doa), chime / tunes |
| `screen.h` | The studio face engine drawn in its own task (strips + DMA, synced to the panel), a command queue, text screens for set-up |
| `motion.h` | Servos and gaze: attention sources, head spring, gestures, eyes-lead-head |
| `vision.h` | Grove Vision AI V2 over UART (AT protocol): person tracking, presence, photos |
| `touch.h` | CST9217 touch: tap / hold / stroke |
| `board.h` | Pins, I2C helpers, battery (AXP2101, read only) |
| Copied from `notch_voice` | `wake.h` (preroll moved to PSRAM), `wifi_keep.h`, `wifi_setup.h`, `ble_setup.h`, `identity.h`, `cloud_ca.h`. Keep them in step if you change them there. |
| Copied from `notch_face` | `face_engine.h` and `imu_wobble.h` (plus small robot hooks: gaze, talk/listen, doze time, servo-aware motion events), `face_json.h`, `default_face.h` |

Tasks: core 1 has the mics (highest priority), speaker, head, face and the main loop. Core 0 has the screen sender, wake word, camera, touch, motion sensor and Wi-Fi. Big buffers (speaker queue, mic history, photos, preroll) are in PSRAM.
