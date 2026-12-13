# Notch design system (desktop app, phone app, website)

**Feel:** calm, quiet, premium. Like the Claude app or Wispr Flow: you open it and you're talking to Notch. Almost
monochrome warm neutrals; colour only for meaning. Everything else (tools, devices, settings) is one tap away but
never in the way. Generous space, few borders, no gradients, no heavy shadows, no emoji in the UI.

## Colour tokens

| token | light | dark | use |
|---|---|---|---|
| `bg` | `#FAF9F7` | `#141413` | window / screen |
| `surface` | `#FFFFFF` | `#1C1C1B` | cards, composer, sheets |
| `surface2` | `#F2F0EC` | `#262624` | your message bubble, chips, inputs, hover |
| `line` | `#E7E4DE` | `#2F2E2B` | hairlines (1 px), dividers |
| `ink` | `#1A1A19` | `#ECEAE4` | main text, primary button background |
| `ink2` | `#6B6862` | `#A3A09A` | secondary text |
| `ink3` | `#A19D95` | `#6E6B66` | hints, timestamps, tool rows |
| `onInk` | `#FAF9F7` | `#141413` | text on primary buttons |
| `accent` | `#C96442` | `#D97757` | Notch's mark, focus ring, rare highlights only |
| `ok` | `#3F8F5F` | `#5BB07A` | connected dot, done ticks |
| `warn` | `#B7791F` | `#D9A443` | waiting / asking |
| `danger` | `#C2453A` | `#E06C5F` | errors, destructive |

Follow the system light/dark setting; let people override (System / Light / Dark).

## Type

- UI: the system font (SF Pro on Apple, Segoe UI Variable on Windows). Body 15 px desktop / 16 pt phone, line height 1.5.
- Greeting / big titles: a serif (`New York` on Apple via `ui-serif`, then `Iowan Old Style`, `Georgia`), regular weight,
  28–32 px, slight negative tracking. Only for the greeting and page titles.
- Small: 13 px; tiny labels 11–12 px. Never all-caps headings except 11 px section labels with +0.06em tracking.

## Shape, space, motion

Spacing 4 / 8 / 12 / 16 / 24 / 32. Radius: 10 (buttons, inputs), 18 (bubbles), 24 (composer), 20 (sheets).
Motion 150–220 ms ease-out, opacity + 4–8 px translate; no bounce. Icons: 1.6–1.8 px stroke line icons, 18–20 px.

## The Notch mark

A dark rounded rectangle (radius ~28% of width) with two light vertical pill "eyes" (the robot's face). Colours:
`#17171A` body, `#F6F3EA` eyes in both themes. Eyes blink occasionally; closed (thin line) when not connected.

## Screens

**Chat (home, opens first).**
- Top bar, minimal: mark (24 px) + "Notch" + a 6 px status dot (ok = connected, warn = connecting, danger = offline).
  Right: two icon buttons, "Activity & devices" and "Settings". Nothing else.
- Empty state: centred mark (44 px), serif greeting "Good evening, Anurag", one line of ink2 ("Ask anything, or tell me
  what to do on your computer."), 3–4 suggestion chips (surface2, ink2, radius 999).
- Your messages: right-aligned bubble, `surface2`, ink, radius 18, max 80% width.
- Notch's replies: plain text on the background, no bubble, left-aligned, full width (like Claude).
- Steps Notch takes (tool calls): one quiet row each in ink3 13 px with a small status glyph (spinner / tick / cross),
  e.g. "Opened Autodesk Fusion". Tap/click expands the details. Group consecutive rows.
- "Notch wants to…" approval: a card (`surface`, 1 px `line`, radius 14) with the request and two buttons:
  "Not now" (quiet) and "Allow" (primary: `ink` background, `onInk` text).
- Thinking: three small ink3 dots pulsing, or "Working…" with the current step.
- Composer: pinned bottom, `surface`, 1 px `line`, radius 24, placeholder "Message Notch". Phone: mic button (hold
  to talk or tap to start/stop) that turns into a send arrow when there is text. Send button: circle, `ink` background.

**Activity & devices (sheet / side panel):** the robot (online/offline), paired computers and phones, the live activity
feed, second-brain jobs, quick actions (routines).

**Settings:** grouped list (iOS-style inset groups / desktop cards): Connection & pairing, Appearance, Voice,
What Notch can do, Second brain, …, About. Destructive actions (Unpair) at the bottom in `danger`.

## Words

Short and plain: "Paired", "Not now", "Allow", "Couldn't reach Notch". Say what happened, not how.
