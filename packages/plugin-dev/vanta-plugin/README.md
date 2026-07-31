# Vanta Manager Plugin

Vanta Manager is a Super Productivity side-panel plugin for reviewing Vanta
tests, then manually creating focused remediation tasks.

## Current Scope

- Store Vanta OAuth client credentials in Super Productivity plugin secret storage.
- Request a short-lived Vanta OAuth token before API calls.
- Fetch open Vanta tests through `PluginAPI.request`.
- Show each test's failing entity count and due date.
- Filter by severity and SLA window.
- Create one Super Productivity task per Vanta test.
- Prevent duplicate tasks by storing a `vanta-external-id` marker in task notes.
- Add or reuse a single `Vanta` tag for imported tasks.

## Development

```bash
npm install
npm run build
```

The connection form accepts:

- `VANTA_CLIENT_ID`
- `VANTA_CLIENT_SECRET`
- `VANTA_TOKEN_SCOPE`
- `VANTA_TOKEN_URL`

`VANTA_TOKEN_SCOPE` defaults to `vanta-api.all:read`.
`VANTA_TOKEN_URL` defaults to `https://api.vanta.com/oauth/token`.

The plugin manifest declares `http` access to `api.vanta.com` only. Client
credentials must stay in secret storage and must not be persisted with synced
plugin data.
