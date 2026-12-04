#!/bin/zsh
# Compile and print only diagnostics (errors and warnings), one line each.
cd "${0:A:h}/.."
swift build "$@" 2>&1 | sed -E 's/\x1b\[[0-9;]*m//g' | grep -E '^/.*(error|warning): ' | grep -v "Source files for target" | sort -u | head -60
echo "exit: ${pipestatus[1]}"
