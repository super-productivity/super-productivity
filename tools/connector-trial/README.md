# Trial: the connector that reads and changes, with no app open

Tools to try and to test `packages/super-sync-server/src/connector` and
`src/app/features/tasks/assistant-connector`. Not shipped, only for invented accounts. Results:
[`q1-connector.md`](../../docs/plans/2026-12-26-sync-three-questions/q1-connector.md).

```bash
tools/connector-trial/try.sh start          # a stack of its own in Docker, to try it with Claude

tools/connector-trial/server.sh start       # Postgres and the sync server, without Docker
tools/connector-trial/server.sh lanes 3     # three more, each with a clock that a test can move
npx ng build --configuration development --output-path .tmp/web
P="npx playwright test --config tools/connector-trial/e2e/playwright.config.ts"
$P closed.spec.ts                           # the 24 scenarios, every app closed; ORDER=computer
LANE_SERVERS=1 $P days.spec.ts              # random closed days; SEEDS=1-40, WHO=device: the control
$P fresh.spec.ts                            # a change two seconds before closing
node tools/connector-trial/bench.mjs speed  # one call; people: 50 at once
```

`PLANT=state` or `PLANT=forget` plants a fault, and the checks have to turn red.
