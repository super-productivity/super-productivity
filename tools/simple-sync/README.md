# Trying the simpler log

A trial of [question 2](../../docs/plans/2026-12-26-sync-three-questions/README.md): the
operation log without conflict handling. It is off in every normal build and refuses the
production server. Use **test accounts only**.

- `src/app/simple-sync/simple-log.ts`: the log itself, the same code in the simulation and
  in the app. The other files there give it a copy of the state to work in, a place to
  store and a server.
- **The server's small addition:** `isOnlyIfNothingNew` in `POST /api/sync/ops`.

```bash
tools/field-sync/server.sh start      # needs Postgres 14 or newer, no Docker
npm run env && npx ng build --configuration productionWeb,simpleSyncBench \
  --output-path .tmp/bench/simpleSyncBench
node tools/field-sync/bench-days.mjs days.jsonl light:10+5 travel:1-8 --engines=simple
node tools/field-sync/bench-days.mjs days.jsonl work:1-7 --engines=simple --fault=lost
node tools/simple-sync/checks.mjs     # what no scripted day has
node tools/simple-sync/wait.mjs       # how long a sync takes with 10,000 tasks
```

`BROWSER_BIN` uses an installed Chromium. For today's sync, build `todaySyncBench` and
add `--engine=today` or `--engines=today`.
