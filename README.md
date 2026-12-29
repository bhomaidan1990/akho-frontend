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
docker run --rm -p 3000:80 \
  -e AKHO_BACKEND_URL=http://host.docker.internal:8080 \
  -e AKHO_TOKEN=<backend token> \
  --add-host=host.docker.internal:host-gateway \
  akho-frontend
```

Open http://127.0.0.1:3000. Nginx serves the app and proxies `/api`
and `/ws` to the backend, injecting the token server-side because
browser WebSockets cannot set an Authorization header. Keep the
frontend on localhost or a trusted LAN: anyone who can open it can
use the backend workspace.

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
