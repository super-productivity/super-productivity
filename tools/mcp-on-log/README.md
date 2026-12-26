# Trial: a full-access MCP on today's operation log

For question 1 of [the plan](../../docs/plans/2026-12-26-sync-three-questions/README.md). The answer is in
[`q1-mcp.md`](../../docs/plans/2026-12-26-sync-three-questions/q1-mcp.md). Not shipped, only for test accounts.

The process takes part in sync like one more device. It runs the app's own services, reducers and effects in
Node, and answers an assistant through the routes of the app's local API.

| File              | What it does                                                                    |
| ----------------- | ------------------------------------------------------------------------------- |
| `src/app-host.ts` | The app without its screens, for one request of one account                     |
| `src/account.ts`  | One call: take in what is new, do it, send it, and again if somebody was faster |
| `src/wire.ts`     | The ordinary sync API, with the account's encryption                            |
| `src/vault.ts`    | What is kept on disk, locked with the assistant's own token                     |
| `src/tools.ts`    | What the assistant can do                                                       |
| `src/server.ts`   | HTTP, MCP, connecting and disconnecting                                         |
| `build.mjs`       | Bundles it all with esbuild; typia's checks are made with TypeScript            |

```bash
tools/mcp-on-log/server.sh start                    # Postgres and the sync server, without Docker
node tools/mcp-on-log/build.mjs
MCP_DEBUG=1 node -r ./tools/mcp-on-log/shim.cjs .tmp/mcp-on-log/server.cjs

node tools/mcp-on-log/faults.mjs                    # lost answers, a killed process, a newer app ...
npx ng build --configuration development --output-path .tmp/web
scripts/fetch-released-client-assets.sh .tmp/released v20.4.0 v19.1.0
npx playwright test --config tools/mcp-on-log/e2e/playwright.config.ts   # against the running app; PLANT=1 plants a fault
node tools/mcp-on-log/bench.mjs calls <token file>  # fill.cjs and copies.sh make the accounts
```
