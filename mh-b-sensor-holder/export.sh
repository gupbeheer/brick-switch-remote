#!/usr/bin/env bash
# Rebuilds the print files, the STEP file and the picture from source/.
# Uses the 3D Builds program of switch-drive (see ../switch-drive/CLAUDE.md).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -R source "$work/source"
mkdir -p print-files step images
run() { # run OUTPUT options...
  local out="$1"; shift
  if ! ../switch-drive/tools/cad "$work/source" "$@" "$work/${out##*/}" >"$work/log.txt" 2>&1 || [ ! -s "$work/${out##*/}" ]; then
    echo "FAILED: $out" >&2; tail -n 15 "$work/log.txt" >&2; exit 1
  fi
  if [ "${out##*.}" = 3mf ]; then python3 ../switch-drive/tools/set-infill-pattern.py "$work/${out##*/}"; fi
  mv "$work/${out##*/}" "$out"; echo "ok  $out"
}
run print-files/mh-b-sensor-holder.3mf --3mf
for part in holder lid plate; do
  run "print-files/$part.3mf" --body "$part" --3mf
  run "print-files/$part.stl" --body "$part" --on-bed --stl
  run "step/$part.step" --body "$part" --step
done
run print-files/stud-test.3mf --only stud_test.part --3mf
run print-files/stud-test.stl --only stud_test.part --on-bed --stl
run images/mh-b-sensor-holder.png --view iso --picture
run images/without-lid.png --view iso --hide lid --picture
