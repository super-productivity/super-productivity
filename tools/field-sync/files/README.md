# Field sync over files

The trial can also sync through WebDAV, Nextcloud, Dropbox, OneDrive or a folder, with the
app's own providers. How it does and what came out:
[the report](../../../docs/plans/2026-12-26-sync-three-questions/field-sync-files.md).

## Ten minutes with a real Dropbox

**Only with a test account, never with your own.** Dropbox has one folder per account for
the app, so the trial would share it with your real data. The trial refuses an account in
which it finds the real app's file, but please don't rely on that.

1. Create a new account on dropbox.com with another e-mail address. The free plan is enough.
   Sign out of your own account in this browser first.
2. In your normal checkout. This puts everything into a folder beside it:

   ```bash
   git fetch origin claude/field-sync-files &&
     git worktree add --detach ../sp-dropbox-test FETCH_HEAD &&
     cd ../sp-dropbox-test &&
     npm ci &&
     npm run env &&
     npx ng build --configuration productionWeb,fieldSyncBench --output-path .tmp/bench/fieldSyncBench &&
     node tools/field-sync/files/try-dropbox.mjs
   ```

   It takes a few minutes, until it says "Open http://localhost:4344".

3. Open <http://localhost:4344> in a normal window and in a private window. In each of them,
   follow the bar at the bottom. It says step by step what to click. When Dropbox opens,
   sign in with the **test account** and copy the code into the app.
4. The bar shows the e-mail address of the account. If it is the test account, press
   **Start** in one window. Both windows now write at the same moment, 20 times.
5. The bar gets green, "Nothing was lost", or red with what is missing. Then press **Delete
   the test files**. The details are in `.tmp/try-dropbox.json`.

If a window says that the first sync did not work, stop there and pass on the text.

**Afterwards:** press Ctrl+C in the terminal, then

```bash
cd - && git worktree remove --force ../sp-dropbox-test
```

In the normal window, delete the site data of `localhost:4344`. The private window forgets it
by itself. Then you can delete the Dropbox test account.

## The measurements again

You need Docker. The four WebDAV servers:

```bash
docker build -t sp-webdav-e2e e2e/webdav-server && docker run -d -p 2345:2345 sp-webdav-e2e
docker run -d -p 2346:2345 -v "$PWD/webdav.yaml:/config.yaml" --tmpfs /data hacdias/webdav:v5 -c /config.yaml
docker run -d -p 2347:2345 rclone/rclone serve webdav /tmp --addr :2345 --user admin --pass admin --vfs-cache-mode writes
docker run -d -p 2348:80 -e SQLITE_DATABASE=nc -e NEXTCLOUD_ADMIN_USER=admin \
  -e NEXTCLOUD_ADMIN_PASSWORD=admin-Pass-42 -e NEXTCLOUD_TRUSTED_DOMAINS=localhost nextcloud:stable-apache
```

- **What a storage promises:** `node tools/field-sync/files/probe-storage.mjs apache=admin:admin@http://localhost:2345/ …`
- **At the same moment, and interrupted:** first `(cd packages/plugin-dev && npm ci)` and
  `tools/field-sync/files/build.sh`. Then
  `node tools/field-sync/files/races.mjs <storage> <devices> <rounds> <seed> [--fault] [--key] [--csv=<file>]`.
  With `--defect=noSecondLook` or `--defect=noChecksum` it has to find problems.
- **The days in the running app:** `npm run field-sync:bench-build`,
  `npm run field-sync:server -- start`, then
  `node tools/field-sync/bench-days.mjs days.jsonl light:10+5 … --engines=field,fieldFiles`
  and `node tools/field-sync/files/sum-days.mjs days.jsonl`. `todayFiles` is today's file sync.
- **The referee's days:** a checkout of `claude/sync-referee` with `referee-files.patch`, then
  its `play.mjs` with `REFEREE_FILES=1 SUPERSYNC_URL=http://localhost:2345`.
- **Speed and traffic:** `node tools/field-sync/files/speed.mjs speed.jsonl 1000 5000`
- **Beside today's sync, in the browser:** `browser-races.mjs` and `clock-scene.mjs`, with
  `WEBDAV_URL` for the server
- **Old versions:** see the top of `e2e/old-versions/files-beside.spec.ts`

With another browser than Playwright's own, set `BROWSER_BIN` (`CHROMIUM` for the old versions).
