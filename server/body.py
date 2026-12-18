"""
The robot's body, by voice. "Notch, dance!": Notch says it will, and the robot listens for music for a while (it
dances to the beat it hears, so it needs music). As soon as it hears a song it dances; if none plays in time it
tells the server ({"type":"dance_result","result":"no_music"}) and Notch says so.
"""

DANCE_WAIT_S = 45       # counted on the robot from when Notch has finished saying "okay" (so you have time to put a song on)
end_chat = None          # set by server.py: ends the open hands-free chat, so the music isn't sent off as talk

TOOLS = [
    {
        "name": "dance",
        "description": "Dance on the robot: its head bobs and sways to the beat and its eyes bounce. It dances to "
                       "music it hears, so it listens for a song for about 45 seconds and starts the moment one "
                       "plays (if none does, it says so by itself). Use it whenever he asks you to dance. Reply "
                       "with one short excited line like \"Okay! Put a song on and I'll dance\". Never say you "
                       "can't dance or can't hear music.",
        "input_schema": {"type": "object", "properties": {}, "required": []},
    },
]
NAMES = {t["name"] for t in TOOLS}


async def run_tool(name: str, args: dict) -> str:
    import hub
    if name == "dance":
        if not hub.clients:
            return "The robot isn't connected right now, so you can't dance. Say so in one short line."
        for c in list(hub.clients):
            try:
                await c.send_json({"type": "dance", "wait_s": DANCE_WAIT_S})
            except Exception:
                pass
        if end_chat:
            end_chat()                  # it listens for music now, not for more talk
        return (f"The robot is listening for music now (up to {DANCE_WAIT_S} s) and will dance as soon as it hears "
                f"a song. Say one short excited line, like \"Okay! Put some music on and I'll dance.\"")
    return f"unknown tool {name}"
