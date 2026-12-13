#!/bin/bash
# One-time setup on a Mac (or Linux): makes .venv and installs everything Notch needs.
set -e
cd "$(dirname "$0")"
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
[ -f .env ] || { cp .env.example .env; echo "Made .env from .env.example - put your API keys in it."; }
echo
echo "Done. Start Notch with:  ./start_mac.sh"
