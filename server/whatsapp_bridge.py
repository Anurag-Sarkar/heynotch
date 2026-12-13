"""
Starts the WhatsApp bridge (integrations/whatsapp/whatsapp-bridge, a small Go program) together with Notch.
The bridge is what's actually logged in to your WhatsApp: it keeps messages synced into a local database and
sends messages for you. Notch's "whatsapp" app (the MCP server) reads that database and asks the bridge to send.

First time only (to link your phone), run it yourself in a terminal so you can scan the QR code:
    cd integrations/whatsapp/whatsapp-bridge
    go run main.go          (Windows: see MOVING.md, it needs CGO + a C compiler)
Scan with WhatsApp -> Linked devices, wait until it says it's connected, then Ctrl+C.
After that Notch builds it once and starts it by itself (WHATSAPP_BRIDGE=auto, the default); its output
goes to data/whatsapp-bridge.log. WHATSAPP_BRIDGE=off in .env stops Notch from starting it.
"""

import os
import shutil
import subprocess
import sys

import config

DIR = config.ROOT / "integrations" / "whatsapp" / "whatsapp-bridge"
_proc = None


EXE = DIR / ("whatsapp-bridge.exe" if sys.platform == "win32" else "whatsapp-bridge")


def _build(log) -> bool:
    """Compile the bridge once (needs Go; on Windows also CGO + a C compiler). Takes a minute the first time."""
    if not shutil.which("go"):
        return False
    print("whatsapp: building the bridge (first time only, ~1 min)...")
    r = subprocess.run(["go", "build", "-o", str(EXE), "."], cwd=DIR, stdout=log, stderr=subprocess.STDOUT,
                       env=dict(os.environ, CGO_ENABLED="1"))
    return r.returncode == 0 and EXE.exists()


def _already_running() -> bool:
    """You started it yourself (e.g. to scan the QR code): it's listening on port 8080."""
    import socket
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", 8080)) == 0


def start():
    """Start the bridge in the background if it's set up. Returns a short status for the log."""
    global _proc
    mode = (os.getenv("WHATSAPP_BRIDGE", "auto") or "auto").lower()
    if mode in ("0", "off", "no") or not DIR.exists():
        return "off"
    import watches
    if watches.device():
        return f"off: WhatsApp runs in Notch Desktop on {watches.device().get('computer')}"
    if not (DIR / "store" / "whatsapp.db").exists():
        return ("not linked yet - run it once by hand to scan the QR code: "
                f"cd {DIR} && go run main.go")
    if _already_running():
        return "already running (started by hand)"
    log = open(config.DATA_DIR / "whatsapp-bridge.log", "ab")
    if not EXE.exists() and not _build(log):
        return "couldn't build it: install Go (https://go.dev/dl/); see data/whatsapp-bridge.log"
    # its own process group: it keeps running (and receiving messages) when the server reloads or restarts;
    # the next server start finds it already running and leaves it alone
    _proc = subprocess.Popen([str(EXE)], cwd=DIR, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                             start_new_session=True)
    return f"started (pid {_proc.pid}, log: data/whatsapp-bridge.log)"


def stop():
    if _proc and _proc.poll() is None:
        _proc.terminate()


def running() -> bool:
    return bool(_proc and _proc.poll() is None)
