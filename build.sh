#!/bin/sh
# Build the release archive. Usage: ./build.sh [output folder]
set -e
cd "$(dirname "$0")"
output=${1:-.}
mkdir -p "$output"
uuid=picture-desktop-remake@ZeysMockingjay.Github.com
gnome-extensions pack --force --extra-source=lib --extra-source=icon.png --extra-source=LICENSE -o "$output" .
mv "$output/$uuid.shell-extension.zip" "$output/$uuid.zip"
echo "Created $output/$uuid.zip"
