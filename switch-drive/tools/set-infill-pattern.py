#!/usr/bin/env python3
"""Sets the infill pattern to cross hatch in 3MF files, for Bambu Studio.

Usage: set-infill-pattern.py FILE.3mf...

The 3D Builds program writes walls and infill percentage, but no pattern. This
adds the pattern next to every infill percentage, so it does not depend on the
profile of whoever prints the file. Running it again changes nothing.
PrusaSlicer's own settings (Slic3r_PE_model.config) are left alone.
"""
import os
import re
import sys
import zipfile

PATTERN = "crosshatch"
KEY = "sparse_infill_pattern"
# An infill percentage, in the two notations of the 3MF: per height range and per part.
DENSITY = {
    "Metadata/layer_config_ranges.xml": (
        r'<option opt_key="sparse_infill_density">[^<]*</option>',
        rf'<option opt_key="{KEY}">[^<]*</option>\s*',
        f'<option opt_key="{KEY}">{PATTERN}</option>',
    ),
    "Metadata/model_settings.config": (
        r'<metadata key="sparse_infill_density" value="[^"]*"/>',
        rf'<metadata key="{KEY}" value="[^"]*"/>\s*',
        f'<metadata key="{KEY}" value="{PATTERN}"/>',
    ),
}


def convert(name, data):
    if name not in DENSITY:
        return data, 0
    density, old, new = DENSITY[name]
    text = re.sub(old, "", data.decode("utf-8"))
    # Repeat the white space in front, so an indented file stays indented.
    text, count = re.subn(rf"(\s*)({density})", rf"\1\2\1{new}", text)
    return text.encode("utf-8"), count


def set_pattern(path):
    temporary = path + ".tmp"
    counts = dict.fromkeys(DENSITY, 0)
    try:
        with zipfile.ZipFile(path) as source, zipfile.ZipFile(temporary, "w") as target:
            for item in source.infolist():
                data, count = convert(item.filename, source.read(item))
                if count:
                    counts[item.filename] = count
                target.writestr(item, data)
        missing = [name for name, count in counts.items() if not count]
        if missing:
            sys.exit(f"FAILED: no infill percentage in {', '.join(missing)} of {path}")
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)


if len(sys.argv) < 2:
    sys.exit(__doc__)
for file in sys.argv[1:]:
    set_pattern(file)
