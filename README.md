# AI Governance Panel

One panel for what the Microsoft AI estate is used for, by whom, and what it costs: **GitHub
Copilot (Business)**, **Microsoft 365 Copilot** (including Copilot Cowork), **Copilot Studio** and
**Azure AI Foundry**.

These products bill in four units that cannot be added together: premium requests, Copilot
Credits, tokens and licences. The panel collects each one from its own API, normalizes them into
one data model, and reports cost, adoption and governance in euros.

It is self-hosted. You deploy it into your own Azure subscription, it reads your own tenant, and
the data never leaves your database.

## What works today

| Area                  | State                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub Copilot        | Collected nightly: seats, per-user daily activity, organization totals and billed usage.                                                                              |
| Microsoft 365 Copilot | Collected nightly: usage reports, licence assignment, Copilot Credits from the Cost Management API (beta), and interaction counts from the Purview audit log.         |
| Copilot Cowork        | Collected nightly from the audit log, with credits by project. The usage report itself is a manual CSV export.                                                        |
| Copilot Studio        | Agent inventory and tenant credit capacity are collected nightly. **Credits per agent are a monthly manual CSV export**, because Microsoft publishes no API for them. |
| Azure AI Foundry      | The collector exists and is tested against fixtures, but it is **off by default** (`collectFoundry` in `infra/main.bicep`) and deferred to a later phase.             |
| Panel                 | Eleven pages in Spanish and English: summary, one per product, people and licences, cost, clients, attention and collector health.                                    |
| Sign-in and roles     | Entra ID, restricted to your tenant, with two roles enforced by the API.                                                                                              |
| Azure deployment      | Bicep template, helper scripts and two manual GitHub Actions workflows.                                                                                               |

Not built yet, although the plan and some code comments mention them:

- **Retention purge.** The intended retention is 13 months, but no job deletes older data yet.
- **Budget alerts.** `config/alerts.json` is read and validated, but nothing sends alerts. The
  only alert deployed is an email when no collection has succeeded in 26 hours.
- **Agent 365 inventory** and the **MCP server** through API Management.

[`PLAN.md`](PLAN.md) is the original specification and the record of what each API really returns.
[`CHANGELOG.md`](CHANGELOG.md) is the record of what was built.

## Metering, not inspection

The panel attributes AI usage and cost **to named individuals**. That is its purpose, and it
means the panel processes employee personal data. Anyone deploying it should treat it as such and
tell the people it covers.

It measures how much a person used. It never collects what they asked.

- **No prompt or response content is collected or stored.** The Microsoft Graph
  `aiInteractionHistory` endpoint, which returns prompts and responses, is not called. The Purview
  audit log is read for counts, times and tool names only; file names, sites and message ids are
  dropped in the parser.
- **Individual detail depends on the role.** `Panel.Admin` sees named individuals. `Panel.Exec`
  sees aggregates and gets a **403** from the API on per-person measures. The check is in the
  API, not in the menu.
- **Concealed tenants work.** If your tenant conceals user details in Microsoft 365 reports, the
  panel shows stable pseudonymous identities instead of names.
- **Cowork project names are stored as typed.** Conversation titles are not.

[`docs/privacy.md`](docs/privacy.md) has the full position, including what each product can and
cannot attribute to a person.

## How it works

```
timer Function           Azure SQL              HTTP Functions        Static Web Apps
┌──────────────┐        ┌───────────┐          ┌─────────────┐       ┌──────────────┐
│ github       │        │  panel.*  │          │             │       │              │
│ m365         │───────▶│  facts    │─────────▶│ /api/kpi/*  │──────▶│ React        │
│ studio       │ MERGE  │  + dims   │  SELECT  │             │       │ + ECharts    │
│ foundry      │        │ vw_Kpi_*  │          │             │       │              │
└──────────────┘        └───────────┘          └─────────────┘       └──────────────┘
```

- **Collectors** run once a night. Every write is a `MERGE` on a hash of the row's natural key,
  so collecting the same period twice changes nothing.
- **Every KPI is one SQL view.** The API selects from the view and the web app renders it. No
  figure is computed in TypeScript, so a measure cannot differ between two places.
- **The API** serves only views named in a fixed registry, and decides per measure whether the
  caller's role may read it.

The whole project is TypeScript, on Node 22.

## Try it locally with synthetic data

You need Node 22 or later and Docker with about 4 GB of memory. No Azure account and no
credentials are needed.

```bash
npm install
cp .env.example .env      # the defaults are enough
npm run stack:up          # builds and starts SQL Server, the API and the web app
npm run stack:seed        # 90 days of invented data for 25 invented users
```

Open http://localhost:5180. Set `AIGOV_DEV_ROLE=Panel.Exec` in `.env` and run `npm run stack:up`
again to see what an executive sees. `npm run stack:down` stops everything and keeps the database.

The local stack signs nobody in: it serves one fixed development user and listens on
`127.0.0.1` only. Do not expose it on a network.

## Collect from your own tenant

Collectors run from your machine against the same local database, so you can see real figures
before deploying anything.

1. Fill in the credentials for the products you have in `.env`. Each product is optional; one
   without credentials is skipped.
   [`docs/permissions-matrix.md`](docs/permissions-matrix.md) lists every permission, why it is
   needed and what a leak would expose.
2. Replace the synthetic data and collect:

   ```bash
   npm run stack:fresh       # empties the database
   npm run collect:check     # tests each credential and collects nothing
   npm run collect           # the first run backfills what each source still holds
   ```

What each product needs, in short:

| Product               | Credential                                                                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| GitHub Copilot        | Two tokens, deliberately separate: a fine-grained PAT for metrics and a classic PAT with `manage_billing:copilot`.          |
| Microsoft 365 Copilot | An Entra app registration with five Graph application permissions, admin-consented.                                         |
| Copilot Studio        | An identity registered with Power Platform, added as a read-only application user in each Dataverse environment to collect. |
| Azure AI Foundry      | Monitoring Reader and Cost Management Reader on the subscription.                                                           |

[`docs/setup.md`](docs/setup.md) covers the details, the manual CSV exports and the rate limits.

## Deploy to Azure

[`infra/README.md`](infra/README.md) is the full walkthrough, with every command. In outline:

1. **Deploy the template.** `infra/main.bicep` creates the Static Web App, the collector Function
   App, Azure SQL, Key Vault, storage and monitoring. You need Owner on the subscription.
2. **Create the schema.** Run the migrations from your machine, then two SQL scripts that create
   the database users.
3. **Store the GitHub tokens** in Key Vault.
4. **Grant the collector its permissions**: the Graph permissions, which need a Global
   Administrator or Privileged Role Administrator, and the Copilot Studio access.
5. **Create the sign-in app registration** with `infra/scripts/create-login-app.sh`. It needs an
   Application Administrator.
6. **Deploy the code** by running the two workflows in `.github/workflows/` by hand. Nothing
   deploys on push.
7. **Run the first collection** and assign `Panel.Exec` or `Panel.Admin` to people in Entra.

Three things to know before starting:

- **It costs money.** Static Web Apps must be the Standard plan, because tenant-restricted
  sign-in requires it. Azure SQL (Basic by default), the Function App, Key Vault and Log Analytics
  are billed on top.
- **One credential is a password.** The collector and the sign-in use managed identities, and
  GitHub Actions signs in with OIDC. The API is the exception: it runs as Static Web Apps managed
  functions, which cannot hold an identity, so it connects to SQL as a user that can only read
  the KPI views.
- **The deployment was written for one tenant.** It has been run end to end there, on GitHub
  Enterprise Cloud with data residency. Expect to adapt names and regions, and expect step 4 to
  take more than one attempt.

## Development

```bash
npm run lint && npm run typecheck && npm test
```

Unit tests use the redacted payloads in `tests/fixtures/` and never call a live API. Tests named
`*.int.test.ts` need the local SQL Server and run with `npm run test:int`; they refuse to run
against a database that holds collected data.

```
packages/core/        data model, database access, secrets, the KPI registry
packages/collectors/  one module per product
apps/api/             HTTP API (Azure Functions)
apps/collector-host/  nightly timer (Azure Functions)
apps/web/             React and ECharts
db/                   migrations and the KPI views
infra/                Bicep, scripts and the Static Web Apps configuration
config/               rates, budgets and account classification rules
```

[`docs/operations.md`](docs/operations.md) lists the operational rules that were expensive to
learn, and [`docs/kpi-definitions.md`](docs/kpi-definitions.md) defines every measure.

This repository is exported from a private one, so a change made here directly is overwritten by
the next export. Open an issue or a pull request and it is carried over by hand.

## Prior art

Two projects already solve single-product problems well, and neither is replaced here:

- [`github-copilot-resources/copilot-metrics-viewer`](https://github.com/github-copilot-resources/copilot-metrics-viewer),
  the reference GitHub Copilot metrics visualizer.
- [PowerTricks: Copilot Studio Monitor and PPAC Reports Extractor](https://powertricks.io/copilot-studio-governance/),
  for Copilot Studio governance and the PPAC export approach.

What this project adds is the view across products, in one currency.

## License

[MIT](LICENSE)
