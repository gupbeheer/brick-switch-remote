#!/usr/bin/env bash
# Rebuilds the print files, the STEP files and the pictures from source/.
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
run print-files/d1-mini-housing.3mf --3mf
for part in housing lid; do
  run "print-files/$part.3mf" --body "$part" --3mf
  run "print-files/$part.stl" --body "$part" --on-bed --stl
  run "step/$part.step" --body "$part" --step
done
run images/d1-mini-housing.png --view iso --picture
run images/without-lid.png --view iso --hide lid --picture
run images/section.png --view iso --section x=0mm --hide lid --picture

# The board test is the housing itself, cut down to the holder for the board and the USB opening
python3 - "$work/source" <<'PY'
import sys
folder = sys.argv[1]
text = open(f"{folder}/housing.part.txt").read()
def swap(text, old, new):
    if text.count(old) != 1:
        sys.exit(f"housing.part.txt should have this line once: {old}")
    return text.replace(old, new)
text = swap(text, 'part "Housing" {', 'part "Board test" {')
text = swap(text, "  // TEST-CUT: export.sh puts the cut for the board test here\n", """
  sketch around_plan on xy(50 mm) { around = rect(60 mm, 80 mm) - rect(35 mm, 46.9 mm, center: [0, -8.45 mm]) }
  around = cut(around_plan, depth: 51 mm)
  sketch above_plan on xy(50 mm) { above = rect(60 mm, 80 mm) }
  above = cut(above_plan, depth: 27 mm)
  sketch below_plan on xy(2.2 mm) { below = rect(60 mm, 80 mm) }
  below = cut(below_plan, depth: 3 mm)
""")
text = swap(text, "frame print_bed = place(origin: [0, 0, 0]", "frame print_bed = place(origin: [0, 0, 2.2 mm]")
open(f"{folder}/board_test.part.txt", "w").write(text)
PY
run print-files/board-test.3mf --only board_test.part --3mf
run print-files/board-test.stl --only board_test.part --on-bed --stl
run images/board-test.png --only board_test.part --view iso --picture
