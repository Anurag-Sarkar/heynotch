#!/usr/bin/env python3
"""Builds default_life.h (the activity pack built into the robot) from server/life_pack.json.
Run it after changing the pack:  python3 firmware/notch/make_default_life.py
(The robot also downloads the server's pack whenever it changes, so this is only for the copy it starts with.)"""
import json, os
here = os.path.dirname(os.path.abspath(__file__))
src = os.path.join(here, "..", "..", "server", "life_pack.json")
pack = json.load(open(src))
compact = json.dumps(pack, separators=(",", ":"))
assert ")JSON\"" not in compact
with open(os.path.join(here, "default_life.h"), "w") as f:
    f.write("// The activity pack built into the robot: made from server/life_pack.json by make_default_life.py (don't edit).\n")
    f.write("// The server's pack (downloaded when it changes) replaces it.\n#pragma once\n")
    f.write('static const char DEFAULT_LIFE_JSON[] = R"JSON(' + compact + ')JSON";\n')
print(f"default_life.h: {len(pack['activities'])} activities, {len(pack['props'])} props, {len(compact)} bytes")
