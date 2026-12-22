#!/bin/bash
# Doppelklick: startet Pixel VJ (Webserver + VirtualDJ-Bridge) und öffnet die Seite
cd "$(dirname "$0")"
( sleep 1; open "http://localhost:8080/pixel/" ) &
python3 server.py
