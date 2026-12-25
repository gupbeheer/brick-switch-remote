#!/usr/bin/env bash
# Builds the Bluetooth scanner for the Mac. Then run it in Terminal: ./scanner [minimum RSSI]
# Terminal asks for Bluetooth access the first time.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
swiftc -O -o scanner main.swift -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist
codesign -s - -f scanner
echo "Done: $(pwd)/scanner"
