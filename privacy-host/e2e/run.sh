#!/bin/sh
# Run after npm run privacy:host. Optional local Playwright work directory.
set -eu
REPO=$(cd "$(dirname "$0")/../.." && pwd)
WORK=${1:-$(mktemp -d)}
mkdir -p "$WORK"
cd "$REPO"
node_modules/.bin/esbuild privacy-host/e2e/host.e2e.ts --bundle --platform=node --format=esm \
  --outfile="$WORK/host.e2e.mjs" --external:playwright-core --log-level=warning
if [ -n "${BROWSER_PATH:-}" ]; then
  node "$WORK/host.e2e.mjs"
else
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/work \
    -e PRIVACY_HOST_HTML=/app/privacy-host/dist/privacy-host.html \
    -v "$REPO":/app:ro -v "$WORK":/work -w /work mcr.microsoft.com/playwright:v1.58.2-noble sh -c '
      [ -d node_modules/playwright-core ] || npm i --no-audit --no-fund playwright-core@1.58.2 >/dev/null
      node /work/host.e2e.mjs'
fi
