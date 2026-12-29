#!/bin/bash
# Bundles the engine of this checkout for Node, again after every change. Every device is a
# copy of its own, also of what the browser keeps for it.
cd "$(dirname "$0")/../review" && BANNER="
const localStorage = ((globalThis.__storages ??= {})[new URL(import.meta.url).search] ??= (() => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k) }; })());" \
  node --no-warnings build.mjs ../files/device.ts ../files/device.mjs
