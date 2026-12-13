"""
fresh_start.py - start the accounts over, keep everything Notch knows.

Run it on the computer that runs the server (from the heynotch folder):  .venv\\Scripts\\python server\\fresh_start.py
(Mac/Linux: .venv/bin/python server/fresh_start.py). Then restart the server, so every app and the robot reconnect.

What it does (a copy of each file goes to data/backup-fresh-<date-time>/ first, so it can be undone):
  - every paired phone, browser and computer is signed out (data/devices.json emptied): each signs in again;
  - the robots leave their accounts (data/robots.json: account cleared; keys and activation kept), so a robot is
    added again from the app (Bluetooth set-up, or the code on its screen);
  - --new-account (default): the accounts themselves go too (data/accounts.json emptied). The first account made
    afterwards is the owner again: the Notch it runs is the same one, with all its memory.
    --keep-accounts: accounts and passwords stay; only every sign-in (session) ends.
Untouched: memory, chats, reminders, automations, alerts, voice ID, wake-word clips, recordings, meetings, settings,
which computer holds WhatsApp.
"""
import argparse
import json
import os
import shutil
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import config  # noqa: E402  (changes into data/)

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
g = ap.add_mutually_exclusive_group()
g.add_argument("--new-account", action="store_true", default=True, help="remove the accounts too (default)")
g.add_argument("--keep-accounts", action="store_true", help="keep accounts and passwords, end every sign-in")
ap.add_argument("--yes", action="store_true", help="don't ask")
a = ap.parse_args()

data = Path(config.DATA_DIR)
files = ["devices.json", "robots.json", "accounts.json"]


def load(name, empty):
    try:
        return json.loads((data / name).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return empty


devices, robots, accounts = load("devices.json", []), load("robots.json", []), load("accounts.json", {})
robot_list = robots.get("robots", []) if isinstance(robots, dict) else robots
print(f"Notch data: {data}")
print(f"  {len(devices)} paired phones / browsers / computers -> all signed out")
print(f"  {sum(1 for r in robot_list if r.get('account'))} robots in accounts -> removed from their accounts (kept, not deleted)")
if a.keep_accounts:
    print(f"  {len(accounts.get('accounts', []))} accounts kept; {len(accounts.get('sessions', []))} sign-ins ended")
else:
    print(f"  {len(accounts.get('accounts', []))} accounts removed: the next account made is the owner (same Notch, same memory)")
if not a.yes and input("Go ahead? [y/N] ").strip().lower() not in ("y", "yes"):
    sys.exit("Nothing changed.")

backup = data / time.strftime("backup-fresh-%Y%m%d-%H%M%S")
backup.mkdir()
for f in files:
    if (data / f).exists():
        shutil.copy2(data / f, backup / f)


def save(name, obj):
    tmp = data / (name + ".tmp")
    tmp.write_text(json.dumps(obj, indent=1), encoding="utf-8")
    os.replace(tmp, data / name)


save("devices.json", [])
for r in robot_list:
    r["account"] = None
    r.pop("claimed_at", None)
save("robots.json", robots)
if a.keep_accounts:
    accounts["sessions"] = []
    accounts["signin_required"] = True
    save("accounts.json", accounts)
else:
    save("accounts.json", {**{k: v for k, v in accounts.items() if k not in ("accounts", "sessions")}, "accounts": [], "sessions": [],
                           "signin_required": True})   # the server's own computer signs in too, before the first account
print(f"Done. Backup: {backup}")
print("Now restart the server. Then sign in (or make your account) in Notch Desktop / the Notch app, and add the robot.")
