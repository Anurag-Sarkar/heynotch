#!/bin/bash
cd "$(dirname "$0")"
exec .venv/bin/python server/server.py
