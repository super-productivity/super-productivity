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

- A 64-bit Linux host (amd64 or arm64) with Docker Compose v2.
- One of:
  - a domain whose DNS points at the host, with ports 80 and 443 reachable from the internet, or
  - a name on your home network, such as `nas.lan`, or the host's IP address.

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

3. Start the stack with your domain or LAN name:

   ```bash
   SUPERSYNC_DOMAIN=sync.example.com docker compose up -d
   ```

   To keep the setting for later commands, put `SUPERSYNC_DOMAIN=sync.example.com` in a `.env` file next to `compose.yaml`.

A public domain gets a Let's Encrypt certificate.
A LAN name or IP address gets a certificate from the server's own certificate authority; see [Trust the server on a LAN name](#trust-the-server-on-a-lan-name).

## Create the owner account

1. Print the server log:

   ```bash
   docker compose logs supersync
   ```

2. Find the block headed `OWNER SETUP` and copy the setup code.
   The code works once, and for 60 minutes; restart the server with `docker compose restart supersync` for a new one.
3. Open `https://<your domain>` in a browser.
4. Enter the code and a name, and create a passkey.

This account is the owner.
Passkeys need a hostname: browsers never offer them on an IP address.

## Connect the app

1. In Super Productivity, open **Settings → Sync & Backup** and click **Set up sync**.
2. Click the server button, enter `https://<your domain>`, and click **Sign in with SuperSync**.
3. In the browser that opens, sign in with your passkey, check that the code matches the one the app shows, and approve the device.
4. Set an encryption password when the app asks for it, and keep it safe.
   The server cannot recover it.

To add another device, repeat these steps on it and enter the same encryption password.

To invite another person, open **Account Settings** on the server page and create an invite link.
Each link creates one account and expires after 7 days.
Send it only to that person: whoever opens it first gets the account.

## Trust the server on a LAN name

Do this once on each device that syncs, before you connect it:

1. Open `http://<your LAN name>/ca`.
2. Compare the fingerprint on the page with the one in `docker compose logs caddy`.
3. Download the certificate and trust it, following the steps on the page for your system.

For the per-system steps and other ports, see [HTTPS certificates](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#https-certificates) in the server README.

## Use your existing reverse proxy

If another proxy already serves ports 80 and 443, leave out the bundled Caddy and let your proxy forward to SuperSync.
Follow [Behind your own reverse proxy](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#behind-your-own-reverse-proxy) in the server README.
It adds a second Compose file and has tested settings for nginx, Nginx Proxy Manager, Traefik, Caddy, and HAProxy.

## Deploy on Coolify, Dokploy, or Portainer

1. Create a Compose stack from `compose.yaml`.
   Paste the file from its raw URL into the platform's Compose editor, or point the platform at the file in the repository.
2. Set `SUPERSYNC_DOMAIN` in the stack's environment variables.

The bundled Caddy publishes ports 80 and 443 and gets the certificate itself.
Coolify and Dokploy run their own proxy on those ports, so the stack cannot start there as it is.
On these platforms, run SuperSync behind the platform's proxy with the [own-proxy recipe](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#behind-your-own-reverse-proxy).
Portainer runs no proxy, so the file works unchanged when ports 80 and 443 are free on the host.

## Pin a release

The file runs `supersync:latest`, which follows the development branch.
To run a release instead, set the image in `.env` and restart:

```bash
SUPERSYNC_IMAGE=ghcr.io/super-productivity/supersync:vX.Y.Z
```

To use Super Productivity in a browser served from your own server, pin `supersync:vX.Y.Z-bundle` instead.
It serves the web app of that release at `https://<your domain>/app/`.

## Update and back up

To update, run in the stack's directory:

```bash
docker compose pull && docker compose up -d
```

The server applies database migrations when it starts.

To back up, stop the stack and copy all its volumes together.
The database cannot be opened without the generated password in the `db-secrets` volume.

## Related

- [SuperSync server README](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#single-file-compose-stack) — every setting of the Compose stack
- [Running without SMTP](https://github.com/super-productivity/super-productivity/blob/master/packages/super-sync-server/README.md#running-without-smtp) — owner, invites, lost passkeys
- [Choose a sync backend](https://super-productivity.com/docs/how-to/choose-sync-backend/) — SuperSync, WebDAV, Dropbox, or a folder
- [Run with Docker](https://super-productivity.com/docs/how-to/run-with-docker/) — the web app container and WebDAV
