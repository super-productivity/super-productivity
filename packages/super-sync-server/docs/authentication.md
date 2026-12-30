# Authentication Architecture

SuperSync's production authentication paths are passkeys and emailed magic
links. Successful authentication issues the same long-lived JWT regardless of
the login method. Password creation exists only in the guarded test routes; it
is not a production registration or login flow.

The executable authorities are [`api.ts`](../src/api.ts) for routes and rate
limits, [`auth.ts`](../src/auth.ts) for email tokens and JWT verification, and
[`passkey.ts`](../src/passkey.ts) for WebAuthn ceremonies and recovery. Keep
request and response payload details in those files instead of duplicating them
here.

## Stable Endpoint Purposes

All paths below are mounted under `/api`.

| Method and path                  | Stable purpose                                                                         |
| -------------------------------- | -------------------------------------------------------------------------------------- |
| `POST /register/passkey/options` | Start WebAuthn registration and retain a five-minute process-local challenge           |
| `POST /register/passkey/verify`  | Verify the ceremony and stage the exact credential pending email verification          |
| `POST /register/magic-link`      | Create an unverified email-only account and send its verification link                 |
| `POST /verify-email`             | Consume a verification token and activate the corresponding account or pending passkey |
| `POST /login/passkey/options`    | Start a WebAuthn authentication ceremony                                               |
| `POST /login/passkey/verify`     | Verify the passkey and issue a JWT                                                     |
| `POST /login/magic-link`         | Send an existing verified account a one-time login link                                |
| `POST /login/magic-link/verify`  | Consume the login token and issue a JWT                                                |
| `POST /recover/passkey`          | Send a verified passkey account a recovery link                                        |
| `POST /recover/passkey/options`  | Validate the recovery token and start replacement-passkey registration                 |
| `POST /recover/passkey/complete` | Replace the account's passkeys and invalidate its existing JWTs                        |
| `POST /replace-token`            | Increment the authenticated user's token version and return the sole replacement JWT   |

Authentication request schemas and neutral error responses are defined beside
these routes in [`api.ts`](../src/api.ts).

### Browser sign-in of a new device

A new device signs in through the browser instead of a pasted token. Routes live
in [`connect.routes.ts`](../src/connect/connect.routes.ts), mounted under
`/api/connect`:

| Method and path              | Stable purpose                                                               |
| ---------------------------- | ---------------------------------------------------------------------------- |
| `POST /requests`             | App creates a ten-minute request; returns its id, poll secret and match code |
| `GET /requests/:id`          | Logged-in page reads the device name, platform and match code                |
| `POST /requests/:id/approve` | Logged-in page binds the request to its account and current token version    |
| `POST /requests/:id/cancel`  | Logged-in page denies a pending request, or one it approved but not yet used |
| `POST /requests/:id/poll`    | App polls with its secret; the first poll after approval receives a JWT once |

No token is stored. The claim refuses when the account's token version changed
since approval, so any sign-out in between stops it. Unknown id, wrong secret
and an already used request all answer `expired`.

The page opens as `/?r=<request id>`. Magic-link login and both sign-up routes
accept the same optional `r`; while that request is still pending, the emailed
link carries it, so the email lands on the Connect step even when opened in
another browser. In Connect mode the page never shows the long-lived token.

## Account Activation and Login

### Passkey Registration

The server verifies the WebAuthn registration ceremony but does not immediately
trust the submitted credential. It stores that credential as a
`PendingPasskeyRegistration`, bound to the exact email-verification token. When
that token is consumed, the server atomically verifies the user, deletes any
other pending or active credentials for that account, and promotes only the
credential bound to that link. This is the active architecture recorded in
[ADR #6](../../../ARCHITECTURE-DECISIONS.md#6-passkeys-stay-pending-until-email-verification).

The emailed link disambiguates what it authorizes (#9032): registration returns
a short match code derived from the submitted credential, and `GET /verify-email`
renders a confirmation page showing the account and that match code without
consuming the token. Only the explicit POST confirm activates it, which also
prevents email link prefetchers from verifying the account. Pending registrations
stay independent (ADR #6): a later registration for the same address never
invalidates an already-delivered link.

### Magic-Link Registration and Login

Magic-link registration creates an unverified account with no password or
passkey. Email verification activates it. A separate 15-minute login token can
then be requested and exchanged once for a JWT. Registration, login, and
recovery responses avoid revealing whether an email address already exists.

### Passkey Login and Recovery

Passkey login performs a fresh WebAuthn ceremony and then issues a JWT. Passkey
recovery uses a one-hour emailed bearer token to start a replacement WebAuthn
ceremony. Successful completion deletes the old passkeys, stores the new one,
increments `tokenVersion`, and therefore invalidates the account's earlier
JWTs.

WebAuthn challenges live in a five-minute, process-local map and are consumed by
the corresponding completion request. Multi-instance deployments consequently
need shared challenge storage or sticky routing for each complete ceremony.

### Servers Without SMTP

When `SMTP_HOST` is unset, `TEST_MODE` is off and no verified account has an
email address (`resolvePrivateInstall` in
[`private-install-mode.ts`](../src/private-install/private-install-mode.ts),
decided at start), no email flow can finish, so the server closes them. A
server that lost `SMTP_HOST` but has email accounts fails closed: it stays in
email mode and logs a warning. In private mode, the registration, magic-link and recovery-request routes answer 403 and
the page offers owner setup and invite sign-up instead. Routes live in
[`private-install.routes.ts`](../src/private-install/private-install.routes.ts),
mounted under `/api` on such servers only:

| Method and path                 | Stable purpose                                                               |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `GET /setup/status`             | Whether the server still has no verified account                             |
| `POST /setup/passkey/options`   | Check the setup code and start passkey registration for the owner            |
| `POST /setup/passkey/verify`    | Check the code again, create the owner with its passkey and issue a JWT      |
| `POST /invites`                 | Owner: create a single-use invite link (7 days)                              |
| `GET /invites`                  | Owner: list open invites (id and dates, never the token)                     |
| `DELETE /invites/:id`           | Owner: revoke an invite                                                      |
| `POST /invites/passkey/options` | Check the invite and the name, start passkey registration                    |
| `POST /invites/passkey/verify`  | Use up the invite and create the account with its passkey in one transaction |

- **Setup code:** issued at start while no verified account exists, printed to
  the server log once (the only secret the server logs), held in memory as a
  SHA-256 hash, compared in constant time, valid for 60 minutes, cleared when the
  owner is created or setup is found closed. About 59 bits; each setup route
  allows 10 attempts per IP per 15 minutes, and wrong codes are logged as one
  aggregated line per 10 minutes. Owner creation takes a transaction-scoped advisory lock and re-checks
  that no verified account exists, so two setups cannot both succeed.
- **Invites:** 32 random bytes, stored as SHA-256 only, carried in the URL
  fragment so they never reach a request log or a `Referer` header. Redeeming
  deletes the row in the same transaction that creates the account.
- **Identity:** an account name (`ACCOUNT_NAME_PATTERN`: starts with a letter,
  never contains `@`, never parses as a number) stored in `users.email`, so it can
  never collide with or be reached by an email flow, nor be read as a user id by
  an operator script. Passkey login accepts a name only on such servers.
- **Owner:** the one-row `install_owner` table (its primary key can only be
  `true`), set at owner setup. Deleting the owner's account empties it and
  promotes nobody; `scripts/set-owner.ts --id <n>` names a new one under the setup
  advisory lock and deletes the invites of any earlier owner. Invites only work
  while their creator is the owner. The migration leaves `users` unaltered.
- **Recovery:** the operator prints a recovery link with
  `scripts/passkey-recovery-link.ts`, which feeds the existing recovery routes
  above.

## JWT Lifecycle, Verification, and Revocation

JWTs are signed but are not stored as sessions. Every JWT carries `userId`,
`email`, and `tokenVersion`, and stays valid until `tokenVersion` changes. The
authentication method matters only before issuance; passkey and magic-link
sessions have the same scope and lifetime.

There is deliberately no end date (#12728). The app keeps one token for good and
no released version can renew it, so an end date stops sync on every device.
Tokens issued before this change carry a 365-day `exp`, which the server
ignores. It still honours a shorter one, so the 7-day tokens issued until
mid-February 2026 stay expired. The price is that a leaked token works until the
user picks "Sign out other devices" in the app, recovers the passkey or deletes
the account. End-to-end encryption keeps the tasks unreadable to its holder, but
the token can delete the data on the server.

Token verification checks the signature and then confirms that the account
still exists, is verified, and has the same `tokenVersion`. To avoid a database
read on every request, those account fields are cached for 30 seconds in a
bounded, process-local auth cache. Account deletion, verification, token
replacement, and recovery invalidate the local cache beside their database
writes.

This means revocation is immediate on the process that performs the write, but
not across independent replicas: another process can continue accepting a
previously cached token until its entry expires, for at most the remaining
30-second TTL. A multi-instance deployment must add shared invalidation (or a
stronger centralized verification design) if it requires immediate global
revocation. Routing all requests for an account consistently can reduce the
window but does not replace shared invalidation as a general guarantee.

`POST /api/replace-token` increments `tokenVersion`, invalidating all prior JWTs
for the account, and returns a new JWT with the new version. Selective
per-device revocation is not implemented.

The cache implementation and its single-replica constraint live in
[`auth-cache.ts`](../src/auth-cache.ts); JWT verification and version writes
live in [`auth.ts`](../src/auth.ts).

## Email Tokens Are Bearer Secrets

Verification, magic-login, and passkey-recovery tokens are random 32-byte values
stored as plain strings. They are cryptographically unguessable, time-limited,
and consumed with guarded database updates so the same token cannot complete
the flow twice. Current lifetimes are 24 hours for email verification, 15
minutes for magic login, and one hour for passkey recovery.

Those limits reduce exposure; they do not make plaintext tokens low-value. A
magic-login token grants a JWT, and a recovery token can replace the account's
passkeys. Consuming a passkey-registration verification token activates the
credential already bound to that token, so an attacker who staged a credential
they control and then obtains the corresponding email token can gain ongoing
account access. Database dumps, application logs, and proxy logs containing
unexpired tokens must therefore be treated as credential exposure.

Plaintext storage is a current known limitation. A stronger design would store
only token digests and compare the digest of a presented token, preserving
lookup and one-use semantics without leaving usable bearer values in the
database.

## WebSocket Token Transport

Authenticated HTTP endpoints receive the JWT in the bearer authorization
header. Browsers can't set headers on a WebSocket handshake, so its credential
goes in the URL, which reverse proxies log by default:

- **Current clients** call `POST /api/sync/ws-ticket?clientId=<id>` with the
  bearer JWT and open the socket with `?ticket=<ticket>`. A ticket is an HMAC
  (key derived from `JWT_SECRET`) over user, token version, client ID and an
  expiry 30 seconds out. It is accepted once per process, only with the client
  ID it was issued for, and only while the token version is still current, so on
  a single instance a ticket copied from an access log is worthless (multiple
  replicas: see the README's Multi-Instance section). It never verifies as a JWT.
  An expired or reused ticket closes the socket with the retryable `4001`; a
  revoked account closes it with `4003`.
- **Released clients** still send the full-access JWT as the `token`
  query parameter. The server keeps accepting it so their live notifications
  keep working. It can be retired once a client version floor excludes them
  (see `src/sync/ws-ticket.ts`).

Production deployments must use HTTPS and WSS. Until released clients are
retired, and because login and recovery pages carry one-use credentials in their
URL, reverse-proxy access and request failure/error logs can still record
credentials in request URIs and headers. Every such setup must omit sensitive
query values and token-bearing `Referer` headers from both
log paths. Login and recovery pages must emit
`Referrer-Policy: no-referrer`; otherwise their same-origin script and API
requests can repeat the credential-bearing page URL in a logged header. The
[bundled Caddy configuration](../Caddyfile) replaces the complete logged query
suffix, drops `Referer` from both Caddy log paths, and sets that policy. Custom
proxy and logging configurations must provide equivalent protection. The
application error logger independently replaces its complete query suffix, so
malformed requests cannot bypass the proxy filter through application logs.

## Security Properties and Current Limits

| Concern                      | Current implementation                                                                 |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| JWT signing                  | HMAC-SHA256 secret with a minimum length of 32 characters                              |
| JWT lifetime                 | No end date; valid until `tokenVersion` changes                                        |
| Whole-account revocation     | `tokenVersion` increment, subject to the cross-replica cache window described above    |
| Passkey verification         | WebAuthn origin, RP ID, challenge, credential signature, and counter checks            |
| Email enumeration resistance | Neutral registration/login/recovery responses and dummy passkey options                |
| Email bearer-token entropy   | 32 random bytes                                                                        |
| WebAuthn challenge storage   | Five-minute process-local map; not multi-instance-safe without affinity/shared storage |
| Per-device JWT revocation    | Not implemented                                                                        |
| Refresh-token separation     | Not implemented                                                                        |

Set `JWT_SECRET` to a strong random value of at least 32 characters. WebAuthn
deployment identity is controlled by `WEBAUTHN_RP_NAME`, `WEBAUTHN_RP_ID`, and
`WEBAUTHN_ORIGIN`; production origins must use HTTPS.
