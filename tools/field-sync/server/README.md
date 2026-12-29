# A server for the field sync self-test

An ordinary SuperSync server, built from this branch, with field sync on. It has its own
containers, volumes, networks and database. It listens on `127.0.0.1:1910` only; another
port goes into `.env` as `FIELD_SYNC_PORT`. It needs Git and a current Docker Compose. Run
every `docker compose` command below in this folder.

## Beside a real server

Give the test server a name of its own that points to the machine, here
`field.example.com`.

**1. Start it.** The first start takes a few minutes and sets up the database. Errors about
`CONCURRENTLY` in the log are part of that. Then the log shows a setup code. Ctrl+C leaves
the log.

```bash
git clone --depth 1 --branch claude/field-sync-self-test https://github.com/super-productivity/super-productivity.git field-sync-trial
cd field-sync-trial/tools/field-sync/server
echo SUPERSYNC_DOMAIN=field.example.com > .env
docker compose up -d --build
docker compose logs -f field-sync
```

**2. Let the real server's Caddy pass the name on.** In the folder
`packages/super-sync-server` of the **real** server:

```bash
cp Caddyfile Caddyfile.before-field-sync
cat >> Caddyfile <<'CADDY'

field.example.com {
	reverse_proxy field-sync:1900 {
		transport http {
			response_header_timeout 85s
		}
	}
	header -Server
	encode gzip zstd
}
CADDY
docker network connect field-sync-trial_proxy supersync-caddy
docker exec supersync-caddy caddy reload --config /etc/caddy/Caddyfile
```

What this changes on the real server: one block at the end of its `Caddyfile`, and its
Caddy joins one more network. No container restarts. The reload closes the open live-sync
connections once; the apps connect again by themselves. Caddy sees only the test server in
that network, and the test server cannot reach the real database.

- If the real Caddy container is ever made anew, run the `docker network connect` line again.
- Always write into the file with `cat`, as here. Caddy does not see a file that was replaced.
- As long as the block is there, `git pull` on the real server stops if the branch changes
  the `Caddyfile`. Then put the old file back first (see "Remove").

A proxy that runs on the machine itself, without Docker, needs no network: pass the name on
to `http://127.0.0.1:1910` ([examples](../../../packages/super-sync-server/self-host/proxies)).

**3. Make the account.** Open `https://field.example.com`, enter the setup code and a name,
and create the passkey. The page then shows the access token for the app. After that nobody
else can sign up. If the code has expired: `docker compose restart field-sync`.

## On your own computer

The phone reaches it at home, in the same network. Ports 80 and 443 must be free, and the
firewall must let them in. The name is the computer's name with `.local`, in small letters
(on a Mac: `scutil --get LocalHostName`).

```bash
git clone --depth 1 --branch claude/field-sync-self-test https://github.com/super-productivity/super-productivity.git field-sync-trial
cd field-sync-trial/tools/field-sync/server
printf 'SUPERSYNC_DOMAIN=mycomputer.local\nCOMPOSE_PROFILES=home\n' > .env
docker compose up -d --build
docker compose logs -f field-sync
```

Then, on the computer and on the phone, open `http://mycomputer.local/ca` and install the
certificate as the page says. It is valid for this one name only. Make the account on the
computer as in step 3 above. The phone needs no passkey, only the token.

If the phone does not find the name, `.local` does not work in your network. Two other ways:

- **Tailscale** on both, which gives a real certificate and also works away from home. Leave
  out `COMPOSE_PROFILES=home`, use the computer's `….ts.net` name and run
  `tailscale serve --bg 1910`.
- **A USB cable:** `adb reverse tcp:1910 tcp:1910`, and `http://localhost:1910` as the
  server in the Android app. It syncs only while the cable is in.

## The test app in the browser

This server can serve the test app too, at `https://<name>/app/`. Build it on your own
computer, in the root of a checkout, not on the server:

```bash
npm ci
node tools/field-sync/own-test/build.mjs web
```

Copy what is in `.tmp/own-test/web/browser/` into the folder `app` here, and run
`docker compose restart field-sync` once.

The desktop and Android apps need no setting on the server. A web app from another address
does: `CORS_ORIGINS=https://its.address` in `.env`, then `docker compose up -d`.

## Update

```bash
git pull && docker compose up -d --build
```

## Back up

```bash
docker compose exec -T postgres pg_dump -U supersync supersync | gzip > ~/field-sync-$(date +%F).sql.gz
```

To go back to a backup. This deletes what the test server has now. Afterwards log in with
the passkey and give every device the new token: hold or right-click the sync button, enter it
and save. On your own computer, the server also has a new certificate then: first remove the
old one from every device and install the new one, as above.

```bash
docker compose down -v
docker compose up -d --wait postgres
gunzip -c ~/field-sync-2027-01-31.sql.gz | docker compose exec -T postgres psql -U supersync -q supersync
docker compose up -d
```

## Stop or remove

`docker compose stop` pauses it and `docker compose start` continues.

To remove it beside a real server, first undo step 2, in the real server's folder:

```bash
cat Caddyfile.before-field-sync > Caddyfile && rm Caddyfile.before-field-sync
docker exec supersync-caddy caddy reload --config /etc/caddy/Caddyfile
docker network disconnect field-sync-trial_proxy supersync-caddy
```

Then, in this folder. It deletes the containers, the volumes with all data, the networks and
the image of the test server, and nothing else:

```bash
docker compose down -v --rmi local
```

Last, delete the folder `field-sync-trial`. On your own computer, also remove the certificate
from every device.
