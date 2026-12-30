#!/usr/bin/env bash
# Rebuilds all print and STEP files from source/, for the left and right version.
# Usage: tools/export.sh [TARGET]   (default: the switch-drive folder itself)
# source/ is left unchanged: the script works on a temporary copy.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
base="$(cd "$here/.." && pwd)"
target="${1:-$base}"
mkdir -p "$target"; target="$(cd "$target" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

make_file() { # make_file FILE options...
  local out="$1"; shift
  mkdir -p "$(dirname "$out")"
  local new="$work/out.${out##*.}"
  rm -f "$new"
  if ! "$here/cad" "$@" "$new" >"$work/log.txt" 2>&1 || [ ! -s "$new" ]; then
    echo "FAILED: $out" >&2; grep -E 'ERROR|FAIL' "$work/log.txt" >&2 || tail -n 15 "$work/log.txt" >&2
    exit 1
  fi
  if [ "${out##*.}" = 3mf ]; then python3 "$here/set-infill-pattern.py" "$new"; fi
  mv "$new" "$out"
  echo "ok  ${out#"$target"/}"
}

for side in left right; do
  if [ "$side" = left ]; then value=1; else value=0; fi
  p="$work/$side"
  cp -R "$base/source" "$p"
  sed -E "s/^([[:space:]]*param side: count = )[01]/\1$value/" "$base/source/main.asm.txt" > "$p/main.asm.txt"
  grep -Eq "param side: count = $value " "$p/main.asm.txt" || { echo "Setting side not found in main.asm.txt" >&2; exit 1; }
  for part in base lid slider; do
    make_file "$target/print-files/$side/$part-$side.3mf" "$p" --body "drive.$part" --3mf
    make_file "$target/print-files/$side/$part-$side.stl" "$p" --body "drive.$part" --on-bed --stl
    make_file "$target/step/$side/$part-$side.step" "$p" --body "drive.$part" --step
  done
  make_file "$target/print-files/$side/switch-drive-$side.3mf" "$p" --3mf
  make_file "$target/step/$side/assembly-$side.step" "$p" --step
done
