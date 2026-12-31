#!/bin/sh
# Re-renders the README images: the demo (assets/demo-dark.svg, assets/demo-light.svg)
# from made-up tunnels driven through gtun's own App, and the wordmark (assets/wordmark-*.svg).
# Nothing is spawned and nothing outside the repo is read.
#
#   assets/demo/make.sh            from the repo root, after pnpm install
#   assets/demo/make.sh --check    fail when the committed images are out of date (for CI)
#
# Tunnels, log lines and the key script live in render.tsx, the wordmark in wordmark.mjs.
# A re-run only changes the images when gtun's UI does.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
ASSETS=$(dirname "$HERE")
ROOT=$(dirname "$ASSETS")
WORK=$(mktemp -d "${TMPDIR:-/tmp}/gtun-demo.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
export TZ=UTC LC_ALL=en_US.UTF-8

FORCE_COLOR=3 "$ROOT/node_modules/.bin/tsx" "$HERE/render.tsx" --out "$WORK/frames"

stale=0
for theme in dark light; do
  node "$HERE/ansi2svg.mjs" --theme "$theme" --title gtun --fade 0 \
    --scenes "$WORK/frames/scenes.json" "$WORK"/frames/[0-9][0-9].ansi -o "$WORK/demo-$theme.svg"
  node "$HERE/wordmark.mjs" --theme "$theme" -o "$WORK/wordmark-$theme.svg"
  for image in demo wordmark; do
    if [ "${1:-}" = --check ]; then
      cmp -s "$WORK/$image-$theme.svg" "$ASSETS/$image-$theme.svg" || { echo "assets/$image-$theme.svg is out of date, run assets/demo/make.sh" >&2; stale=1; }
    else
      mv "$WORK/$image-$theme.svg" "$ASSETS/$image-$theme.svg"
    fi
  done
done
exit $stale
