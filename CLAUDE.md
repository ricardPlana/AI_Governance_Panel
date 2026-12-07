# AI Governance Panel — Claude Code context

## What this is

Cross-stack AI usage, cost and governance panel for the Microsoft AI estate: **GitHub Copilot
(Business plan)**, **Microsoft 365 Copilot**, **Copilot Studio**, **Azure AI Foundry**, with the
**Agent 365** registry as an optional inventory source.

The core IP is a unified data model that normalizes four incompatible consumption units — premium
requests, Copilot Credits, tokens, licenses — into one €/adoption/governance view.

**Stack:** TypeScript end to end. Timer-triggered Azure Functions collect → Azure SQL → SQL views
→ HTTP-triggered Functions API → React + ECharts on Azure Static Web Apps. Later, API Management
exposes the same API as an MCP server for a Copilot Studio "Governance Agent".

> **Read `docs/operations.md`** — the operational rules that cost time to learn. The local
> database may hold **live tenant data** rather than seed data — check `panel.DatasetOrigin`
> before running anything that deletes rows.
>
> Read `PLAN.md` before starting a milestone. §2 is the verified API dossier for each surface and
> is where every collector quirk is documented.

## Non-negotiables

**Architecture**

- **Every KPI is defined once, as a SQL view** `panel.vw_Kpi_<Name>`. The API selects from the
  view; React only renders. No KPI arithmetic in TypeScript, none in React components. CI asserts
  view ↔ query wrapper ↔ API route parity.
- `RowKey` (SHA-256 of the natural key) is the primary key of every fact table. All writes are
  MERGEs on it, so re-collecting a period converges instead of duplicating.
- Facts carry an explicit `Grain` (`tenant` | `environment` | `agent` | `principal`). Never sum
  across grains — mixing them double-counts. See `PLAN.md` §4 amendment A1.
- Facts carry native `Cost` + `Currency`; `CostEur` is derived through `panel.DimFxRate`. Billed €
  always beats computed € — keep both, distinguished by `CostSource`.

**Privacy (`docs/privacy.md`, PLAN.md §6)**

- **No prompt or response content is ever collected or stored.** The Graph
  `aiInteractionHistory` / `getAllEnterpriseInteractions` endpoint is out of scope entirely.
- **Named per-user attribution is the point of this tool**, and it is role-scoped rather than
  flag-gated: `Panel.Admin` sees individuals, `Panel.Exec` gets a 403 on per-user routes. The
  role check is server-side; hiding a nav item is not a control.
- Tolerate pseudonymized UPNs end to end — the tenant may conceal user details, and the panel
  must work in that mode. That is a design requirement, not a bug.
- Never log identifiers. Use the structured logger, not `console.log` (ESLint enforces this).

**Secrets**

- Resolution order is `process.env` → gitignored `.env` → Key Vault. Never in code, fixtures,
  logs, or committed files.
- GitHub needs **two separate tokens**: a fine-grained PAT for metrics and a classic PAT for
  billing. The client refuses to start if one token carries both — a single god-token is the
  exact failure mode this split prevents.
- Graph app-only auth uses a **certificate**, not a client secret.

**Testing**

- **Never call live APIs from tests or CI.** Use `tests/fixtures/` only.
- Fixtures are captured from live endpoints and **redacted in the same pipeline**, before
  anything touches disk. Never "capture raw then clean up" — the raw file would survive in shell
  history and on disk. Stable pseudonyms (same input → same fake) keep joins working.
- Write tests before parser logic. Integration tests that need SQL are named `*.int.test.ts` and
  are excluded from the CI unit tier.

**Boundaries**

- **Claude never creates Azure resources.** Author Bicep and config under `infra/`; the operator runs
  it. `az` is read-only (`show`, `list`) for verification.
- Local dev infrastructure runs in Docker (`npm run db:up`), never in the cloud.

## API rules that bite

- **`/orgs/{org}/copilot/metrics` is gone** (404 on our host, both tokens) — the whole GitHub
  metrics surface is the NDJSON report family. Only two report names exist:
  `users-1-day` (per user per day — note the **plural**; `user-1-day` 404s) and
  `organization-1-day`. Verified live 2026-08-19; see PLAN.md §2.1 for the payload schema.
- GitHub report endpoints answer **`204` for "no activity that day"** (weekends), `400` beyond
  ~365 days, and `404` for both "no such report" and "no access". Never treat 204 as zero usage.
- The two GitHub tokens are **not interchangeable**: `read:org` reads org reports and is refused
  on enterprise ones; `manage_billing:copilot` reads billing and enterprise reports. Both must be
  SAML-authorized for the org or every Copilot endpoint 403s.
- GitHub metrics lag **2–3 full UTC days**, so collectors re-pull a **4-day sliding window**.
  This is safe only because of `RowKey` idempotency.
- Graph usage reports: `/v1.0/copilot/reports/...` with `version='v2'`. The older `/reports/...`
  path is deprecated. Handle `@odata.nextLink` pagination.
- Copilot Studio has **no per-agent consumption API** we can call (the licensing `resources`
  route answers 403). Agent credits arrive as manually downloaded PPAC CSVs (SOP in
  `docs/setup.md`); the **tenant** month-to-date total does come from the licensing API. This gap
  is a headline reason the project exists — watch §10.
- Studio environments are **discovered** from the Power Platform API. An environment whose
  Dataverse answers 403 is `forbidden` — unknown, never zero agents.
- The Agent 365 Graph packages API is **preview**. Keep it behind a feature flag; the previous
  agent-registry API was retired with ~6 weeks' notice.

## Repo layout

```
packages/core/        data model, DB access, config schemas, getSecret(), typed KPI queries
packages/collectors/  one module per surface + the fixture capture harness
apps/api/             Azure Functions v4 (HTTP), Zod schemas → OpenAPI
apps/collector-host/  Azure Functions v4 (timers)
apps/web/             Vite + React + ECharts, Static Web Apps
db/migrations/        numbered .sql for tables; views/ for vw_Kpi_*
docker/sql/           local SQL Server 2022 (linux/amd64 under Rosetta, host port 1434)
infra/                Bicep + staticwebapp.config.json — authored, never executed
tests/fixtures/       sanitized payloads per surface
```

## Workflow

One milestone per session (`PLAN.md` §8); collectors take 2–3. Start by re-reading `PLAN.md` §2
for the target surface's quirks. Run `npm run lint && npm run typecheck && npm test` before
declaring a milestone done. Any schema change ⇒ new migration + `CHANGELOG.md` entry.

## Environment quirks

- Host is arm64; the SQL Server image is amd64 and runs under Rosetta.
- Host port **1434**, not 1433 — another project already holds the default.
- Node 22 with npm workspaces. No `pwsh`, no `dotnet`, and neither is needed.
