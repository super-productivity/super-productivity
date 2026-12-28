# Trial: one more device, with finished keys instead of the password

The server of an assistant takes part in sync like one more device and runs the app's own services,
reducers and effects in Node. It gets no password: the app hands over a start state and the finished
key for the tasks, locked with a secret that only comes with the assistant's token. Not shipped, only
for test accounts. Results:
[`q1-connector-one-path.md`](../../docs/plans/2026-12-26-sync-three-questions/q1-connector-one-path.md).
How to run it: [`tools/one-path`](../one-path/README.md).

| File              | What it does                                                                    |
| ----------------- | ------------------------------------------------------------------------------- |
| `src/app-host.ts` | The app without its screens, for one request of one account                     |
| `src/account.ts`  | One call: take in what is new, do it, send it, and again if somebody was faster |
| `src/wire.ts`     | The ordinary sync API, with the keys that were handed over                      |
| `src/vault.ts`    | What is kept on disk, locked with the assistant's own token                     |
| `src/told.ts`     | Tells the assistant if a device has something else than what it set             |
| `src/tools.ts`    | What the assistant can do                                                       |
| `src/server.ts`   | HTTP, MCP, and what the app hands over                                          |
| `build.mjs`       | Bundles it all with esbuild; typia's checks are made with TypeScript            |
