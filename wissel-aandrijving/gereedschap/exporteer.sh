#!/usr/bin/env bash
# Maakt alle print- en STEP-bestanden opnieuw uit bron/, voor links en rechts.
# Gebruik: gereedschap/exporteer.sh [DOELMAP]   (standaard: de map wissel-aandrijving zelf)
# bron/ blijft ongewijzigd: er wordt met een tijdelijke kopie gewerkt.
set -euo pipefail
hier="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
basis="$(cd "$hier/.." && pwd)"
doel="${1:-$basis}"
mkdir -p "$doel"; doel="$(cd "$doel" && pwd)"
tijdelijk="$(mktemp -d)"
trap 'rm -rf "$tijdelijk"' EXIT

maak() { # maak BESTAND opties...
  local uit="$1"; shift
  mkdir -p "$(dirname "$uit")"
  local nieuw="$tijdelijk/uit.${uit##*.}"
  rm -f "$nieuw"
  if ! "$hier/cad" "$@" "$nieuw" >"$tijdelijk/log.txt" 2>&1 || [ ! -s "$nieuw" ]; then
    echo "MISLUKT: $uit" >&2; grep -E 'ERROR|FAIL' "$tijdelijk/log.txt" >&2 || tail -n 15 "$tijdelijk/log.txt" >&2
    exit 1
  fi
  mv "$nieuw" "$uit"
  echo "ok  ${uit#"$doel"/}"
}

for kant in links rechts; do
  if [ "$kant" = links ]; then stand=1; else stand=0; fi
  p="$tijdelijk/$kant"
  cp -R "$basis/bron" "$p"
  sed -E "s/^([[:space:]]*param side: count = )[01]/\1$stand/" "$basis/bron/main.asm.txt" > "$p/main.asm.txt"
  grep -Eq "param side: count = $stand " "$p/main.asm.txt" || { echo "Instelling side niet gevonden in main.asm.txt" >&2; exit 1; }
  for deel in base lid slider; do
    maak "$doel/printbestanden/$kant/$deel-$kant.3mf" "$p" --body "drive.$deel" --3mf
    maak "$doel/printbestanden/$kant/$deel-$kant.stl" "$p" --body "drive.$deel" --on-bed --stl
    maak "$doel/step/$kant/$deel-$kant.step" "$p" --body "drive.$deel" --step
  done
  maak "$doel/printbestanden/$kant/wissel-aandrijving-$kant.3mf" "$p" --3mf
  maak "$doel/step/$kant/samenstelling-$kant.step" "$p" --step
done
