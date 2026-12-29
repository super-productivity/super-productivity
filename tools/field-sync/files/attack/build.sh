#!/bin/bash
# Like ../build.sh, but into this folder, so that nobody else's run is disturbed.
cd "$(dirname "$0")/../../review" && BANNER="
const localStorage = ((globalThis.__storages ??= {})[new URL(import.meta.url).search] ??= (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k) }; })());" \
  node --no-warnings build.mjs ../files/device.ts ../files/attack/device.mjs
