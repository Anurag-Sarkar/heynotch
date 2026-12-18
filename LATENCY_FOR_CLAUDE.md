# Notch: make replies faster (for Claude Code on the Windows server)

Rules as before: never show or commit `.env`, `data/` or `secrets.h`; commit but never push; ask before installing software.

## What we measured (10 chats, 18 Dec, 22:58-23:09; times from the moment he stopped talking)

| Step | Median | Notes |
|---|---|---|
| Text ready (Soniox end of turn) | 0.74 s | steady, Soniox's minimum |
| Brain to first sentence (Haiku) | 1.23 s | **bimodal**: about half the turns 0.95 s, the rest 1.5-2.2 s, even with no tools |
| Voice (Fish Audio, first sentence) | 0.30 s | 1.0 s on the first reply of a session (cold connection) |
| First sound | 2.53 s | fast turns ~2.0 s, slow turns ~3.0-3.4 s |

## Likely cause of the slow brain turns: prompt-cache misses

Anthropic caches the request prefix in the order **tools -> system -> messages**, up to the `cache_control` mark.
`brain.system_prompt()` marks the fixed instructions, but **the tools array comes before them**, and it is not stable:

- `brain.tools(app_tools)` includes the app tools chosen by `tool_picker` for this turn (usage-scored), so the set can
  change from turn to turn.
- `desktop_bridge` receives a `tools` message from the Mac app every ~20 s (`activity.log`: "tool list updated (76 tools)")
  and calls `set_tools` each time, even when nothing changed. Check whether the order or content of the tool definitions
  actually changes.

Any byte that changes in the tools array invalidates the cache for the tools AND the fixed system prompt, so Haiku
re-reads ~30k tokens (the keep-warm log shows the good case: `in 30,149 (28,250 cached)`).

## 1. Prove it first (cheap)

For every reply, log `usage.cache_read_input_tokens`, `usage.cache_creation_input_tokens` and `usage.input_tokens`
next to the time to first token. Expect: fast turns have ~28k cached, slow turns ~0 cached (or a large cache creation).
Show Anurag the table after a few chats before going further.

## 2. Make the tools prefix stable (main fix)

- Build the tools list in a **deterministic order** (sort by name) and keep the same set for the session. If the picker must
  change the set, change it rarely (e.g. at most every 30-60 min, or only when he asks for an app that isn't loaded), not
  per turn.
- In `desktop_bridge`, only replace a computer's tools when the content really changed (compare a hash of the sorted
  definitions). Log "tool list updated" only on a real change.
- Add `"cache_control": {"type": "ephemeral"}` to the **last tool** so the tools are cached even when the system text
  changes. Keep the cache mark on the fixed system block too.
- Make sure nothing that changes per turn (time, memory, connected-app status) is inside the tools or the fixed block. It is
  already in the uncached `changing` block; keep it there.
- Keep-warm must send exactly the same tools + fixed system as a real turn, or it warms the wrong prefix.

Expected: brain to first sentence a steady ~0.95 s, so replies ~2.0 s instead of 2.0-3.4 s.

## 3. Start the voice sooner (smaller wins)

- **First clause:** send the first chunk to Fish Audio at the first `,` `;` `:` or after ~6 words, instead of waiting for a
  full sentence. Make sure it still sounds natural (no cut mid-word). Expected: 0.2-0.5 s.
- **Warm Fish Audio on wake:** open (or ping) the TTS connection when "Hey Notch" is heard, so the first reply of a session
  isn't 1.0 s. Expected: 0.7 s on first replies.
- **Optional, test carefully:** start Haiku on Soniox's partial transcript as soon as it looks final, and cancel if he keeps
  talking. Expected 0.3-0.4 s. Only keep it if it never answers a half-finished sentence.

## Done means

The timing table for 10 chats shows: cache read ~28k on every turn, brain to first sentence <= 1.0 s on every turn without
tools, median first sound <= 2.0 s. Commit with a clear message; don't push.
