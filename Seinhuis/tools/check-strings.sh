#!/usr/bin/env bash
# Builds the app and lists texts in the code that are missing from Localizable.xcstrings.
# Exit code 1 if any are missing. Usage: tools/check-strings.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
xcodebuild -project Seinhuis.xcodeproj -scheme Seinhuis -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$build" build >/dev/null
python3 -I - "$build" Seinhuis/Localizable.xcstrings <<'PY'
import glob, json, sys
build, catalog = sys.argv[1], sys.argv[2]
code = set()
for f in glob.glob(f"{build}/Build/Intermediates.noindex/Seinhuis.build/*/Seinhuis.build/Objects-normal/*/*.stringsdata"):
    for entry in json.load(open(f)).get("tables", {}).get("Localizable", []):
        code.add(entry["key"])
known = set(json.load(open(catalog))["strings"])
missing = sorted(code - known)
unused = sorted(known - code)
print(f"{len(code)} texts in the code, {len(known)} in the catalog")
for k in missing: print(f"MISSING: {k!r}")
for k in unused: print(f"unused:  {k!r}")
sys.exit(1 if missing or not code else 0)
PY
