# Tools for the connector without a second path

For the trial in [`tools/mcp-on-log`](../mcp-on-log/README.md). The scenarios, the days and the way to
measure come from the connector with the copy, so that the numbers can be compared.

```bash
node tools/one-path/two-salts.mjs <folder with v20.4.0's packages>   # one password, two salts
node tools/mcp-on-log/build.mjs
tools/one-path/server.sh start       # Postgres, the sync server and the assistant's, without Docker
tools/one-path/server.sh lanes 4     # more, each with a clock that a test can move
npx ng build --configuration development --output-path .tmp/web
P="npx playwright test --config tools/one-path/e2e/playwright.config.ts"
$P closed.spec.ts                    # the 24 scenarios, every app closed; ORDER=computer
LANE_SERVERS=1 $P days.spec.ts       # random closed days; SEEDS=1-40, WHO=device: the control
LANE_SERVERS=1 $P mornings.spec.ts   # a new day with a repeating task
$P changes.spec.ts                   # import, repair, new password, cutting off
$P fresh.spec.ts                     # a change two seconds before closing
node tools/one-path/keys-check.mjs   # every key that was handed over, on every locked text
node tools/one-path/bench.mjs speed 1000 5000
```

`PHONE_APP=http://127.0.0.1:4261` puts v20.4.0 on the phone (a development build of the tag in
`.tmp/web-v20.4.0`), `OLD=1` does so for `changes.spec.ts`. `PLANT=state` or `PLANT=forget` plants a
fault, and the checks have to turn red.
