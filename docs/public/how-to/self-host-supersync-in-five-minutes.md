---
title: Self-host SuperSync in five minutes
type: how-to
domain: super-productivity
---

# Self-host SuperSync in five minutes

> **How-to guide**: Shows how to run your own SuperSync server with one Compose file and connect the app to it.
> Use it when you want your tasks to sync through a server you control instead of the hosted one.

The stack runs SuperSync, PostgreSQL, and Caddy, and generates its own secrets.
It needs no email server.

> [!NOTE]
> Not released yet: the single-file self-host stack ships in the first stable release after v20.3.2.

## What you need

- A 64-bit Linux host with Docker Compose v2, with ports 80 and 443 free.
  The amd64 image is tested; the arm64 image is not yet tested on real hardware.
- A hostname for the server, one of:
  - a domain whose DNS points at the host, with ports 80 and 443 reachable from the internet, or
  - a name on your home network, such as `nas.lan`.

A name that looks public but has no public DNS record, such as `fritz.box` or a `*.ts.net` name, never gets a Let's Encrypt certificate.
For such a name, also add `SUPERSYNC_TLS=internal` to `.env` in step 3, so the server uses its own certificate authority.

Use a name, not an IP address: sign-in uses passkeys, and browsers never offer them on an IP address.

## Start the server

Run these commands on the host:

1. Create a directory for the stack and enter it:

   ```bash
   mkdir supersync && cd supersync
   ```

2. Download the Compose file:

   ```bash
   base=https://raw.githubusercontent.com/super-productivity/super-productivity/master
   curl -fsSLO "$base/packages/super-sync-server/self-host/compose.yaml"
   ```

3. Save your hostname in a `.env` file next to `compose.yaml`, so every later command uses it:

   ```bash
   echo SUPERSYNC_DOMAIN=sync.example.com > .env
   ```

   Choose the name for good: changing `SUPERSYNC_DOMAIN` later makes existing passkeys unusable.
   On a LAN name, it also creates a new root certificate that every device must trust again.
   To run releases instead of the development branch, also add `SUPERSYNC_IMAGE` now, as described in [Pin a release](#pin-a-release).

4. Start the stack:

   ```bash
   docker compose up -d
   ```

5. Check the certificate mode:

   ```bash
   docker compose logs caddy | grep TLS:
   ```

   A public domain shows `TLS: sync.example.com gets a Let's Encrypt certificate`.
   A LAN name shows `TLS: nas.lan uses this server's own certificate authority`.

## Trust the server on a LAN name

Skip this section for a public domain.
On a LAN name, do this once on each device, including the one you use to create the owner account:

1. Open `http://<your LAN name>/ca` and download the certificate.
2. Compare the fingerprint your device shows for the downloaded file with the one in `docker compose logs caddy`.
   The page itself is not protected, so a fingerprint on the page proves nothing.
3. Trust the certificate, following the steps on the page for your system.

For the per-system steps and other ports, see [HTTPS certificates](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#https-certificates) in the server README.

## Create the owner account

1. Print the server log:

   ```bash
   docker compose logs supersync
   ```

2. Find the block headed `OWNER SETUP` and copy the setup code.
   The code works once, and for 60 minutes; run `docker compose restart supersync` for a new one.
3. Open `https://<your hostname>` in a browser.
4. Enter the code and a name, and create a passkey.

This account is the owner.

## Connect the app

1. In Super Productivity, open **Settings → Sync & Backup** and click **Set up sync**.
2. Click the server icon (**Change server**) and enter `https://<your hostname>` as the **Server address**.
3. Click **Sign in with SuperSync**.
4. In the browser that opens, sign in with your passkey, check that the code matches the one the app shows, and approve the device.
5. Set an encryption password when the app asks for it, and keep it safe.
   The server cannot recover it.

To add another device, repeat these steps on it and enter the same encryption password.

To invite another person, open **Account Settings** on the server page and create an invite link.
For invite rules and lost passkeys, see [Running without SMTP](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#running-without-smtp).

## Add Plainspace for shared lists

The same stack can run your own [Plainspace](https://github.com/super-productivity/plainspace), the server behind **Collaborate on Plainspace**.
It needs a second public hostname that points at this host and an SMTP server for sign-in emails.
Add this to `.env` and run `docker compose up -d` again:

```bash
COMPOSE_PROFILES=plainspace
PLAINSPACE_DOMAIN=team.example.com
PLAINSPACE_SMTP_HOST=smtp.example.com
PLAINSPACE_SMTP_FROM=noreply@example.com
```

Apps that sync with this server then sign in to your Plainspace instead of plainspace.org.
Plainspace creates its keys on first start.
Back up the `plainspace-keys` and `plainspace-db-secrets` volumes with the others: without the keys, the stored email addresses cannot be read.
For every setting, see [Plainspace for collaboration](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#plainspace-for-collaboration).

## Use your existing reverse proxy

If another proxy already serves ports 80 and 443, leave out the bundled Caddy and let your proxy forward to SuperSync.
Follow [Behind your own reverse proxy](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#behind-your-own-reverse-proxy) in the server README.
Use one of its proxy recipes: your proxy must keep query strings out of its logs, because released apps still send a long-lived sync token in the WebSocket URL.

## Deploy on Coolify, Dokploy, or Portainer

- **Portainer:** add `compose.yaml` as a stack and set `SUPERSYNC_DOMAIN` in the stack's environment variables.
  Ports 80 and 443 must be free on the host.
  Read the setup code from the log of the `supersync` container in Portainer.
  This is not tested on Portainer yet.
- **Coolify and Dokploy:** these run their own proxy on ports 80 and 443, so the bundled Caddy cannot start there.
  Use the [own-proxy recipe](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#behind-your-own-reverse-proxy) instead.
  It combines several Compose files and is not tested on these platforms.

## Pin a release

The file runs `supersync:latest`, which follows the development branch.
To run releases instead, decide before the first `docker compose up` and add the image to `.env` in step 3:

```bash
SUPERSYNC_IMAGE=ghcr.io/super-productivity/supersync:stable
```

`stable` follows the newest release.
For one fixed release, use `supersync:vX.Y.Z`.
For the web app of that release at `https://<your hostname>/app/`, use `supersync:vX.Y.Z-bundle`.
Both need the first release after v20.3.2 or later, and `-bundle` images do not exist before it.
Older images cannot read the database password or generate the JWT secret this Compose file relies on, so they fail to start.

Never switch an existing install from `latest` to an older release.
`latest` has already applied the development branch's database migrations, which older server code does not expect.

## Update and back up

To update, run `docker compose pull && docker compose up -d` in the stack's directory.
The server applies database migrations when it starts.

To back up, stop the stack with `docker compose stop` and copy all its volumes together; `docker volume ls` lists them under the directory's name.
The database cannot be opened without the password in the `db-secrets` volume.
Keep backups private: `caddy-data` holds the key of your own certificate authority.
Never run `docker compose down -v`: it deletes the volumes.

## Related

- [Single-file Compose stack](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#single-file-compose-stack) — every setting of the stack
- [Running without SMTP](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#running-without-smtp) — owner, invites, lost passkeys
- [Choose a sync backend](https://super-productivity.com/docs/how-to/choose-sync-backend/) — SuperSync, WebDAV, Dropbox, or a folder
- [Run with Docker](https://super-productivity.com/docs/how-to/run-with-docker/) — the web app container and WebDAV
