"""
Settings you can change while Notch runs (from the control website, or by voice for voice/volume).
Saved in data/settings.json and applied at startup, on top of .env.
"""

import json

import config

FILE = "settings.json"            # inside data/

# key in settings.json -> (attribute in config, type, label shown on the website, choices or None)
FIELDS = {
    "personality":    ("PERSONALITY", str,     "Personality", ["friendly", "playful", "sarcastic", "roast", "calm",
                                                                 "seductive", "professional", "custom"]),
    "personality_custom": ("PERSONALITY_CUSTOM", str, "Custom personality (used when Personality = custom)", None),
    "welcome_after_bye_min": ("WELCOME_AFTER_BYE_MIN", float, "Said bye: count as away only after (min)", None),
    "welcome_back_hours": ("WELCOME_BACK_HOURS", float, "No bye: welcome back after this long silent (h, 0 = off)", None),
    "brief_time":     ("BRIEF_TIME", str,      "Morning brief from (HH:MM, empty = off)", None),
    "recap_time":     ("RECAP_TIME", str,      "Evening recap at (HH:MM, empty = off)", None),
    "timer_alarm":    ("TIMER_ALARM", bool,    "Timers keep chiming until stopped (tap the button or say Hey Notch)", None),
    "reminder_alarm": ("REMINDER_ALARM", bool, "Reminders keep chiming too", None),
    "flavor":         ("FLAVOR", bool,         "Reminders / timers / updates worded in that personality (Haiku)", None),
    "tts_provider":   ("TTS_PROVIDER", str,    "Voice service", ["inworld", "fish", "none"]),
    "voice":          ("INWORLD_VOICE", str,   "Voice (Inworld)", None),
    "fish_voice":     ("FISH_VOICE", str,      "Fish voice model ID - paste the voice's fish.audio link or its ID", None),
    "fish_model_custom": ("FISH_MODEL_CUSTOM", str, "Fish TTS model, typed (overrides the list, e.g. a new model name)", None),
    "fish_model":     ("FISH_TTS_MODEL", str,  "Fish model", ["s2.1-pro-free", "s3-pro", "s2.1-pro", "s2-pro", "drama-3"]),
    "fish_latency":   ("FISH_LATENCY", str,    "Fish speed (low = fastest, paid models only)", ["low", "balanced", "normal"]),
    "fish_prebuffer_ms": ("FISH_PREBUFFER_MS", int, "Fish: audio held before playing (ms, stops choppy voice)", None),
    "volume_db":      ("TTS_GAIN_DB", float,   "Loudness boost (dB)", None),
    "speed":          ("TTS_SPEED", float,     "Speaking speed (1.0 = normal)", None),
    "voice_model":    ("INWORLD_MODEL", str,   "Voice model", ["inworld-tts-2", "inworld-tts-2-flash"]),
    "expressive":     ("EXPRESSIVE", bool,     "Emotion cues in the voice ([excited], [laughing]...)", None),
    "temperature":    ("TTS_TEMPERATURE", float, "Playfulness of the flash voice (1 = calm, 2 = wild)", None),
    "reply_language": ("REPLY_LANGUAGE", str,  "Reply language", ["english", "match"]),
    "stt_provider":   ("STT_PROVIDER", str,    "Speech-to-text service", ["soniox", "fish"]),
    "stt_mode":       ("STT_MODE", str,        "Hindi written as", ["translit", "transcribe"]),
    "stt_stream":     ("STT_STREAM", bool,     "Live speech-to-text while you talk (faster after long sentences)", None),
    "speaker_filter": ("SPEAKER_FILTER", bool, "Only hear the person who said \"Hey Notch\" (drop other voices)", None),
    "stt_end_delay_ms": ("STT_END_DELAY_MS", int, "Longest wait after your last word (ms)", None),
    "stt_end_sensitivity": ("STT_END_SENSITIVITY", float, "End of sentence: -1 waits through pauses ... 1 answers sooner", None),
    "hpf_hz":         ("HPF_HZ", float,        "Cut rumble below (Hz)", None),
    "lpf_hz":         ("LPF_HZ", float,        "Cut hiss above (Hz, 0 = off)", None),
    "gate":           ("GATE", float,          "Silence quiet parts (0-0.2, 0 = off)", None),
    "dereverb":       ("DEREVERB", str,        "Remove room echo", ["light", "strong", "off"]),
    "level_target_db": ("LEVEL_TARGET_DB", float, "Cleaned voice loudness (dBFS, -14 = loud, -20 = old)", None),
    "clarity_db":     ("CLARITY_DB", float,    "Consonant boost before speech-to-text (dB)", None),
    "noise_suppress": ("NOISE_SUPPRESS", str,  "Noise suppression", ["rnnoise", "deepfilter", "off"]),
    "noise_keep":     ("NOISE_KEEP", float,    "Original sound kept after denoising (0-0.5)", None),
    "vocab":          ("VOCAB", str,           "Words it often mishears", None),
    "web_search":     ("WEB_SEARCH", bool,     "Web search", None),
    "effort":         ("EFFORT", str,          "How hard Haiku thinks (low = fastest)", ["low", "medium", "high"]),
    "live_first_s":   ("LIVE_FIRST_S", float,  "After 'Hey Notch', wait this long for you (s)", None),
    "follow_level_db": ("FOLLOW_LEVEL_DB", float, "Ignore follow-ups this much quieter than you (dB, TV filter, 0 = off)", None),
    "live_idle_s":    ("LIVE_IDLE_S", float,   "After an answer, keep listening for (s) - only your voice keeps it open", None),
    "live_question_s": ("LIVE_QUESTION_S", float, "After Notch asks you something, keep listening for (s)", None),
    "early_stt":      ("EARLY_STT", bool,      "Start speech-to-text during your pause (faster)", None),
    "voice_id":       ("VOICE_ID", str,        "Answer only my voice (enrol on the Voice ID tab)", ["all", "followups", "off"]),
    "voice_id_threshold": ("VOICE_ID_THRESHOLD", float, "How sure it must be it's you (0.3 lenient - 0.6 strict)", None),
    "voice_id_stream": ("VOICE_ID_STREAM", bool, "Stop listening when someone else takes over mid-sentence", None),
    "voice_id_auto":  ("VOICE_ID_AUTO", bool,  "Keep learning my voice (check the samples on the Voice ID tab)", None),
    "voice_id_auto_best": ("VOICE_ID_AUTO_BEST", float, "Learn straight away when this sure (best)", None),
    "voice_id_auto_medium": ("VOICE_ID_AUTO_MEDIUM", float, "Save for me to check when this sure (medium)", None),
    "turn_max_s":     ("TURN_MAX_S", float,    "Longest single sentence (s)", None),
    "follow_ups":     ("FOLLOW_UPS", bool,     "Follow-ups without \"Hey Notch\" (turn OFF in a busy room)", None),
    "live_end_ms":    ("LIVE_END_MS", int,     "Pause that ends your sentence (ms)", None),
    "join_within_s":  ("JOIN_WITHIN_S", float, "Pause mid-sentence: join pieces said within (s)", None),
    "ack_quiet":      ("ACK_QUIET", bool,      "Stay quiet on \"okay / got it / thanks\" (chat ends)", None),
    "follow_max_s":   ("FOLLOW_MAX_S", float,  "Non-stop talking after an answer = TV, end chat after (s)", None),
    "keep_warm":      ("KEEP_WARM", bool,      "Keep Haiku warm while you use Notch (faster first answer)", None),
    "wake_threshold": ("WAKE_THRESHOLD", float, "How sure the chip must be (0.5-0.99, higher = fewer false wakes)", None),
    "wake_hits":      ("WAKE_HITS", int,       "Checks in a row that must pass (1-5)", None),
    "wake_sure":      ("WAKE_SURE", float,     "This sure = wake instantly (0.9-1.0)", None),
    "wake_min_db":    ("WAKE_MIN_DB", float,   "Ignore wakes quieter than (dB, -99 = off; see the Wake tab)", None),
    "wake_preroll":   ("WAKE_PREROLL", bool,   "Also keep what you said before the beep (talk in one go)", None),
    "chime":          ("WAKE_CHIME", bool,     "Beep when it hears \"Hey Notch\"", None),
    "echo_tail_ms":   ("ECHO_TAIL_MS", int,    "Mic stays deaf after Notch talks (ms, room echo)", None),
    "wake_check":     ("WAKE_CHECK", bool,     "Double-check the wake word with the trained model (needs 'keep what you said before the beep')", None),
    "wake_check_threshold": ("WAKE_CHECK_THRESHOLD", float, "Double-check strictness (0 = trainer's pick, 0.3 lenient - 0.9 strict)", None),
    "wake_verify":    ("WAKE_VERIFY", bool,    "Server double-checks \"Hey Notch\" is in the words", None),
    "farm_watch":     ("FARM_WATCH", bool,     "Announce print farm events", None),
    "whatsapp_alerts": ("WHATSAPP_ALERTS", bool, "WhatsApp direct messages show up as alerts in the apps", None),
    "robot_muted":    ("ROBOT_MUTED", bool,    "Robot microphone off (it doesn't listen at all)", None),
    "farm_say_done":  ("FARM_SAY_DONE", bool,  "...when a print finishes", None),
    "farm_say_errors": ("FARM_SAY_ERRORS", bool, "...when a printer has an error", None),
    "farm_say_offline": ("FARM_SAY_OFFLINE", bool, "...when a printer goes offline", None),
    "farm_poll_s":    ("FARM_POLL_S", float,   "Check the farm every (s)", None),
    "farm_quiet":     ("FARM_QUIET", str,      "Quiet hours, e.g. 23-8 (empty = always)", None),
    "farm_gather_s":  ("FARM_GATHER_S", float, "After a print finishes, wait for others to finish too (s)", None),
    "farm_done_gap_s": ("FARM_DONE_GAP_S", float, "At most one \"prints finished\" announcement every (s)", None),
    "farm_many":      ("FARM_MANY", int,       "More printers than this: say \"a lot of printers\" instead of names", None),
}
# how the website groups them (in this order)
GROUPS = {
    "Voice ID": ["voice_id", "voice_id_threshold", "voice_id_stream", "voice_id_auto", "voice_id_auto_best", "voice_id_auto_medium"],
    "Conversation": ["early_stt", "follow_ups", "turn_max_s", "live_first_s", "live_idle_s", "live_question_s", "live_end_ms", "join_within_s", "ack_quiet",
                     "follow_level_db", "follow_max_s"],
    "Wake word (on the chip)": ["wake_threshold", "wake_hits", "wake_sure", "wake_min_db", "wake_preroll", "chime",
                                "echo_tail_ms", "wake_check", "wake_check_threshold", "wake_verify"],
    "Personality": ["personality", "personality_custom", "flavor", "expressive"],
    "Timers & reminders": ["timer_alarm", "reminder_alarm"],
    "Welcome & briefs": ["welcome_after_bye_min", "welcome_back_hours", "brief_time", "recap_time"],
    "Brain": ["effort", "web_search", "keep_warm", "reply_language", "vocab"],
    "Voice": ["tts_provider", "voice", "fish_voice", "fish_model", "fish_model_custom", "fish_latency", "fish_prebuffer_ms", "voice_model", "speed", "volume_db", "temperature"],
    "Print farm announcements": ["farm_watch", "farm_say_done", "farm_say_errors", "farm_say_offline", "farm_poll_s", "farm_gather_s", "farm_done_gap_s", "farm_many",
                                 "farm_quiet"],
    "Hearing you": ["stt_provider", "stt_mode", "stt_stream", "speaker_filter", "stt_end_delay_ms", "stt_end_sensitivity", "noise_suppress", "noise_keep", "dereverb", "clarity_db", "level_target_db",
                    "hpf_hz", "lpf_hz", "gate"],
}
LIMITS = {"volume_db": (-12, 15), "speed": (0.5, 1.5), "live_first_s": (1, 15), "live_idle_s": (0, 30),
          "live_end_ms": (300, 2000), "noise_keep": (0, 0.5), "clarity_db": (0, 12), "temperature": (0.5, 2.0), "hpf_hz": (0, 400), "lpf_hz": (0, 8000), "gate": (0, 0.2),
          "join_within_s": (0, 10), "follow_max_s": (3, 60), "wake_threshold": (0.5, 0.99), "wake_hits": (1, 5),
          "wake_sure": (0.9, 1.0), "wake_min_db": (-99, 0), "echo_tail_ms": (0, 1500), "follow_level_db": (0, 40), "farm_poll_s": (10, 600), "farm_gather_s": (0, 600), "farm_done_gap_s": (0, 3600), "farm_many": (1, 20), "live_question_s": (0, 30), "level_target_db": (-30, -6), "voice_id_threshold": (0.1, 0.9), "voice_id_auto_best": (0.6, 0.95), "voice_id_auto_medium": (0.4, 0.9), "turn_max_s": (5, 30), "wake_check_threshold": (0, 0.99), "fish_prebuffer_ms": (0, 2000),
          "stt_end_delay_ms": (500, 3000), "stt_end_sensitivity": (-1, 1)}


def _read() -> dict:
    try:
        with open(FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def _apply(key: str, value):
    attr, typ, _, choices = FIELDS[key]
    if typ is bool:
        value = value if isinstance(value, bool) else str(value).lower() in ("1", "true", "yes", "on")
    else:
        value = typ(value)
    if typ is str:
        value = value.strip()
    if choices and value not in choices:
        raise ValueError(f"{key} must be one of {choices}")
    if key in LIMITS:
        lo, hi = LIMITS[key]
        value = max(lo, min(hi, value))
    setattr(config, attr, value)
    return value


def load():
    """At startup: apply what was saved last time."""
    for k, v in _read().items():
        if k in FIELDS:
            try:
                _apply(k, v)
            except (ValueError, TypeError) as e:
                print(f"settings: ignoring saved {k}: {e}")


def current() -> dict:
    group = {k: g for g, keys in GROUPS.items() for k in keys}
    order = [k for keys in GROUPS.values() for k in keys] + [k for k in FIELDS if k not in group]
    return {k: {"value": getattr(config, FIELDS[k][0], None), "label": FIELDS[k][2], "choices": FIELDS[k][3],
                "type": FIELDS[k][1].__name__, "group": group.get(k, "Other")} for k in order if k in FIELDS}


def push_device():
    """Send the wake-word settings to the chip (it keeps them until it restarts; resent on every connect)."""
    import asyncio
    import wakelog
    if wakelog.device_ws is not None:
        try:
            asyncio.get_running_loop().create_task(wakelog.device_ws.send_json(config.device_config()))
        except RuntimeError:
            pass


def update(changes: dict) -> dict:
    """Apply and save. Returns what was actually set (after limits)."""
    saved = _read()
    done = {}
    for k, v in changes.items():
        if k in FIELDS:
            done[k] = saved[k] = _apply(k, v)
    with open(FILE, "w", encoding="utf-8") as f:
        json.dump(saved, f, indent=1)
    if {FIELDS[k][0] for k in done} & set(config.DEVICE_KEYS.values()):   # e.g. robot_muted -> ROBOT_MUTED -> "muted"
        push_device()
    if {"voice", "volume_db", "speed", "voice_model", "temperature", "tts_provider", "fish_voice", "fish_model", "fish_model_custom"} & done.keys():
        import hub
        hub.forget_quick_phrases()          # the ready-made "one sec" phrases were in the old voice
    if "volume_db" in done:
        import volume
        volume.changed()                    # the apps' volume sliders follow
    return done




