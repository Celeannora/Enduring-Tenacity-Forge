#!/bin/sh
# Rebuild dist/forge-bridge.jar against a Forge release folder.
# Usage: bridges/forge-bridge/build.sh <forge folder> <commons-compress.jar>
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
FORGE_DIR=$1
COMPRESS_JAR=$2
FORGE_JAR=$(ls "$FORGE_DIR"/forge-gui-desktop-*-jar-with-dependencies.jar | head -n 1)
OUT=$(mktemp -d)
javac --release 17 -encoding UTF-8 -Xlint:all,-serial,-processing -cp "$FORGE_JAR:$COMPRESS_JAR" -d "$OUT" $(find "$HERE/src" -name '*.java')
mkdir -p "$HERE/dist"
jar --create --file "$HERE/dist/forge-bridge.jar" --date=2026-01-01T00:00:00Z -C "$OUT" .
rm -rf "$OUT"
echo "Built $HERE/dist/forge-bridge.jar"
