#!/usr/bin/env bash
# Builds the Mac advertiser with the app's own BoxProtocol.swift. Then run it in Terminal:
# ./advertiser box [aseries|xinlijie] [A-D] [percent] [ms]
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
swiftc -O -o advertiser main.swift ../../Seinhuis/BoxProtocol.swift \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker Info.plist
codesign -s - -f advertiser
echo "Done: $(pwd)/advertiser"
