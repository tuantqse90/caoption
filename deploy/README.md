# Hosting the app

How the hosted instance runs: the operator service in a container, the built
frontend as static files, and one reverse proxy in front of both so the app and
its API share an origin.

```
 browser ── HTTPS ──▶ Caddy ──┬─ /v1/*  ─▶ 127.0.0.1:7710  operator service (container)
                              └─ the rest ─▶ /opt/caoption/web  (frontend/dist)
```

Nothing here is needed to run the project locally: `just frontend` does that.

## Files

| File | What it is |
|------|------------|
| `Dockerfile` | The operator service. Build context: the repository root, after `just build`. |
| `compose.yml` | Runs it, bound to `127.0.0.1:7710`, with its trade history in `deploy/state/`. |
| `Caddyfile` | The site block: static files, and `/v1/*` proxied to the service (server-sent events unbuffered). |
| `service.env` | Not in the repository. The service's secrets, with the keys of [`off-chain/.env.example`](../off-chain/.env.example). |

## Steps

On a machine with Docker and Caddy, from the repository root:

```bash
just build                                   # writes blueprint/plutus.json and frontend/dist
cp off-chain/.env.example deploy/service.env # fill in the provider key, MNEMONIC, ORACLE_KEY
chmod 600 deploy/service.env
docker compose -f deploy/compose.yml up -d --build
cp -r frontend/dist /opt/caoption/web
# add deploy/Caddyfile to the server's Caddyfile (with your host name), then restart Caddy
```

`MNEMONIC` and `ORACLE_KEY` have to be the ones the instance in
`off-chain/deployments/<network>.json` was deployed with: every trade is
co-signed by that oracle key. With other keys the service deploys an instance
of its own on first start, as `just frontend` does.

## What a public service changes

- **Rationing.** The operator pays for the faucet and for the fee of every
  one-tap trade. On a public network the service limits faucet grants per
  caller and per hour, one-tap trades per owner, and keeps a reserve of ADA for
  settlements and refunds ([`off-chain/src/service/limits.ts`](../off-chain/src/service/limits.ts)).
- **`TRUST_PROXY=1`** (set in `compose.yml`): behind the proxy every request
  comes from the proxy, so the caller is the address the proxy reports.
- **One operator per instance.** Two services with the same keys on the same
  instance spend the same UTxOs and get in each other's way. While the hosted
  one runs, point a local app at it instead of starting another:
  `API_URL=https://<host> just frontend`.
