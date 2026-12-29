# Your own test of field sync

For 30 days you use an app with the new sync on at least two devices, with a copy of your
data. It is called **SP Field Test**, has an orange icon and a small orange **TEST** mark at
the right edge. Your normal app and your account stay as they are and are the way back.

You need a computer with Git and Node 22, and Docker on the machine for the server. For an
Android app also Java 21 and the Android SDK (`ANDROID_HOME`), which come with Android Studio.

## 1. The server

Follow [`server/README.md`](server/README.md): **"Beside a real server"** if you have one
with a domain, or **"On your own computer"**. At the end you have an address, called
`https://field.example.com` here, and an account that nobody else can add to. (The server and the
app each get a folder of their own, also on one computer.)

## 2. The app

On your computer:

```bash
git clone --depth 1 --branch claude/field-sync-self-test https://github.com/super-productivity/super-productivity.git field-sync-app
cd field-sync-app
npm ci
node tools/field-sync/own-test/build.mjs desktop
node tools/field-sync/own-test/build.mjs web
```

- **Computer:** the app is in a folder in `.tmp/own-test/desktop/`. Move that folder to where you
  like and open the app in it. (Linux: `sp-field-test`. Mac: it is not signed, so open it the
  first time with a right click.)
- **Browser, and iPhone:** copy what is in `.tmp/own-test/web/browser/` into the folder
  `tools/field-sync/server/app/` beside the server, run `docker compose restart field-sync`
  there, and open `https://field.example.com/app/`. On an iPhone, open it in Safari and add it
  to the home screen **before** you enter anything, and only use it from there: Safari itself
  deletes the data after a week without use. It gives no reminders while it's closed.
- **Android:** `npm run field-sync:android`, then plug in the phone and run the
  `adb install -r …` line it prints. Nobody has used this app on a real phone yet, so look at
  it first with nothing important in it. **Copy the signing key** it made,
  `~/.super-productivity-field-sync/android.keystore`, to a safe place: without it, the app can't
  be updated later, only deleted with its data.

## 3. Your data

1. **Normal app:** Settings > Sync & Backup > Import/Export > Export Data. Keep this file.
2. **First test device:** the same place > Import from File. Then the sync button > the small
   server button at the bottom left > your server's address > **Sign in with SuperSync**. In
   the browser that opens, log in with your name and passkey, and click Connect if both show the
   same code. Then choose a **new** password for the encryption.
3. **Every other test device:** only connect it the same way, with the same password, and click
   **Unlock**, never "Start over from this device": that empties the account. Don't import there.
   No passkey on that device? Then instead of signing in, take **Use WebDAV, Dropbox or a
   folder** > SuperSync, and enter the access token and, under "Advanced Config", the address.
   You see the token when you log in on your server's page.
4. **Is everything there?** On the second device, Export Data. Then, on your computer:

   ```bash
   node tools/field-sync/own-test/compare-backup.mjs <file from 1> <file from the second device>
   ```

   It prints counts and names of fields, never what is in your tasks, and sends nothing
   anywhere. It has to end with **"Everything else is the same."**

5. **TEST mark:** give each device a name.

## Two apps side by side

The test app shows **no reminders** and asks and tells **no issue provider or calendar**, or a
comment would arrive in Jira twice. It also leaves global shortcuts, links, start at login, the
local API and updates to the normal app. It refuses to talk to your real server.

Do you want to use it **instead of** the normal app on a device? Close the normal app there,
and tick the box behind the TEST mark. Then it does reminders, issue providers and calendars.
Do that on one device at a time for issue providers, as with the normal app. On Android, a
reminder that was set or changed on another device only rings once you have opened the app there.

## Once a week, a minute

First sync all devices. Then on each of them, one right after the other: TEST mark > **Save the
diary**. On a computer it goes to your downloads. On an iPhone, tap once more when it's ready, and
choose "Save to Files". Bring the files into a new folder on your computer, then:

```bash
node tools/field-sync/own-test/compare.mjs <folder>
```

It says **"Everything is there"**, or what is missing, on which device and since when. Old files
can stay in the folder: the newest of each device counts. Use the devices offline now and then:
that is what the test is about.

## Something looks wrong

1. Don't reset anything. Save the diary on **every** device, and keep the files.
2. Run the command above with `--no-titles` and send what it prints. Your task titles are in the
   files, so send those to nobody.
3. An error at every sync, an app that doesn't start, or lost work: stop the test and go back.

Known, and no fault: the order of a task's tags; a parent's estimate that is right again after
the next change to a subtask; a deletion on one device takes up to a minute of a timer on the
other with it.

## Back to the normal app

- **Without what you added:** just open the normal app. Nothing has changed there.
- **With everything:** Export Data in the test app, once all devices have synced. In the normal
  app, first Export Data as a safety copy, then Import from File. This **replaces** what is in
  your real account, on all its devices. What you did in the normal app meanwhile is gone then.
- **Clean up:** delete the app (its data on a computer: `SP Field Test` in the folder for app
  data), and [remove the server](server/README.md#stop-or-remove).

## Update

If a fault gets repaired: `git pull && npm ci` in `field-sync-app`, build as in step 2, and
replace the app. In the browser, copy the files to the server again. On Android, use the same
`adb install -r` line, and never uninstall the app: that deletes its data. Your data and the
diary stay. The server: `git pull && docker compose up -d --build` in
`tools/field-sync/server`.
