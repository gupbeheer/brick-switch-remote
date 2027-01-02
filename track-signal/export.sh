#!/usr/bin/env bash
# Rebuilds the print files, the STEP files and the pictures from source/. For the version with 5 mm
# LEDs, the files in source-5mm/ replace those in source/; the mast and the foot are the same.
# Uses the 3D Builds program of switch-drive (see ../switch-drive/CLAUDE.md).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
cp -R source "$work/source"
cp -R source "$work/source-5mm"
cp source-5mm/* "$work/source-5mm/"
source=source
mkdir -p print-files step images
run() { # run OUTPUT options...
  local out="$1"; shift
  if ! ../switch-drive/tools/cad "$work/$source" "$@" "$work/${out##*/}" >"$work/log.txt" 2>&1 || [ ! -s "$work/${out##*/}" ]; then
    echo "FAILED: $out" >&2; tail -n 15 "$work/log.txt" >&2; exit 1
  fi
  if [ "${out##*.}" = 3mf ]; then python3 ../switch-drive/tools/set-infill-pattern.py "$work/${out##*/}"; fi
  mv "$work/${out##*/}" "$out"; echo "ok  $out"
}
run print-files/track-signal.3mf --3mf
for part in head cover mast foot; do
  run "print-files/$part.3mf" --body "$part" --3mf
  run "print-files/$part.stl" --body "$part" --on-bed --stl
  run "step/$part.step" --body "$part" --step
done
run images/track-signal.png --view iso --picture
run images/front.png --view right --picture
run images/section.png --view front --section y=48mm --picture

source=source-5mm
run print-files/track-signal-5mm.3mf --3mf
for part in head cover; do
  run "print-files/$part-5mm.3mf" --body "$part" --3mf
  run "print-files/$part-5mm.stl" --body "$part" --on-bed --stl
  run "step/$part-5mm.step" --body "$part" --step
done
run images/track-signal-5mm.png --view iso --picture
run images/section-5mm.png --view front --section y=48mm --picture
