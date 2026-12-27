#!/bin/sh
# Builds and runs the logic tests on this computer (no ESP32 needed).
set -e
cd "$(dirname "$0")"
out="${TMPDIR:-/tmp}/sensor-board-logic-test"
c++ -std=c++17 -Wall -Wextra -Werror -o "$out" logic_test.cpp
"$out"
