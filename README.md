# akho-frontend

Chat frontend for Akho: React and Vite static app talking to
akho-backend over HTTP and WebSocket. Split from bhomaidan1990/akho
with history preserved. No shared package, no Electron, no computer
control, no LSP.

Contracts in `contracts/` are the vendored runtime subset the chat
uses. `contracts/protocol.json` and `contracts/fixtures.json` are
pinned to an exact akho-backend commit in `contracts/backend.json`
with SHA-256 hashes. `npm run contracts:check` fails when the
vendored files differ from that pinned backend commit. To move the
pin after a backend protocol change, run
`npm run contracts:update -- <backend-commit-sha>` and commit the
updated contract files and pin together.

## Run with Docker

```bash
docker build -t akho-frontend .
docker run --rm -p 3000:80 akho-frontend
```

Open http://127.0.0.1:3000. Nginx serves static assets only; it has
no backend URL, API proxy, or backend credential. In the Akho stack,
Caddy owns both browser entry points (8090 and 8091), routes `/api`
and `/ws` to the backend, and injects the token server-side. The
frontend's port 8091 compatibility URL remains unchanged, but is now
served by Caddy rather than a second proxy configuration.

Runtime config is `public/config.json`: `backendUrl` empty means
same origin through the proxy, `workspaceId` empty means first
registered workspace. It contains no backend token. Nginx injects
`AKHO_TOKEN` server-side for `/api` and `/ws`; browser JavaScript never
receives or sends backend credentials.

## Run locally

```bash
npm ci
npm run dev
```

## Test

```bash
npm run contracts:check
npm run tsc:check
npm test
npm run build
```
