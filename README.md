# Axiom Market Operations

Axiom is a database-backed autonomous Polymarket research and trading system. It discovers active markets, reads executable CLOB depth, retrieves dated web evidence through Z.AI, asks GLM-5.2 for calibrated structured analysis, applies deterministic risk rules, and executes through either a paper broker or the official Polymarket CLOB client.

Paper mode is the default. Live mode is deliberately fail-closed.

## Capabilities

- Active-event discovery with closed and non-accepting child markets removed
- Level-2 executable order-book pricing rather than midpoint assumptions
- GLM-5.2 structured analysis with cited Z.AI web-search evidence
- Configurable confidence threshold, defaulting to 60%
- Directional YES/NO and complete-set arbitrage strategies
- Fixed, equity-relative, and fractional Kelly sizing
- Daily, monthly, market, event, correlation, drawdown, and loss-streak limits
- Target-profit, stop-loss, trailing, age, resolution, and AI-reversal exits
- PostgreSQL order, fill, trade, analysis, equity, news, and activity ledgers
- Per-position, cumulative, daily, monthly, category, and equity-curve reporting
- Heartbeat cancellation, kill switch, geoblock checks, and stale-data rejection
- Rich responsive dashboard with strategy profiles and connection diagnostics

## Architecture

```mermaid
flowchart LR
	G[Gamma discovery] --> F[Market filters]
	C[CLOB books] --> F
	F --> S[Z.AI web search]
	S --> A[GLM-5.2 JSON analysis]
	A --> O[Opportunity builder]
	C --> O
	O --> R[Deterministic risk gate]
	R --> P[Paper broker]
	R --> L[Official CLOB client]
	P --> D[(PostgreSQL ledger)]
	L --> D
	D --> X[Exit manager]
	D --> U[Operations dashboard]
```

The model proposes a probability and explains evidence. It cannot bypass the deterministic risk gate. All money and fill calculations use decimal arithmetic, and all displayed metrics are derived from persisted fills and positions.

## Prerequisites

- Node.js 24 LTS or a compatible Node.js version supported by Next.js
- PostgreSQL with TLS when required by the provider
- Z.AI API key with access to `glm-5.2` and web search
- An eligible deployment region
- For live mode only: a funded Polymarket wallet and CLOB API credentials

## Credentials

Use environment variables in production. This repository also understands the existing local `creds.txt` labels and never sends their values to the browser.

```dotenv
DATABASE_URL=postgresql://user:password@host/database?sslmode=require
ZAI_API_KEY=...
ZAI_BASE_URL=https://api.z.ai/api/paas/v4/
```

For live execution, add:

```dotenv
POLYMARKET_PRIVATE_KEY=0x...
POLYMARKET_API_KEY=...
POLYMARKET_API_SECRET=...
POLYMARKET_API_PASSPHRASE=...
POLYMARKET_FUNDER_ADDRESS=0x...
POLYMARKET_SIGNATURE_TYPE=3
```

Never commit `.env*`, `creds.txt`, private keys, API secrets, or passphrases. They are ignored by Git and Docker.

## Setup

```powershell
npm install
npm run db:setup
npm run validate:integrations
npm run dev:all
```

Open [http://localhost:3000](http://localhost:3000). `dev:all` runs the dashboard and worker as separate processes. The worker begins in the stored desired state; use **Start engine** in the dashboard to begin recurring scans.

For dashboard-only development:

```powershell
npm run dev
```

## Validation

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npm run validate:integrations
npm run smoke:paper
npm run smoke:analysis
```

- `validate:integrations` checks PostgreSQL, Polymarket public data, and GLM-5.2 without printing secrets.
- `smoke:paper` creates a temporary market, opens and closes a simulated position, asserts fills/fees/P&L, and removes the fixture.
- `smoke:analysis` selects a current two-sided market, fetches cited evidence, validates GLM JSON output, and stores the analysis.

## Enabling Live Trading

1. Validate paper behavior over a meaningful sample and review calibration, slippage, and drawdowns.
2. Add all five Polymarket credential values to a secure secret store.
3. Use a dedicated, deliberately limited trading wallet.
4. Test the Polymarket connection from **Configuration**.
5. Select **Live** and enable **Acknowledge live capital risk**.
6. Save the profile. The API rejects live mode if credentials are incomplete.
7. Start the worker. It checks geographic eligibility before placing orders.

Live complete-set orders use parallel exact-share FOK submissions. If any leg fails, successful legs are immediately submitted for unwind. Network failure can still create leg risk; keep the autonomous order ceiling and market exposure conservative.

## Safety Model

- Trading defaults to paper and cannot silently switch to live.
- The private key is used server-side only for local EIP-712 signing.
- Heartbeats cancel resting live orders if the worker becomes unresponsive.
- The emergency switch blocks entries and requests cancellation.
- Live requests require geographic eligibility; do not bypass geoblocking.
- Stale books, stale news, ambiguous rules, insufficient independent sources, and excessive spreads fail closed.
- AI output is validated with Zod and cannot directly invoke the broker.
- Arbitrage positions are evaluated and exited as complete sets, not independent legs.

The dashboard has no built-in multi-user identity provider. It binds to localhost in the supplied Docker configuration. Do not expose it publicly without TLS and an authenticated reverse proxy or private network access.

## Docker

Create `.env.local`, then run:

```powershell
docker compose run --rm migrate
docker compose up --build -d web worker
```

The dashboard is available only at `127.0.0.1:3000`. Web and worker use the same image and external database but remain independently restartable.

## Useful Commands

| Command | Purpose |
| --- | --- |
| `npm run dev:all` | Dashboard and autonomous worker |
| `npm run worker` | Continuous worker only |
| `npm run worker:once` | One configured cycle |
| `npm run db:generate` | Generate a migration after schema changes |
| `npm run db:migrate` | Apply committed migrations |
| `npm run db:seed` | Ensure default profile and engine state |
| `npm run test:coverage` | Engine coverage report |

## Dependency Note

The project pins patched `ws` and PostCSS versions. The official `@polymarket/clob-client-v2` currently carries ethers v5 and an elliptic advisory for which no patched upstream release exists. It is isolated to server-side CLOB signing and is not reachable from browser code. Re-evaluate the advisory whenever the official client updates; do not use `npm audit fix --force`, which currently proposes an incompatible SDK downgrade.

## Scope

No strategy can guarantee profit. Confidence is a model estimate, not a promise. Real edge must remain positive after executable depth, taker fees, latency, slippage, correlation, and resolution risk.
