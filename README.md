# Anoma Intent Backend

A deliberately small API boundary for the Anoma Intent wallet application. The service currently exposes health and market-price reads only. It does **not** custody assets, maintain a wallet ledger, submit transactions or execute intents.

## Implemented endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Service status and explicit capability flags |
| GET | `/api/prices` | Validated upstream market-price data |

## Explicitly unavailable capabilities

These legacy simulated routes return HTTP `410` with code `CAPABILITY_NOT_AVAILABLE`:

- `GET /api/balance`
- `GET /api/txs`
- `GET /api/intents`
- `GET /api/faucet`
- `POST /api/send`
- `POST /api/intent`

The response states that no funds or transactions were changed. The service contains no Alice/Bob sample accounts, fake balances, in-memory transaction history, demo faucet or simulated settlement.

The frontend wallet reads account balances and submits wallet-approved transactions through the connected chain wallet/RPC interfaces. This backend is not a source of truth for those operations.

## Local development

Requirements: Node.js 18 or later.

```bash
npm ci
npm start
```

The API listens on `0.0.0.0:4000` by default. Override the port with `PORT`.

## Configuration

- `PORT`: HTTP listen port (default `4000`).
- `CORS_ALLOWED_ORIGINS`: comma-separated exact origin allowlist. Defaults to the deployed wallet origin configured in the service.

CORS is read-only, does not allow credentials and accepts only GET/HEAD/OPTIONS requests.

## Tests and checks

```bash
npm run check
npm test
```

CI runs the syntax checks and API tests on Node.js 18, 20 and 22.

## Market prices

`GET /api/prices` reads the upstream CoinGecko simple-price endpoint. Upstream errors, malformed payloads and timeouts are mapped to gateway errors without exposing upstream response details.

## Future server-side capabilities

Any future intent/solver, quote, indexing, reconciliation or settlement service must be introduced as a separately versioned capability with authentication, server-enforced authorization, durable state, idempotency and verifiable chain evidence. Do not restore the disabled simulated ledger routes as a substitute.
