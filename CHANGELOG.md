# Changelog

All notable changes to this project are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versioning follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- **Teams thread ids are redacted from captured fixtures.** Audit records carry a chat thread
  (`19:<id>@thread.v2`) per interaction; it is neither an address nor a GUID, so neither pattern
  in `redactString` saw it and real ids reached `copilot-audit-records.json`. They are now
  pseudonymized to `19:redacted-<hash>@…`, stable so threads still join, the committed fixture is
  re-redacted, and `findLeaks` reports any thread outside that namespace.
- **The capture scripts no longer name the tenant.** What to scrub beyond people — the GitHub org,
  the enterprise slug and anything in `AIGOV_REDACT_LITERALS` — comes from `.env`
  (`scripts/fixture-literals.ts`), and a capture with nothing to scrub refuses to run. Tests that
  used real identifiers as sample input use invented ones.

### Changed

- **`docs/operations.md`** holds the operational rules (numbered as before; code cites them by
  number), the sortable-column rule and the recurring failure this project keeps finding.
  Comments that quoted one tenant's counts describe the scale instead.

### Added

- **Clients and GAPs** (`/clients`) — Cowork credits by client (the project) and GAP (the
  conversation), from the two collectors below. Three screens share a month, quarter or year
  chosen in the URL: every client as a bar of its GAPs with what stayed unassigned beside it, one
  client's GAPs week by week with — for `Panel.Admin` — who worked on it and their conversations,
  and the quality of the attribution step by step with whom to help first.
  - Eight views in `db/views/087_cowork_clients.sql` (`docs/kpi-definitions.md` §5.9), all reading
    one attribution per session, `vw_CoworkSessionAttribution`. The rules the handoff left open
    are decided there: a folder event counts within 120 s of its session; a task folder belongs to
    the session most of its events point at; a session belongs to a client when three quarters of
    its project events are that client's, and is "several clients" otherwise; the GAP comes from
    a `<client> - GAP<n>` project name first and a task folder's title second; a conversation
    that never touched a file stays in its client with no GAP. Sessions before Cowork's first
    file operation, or after the folder collector's watermark, are counted as unknown, not as
    outside a project.
  - The per-person and per-conversation views are `personal`. A registry test reads the
    aggregate views' SQL and fails if one selects a person column.
  - `coworkClients.int.test.ts` pins every rule with one session each, against a scratch
    database.
- **Copilot Credits per session, and which Cowork project and conversation they belong to** —
  the two halves of a breakdown of Cowork credits by person, project and conversation.
  - **Sessions** (`m365-copilot-sessions`, migration 0022, `panel.FactCopilotCreditSession`). The
    Cost Management API breaks a person's day into sessions with their credits and times. One row
    per person, day and session; the session id is kept as a hash. Sessions hold 99.6 to 99.9 % of
    a month's credits from August on and 38 % of July, never more than the day's total. The first
    run reads back to the first credit, two weeks at a time, saving its place after each.
  - **Cowork projects and conversations** (`m365-cowork-projects`, migration 0023,
    `panel.FactCoworkFolderEvent`). A second Purview audit search, for the file operations Cowork
    makes. A session is a Cowork conversation, and Cowork keeps each one in a folder named with
    the very id the cost API reports; the project folder and the task folder a conversation works
    in are written seconds apart from it. So each project or task event is stored with the
    session written nearest to it and the distance in seconds. A project's name is kept as typed;
    of a task folder — which Cowork names from the conversation's title — only a `GAP<n>` is
    kept. File names are never kept and no file is ever opened. A search covers a month at most,
    so the first load takes about seven runs. `AIGOV_COWORK_PROJECTS=off` stops it.
  - The audit collector now runs from a search spec (`collectAuditSearch`), so the two searches
    share the start-then-harvest machinery. The interactions search sends the same request as
    before; a test pins it. A spec can cap the days one search covers, start a few minutes
    before its window, and say which fields of a record to hold while a large search is read.
  - Errors from the Cost Management API mask any object id in the request path before it can
    reach a log: a session request names a person there.
- **Every table sorts, and every table of six rows or more filters.**
  - **Sorting.** A column sorts by its own `sortValue` or, failing that, by the row's value under
    the column's key, which is the value its cell renders. Columns now sort without each page
    wiring them up. Numbers start high to low, text A to Z, yes/no columns order as 0/1.
  - **Filtering.** Tables of six rows or more get a search box. On demand they also get a
    second header row with a filter per column. Text matches without regard to case or accents.
    Number columns also take `>100`, `<=5`, `=12` or `10-20`, in Spanish or English number
    format. A cell with no value never passes a comparison.
  - **Feedback.** A live region reports "12 of 40 rows", and a table the filters empty says so
    instead of vanishing.
  - **Grids.** `PivotGrid` sorts and searches by its first column, which now has a heading.
    When only some children of a row match the search, the row opens to show them.
  - **Where.** The logic lives in `apps/web/src/tableFilter.ts`, with tests.
- **Accessibility pass (WCAG 2.1 AA).** All ten pages pass axe-core in light and dark.
  - `aria-sort` moves from the header button to the `<th>`, where screen readers look for it.
  - A "Skip to content" link is the first Tab stop.
  - The tab lists follow the ARIA pattern: one Tab stop; arrow keys, Home and End move between
    tabs.
  - One focus ring for every control, in a colour that passes 3:1 on every surface. The page
    accent could not be it, because Foundry's amber is 2.2:1 on white.
  - **Status text colours.** Status colours used as text failed 4.5:1: critical was 4.37 on
    the page in light and 3.63 in dark, the Studio green 2.8, and the dark "active" badge 4.39.
    Text now uses `--text-critical`, `--text-good` and `--text-studio`, checked on every surface
    and inside the tinted badges. The status colours stay for marks.
  - **Controls and small text.** Input borders move from 1.6:1 to 3:1 or better
    (`--control-border`). 10 px text goes up to 11 px.
  - **Tables read as rows.** Headers move from muted to secondary ink (4.9:1 to 8:1), cells are
    primary ink, and rows are separated by `--rule` (1.45:1) instead of the chart gridline
    (1.2:1), which made a table read as one grey block.
  - **Credit burn-up chart.** It drew three greys a step apart. This month and its projection
    are now one colour, Cowork's, solid then dashed. Last month is a neutral grey. The latest
    actual day carries a marker and its value. The limit's label uses the text-safe red. The
    Summary's spend burn-up keeps ink, since it spans every product.
- **Line charts across the app.** These were checked with the palette validator over every pair,
  since lines cross.
  - **Three named lines, then "Other".** Only three of the six categorical colours stay
    apart in both themes. Blue and purple are ΔE 13.6 apart with full colour vision; pink and
    green are 5.1 under deuteranopia in dark. `tokens.lines` holds the three, blue, orange and
    green. GitHub spend per person or model drops from five named lines to three plus Other.
  - **M365 adoption.** "Any app" took the status green, which sat ΔE 10 from Studio's green
    on the third app. It is now ink, with three apps after it.
  - **GitHub daily and weekly users.** These were blue and Studio green, as if two products.
    They are now one blue, solid and dashed.
  - **Ingest volume.** It cycled four product colours over every fact table, so several lines
    shared a colour. It now shows the three busiest tables and "Other tables".
  - **Legends.** A line chart's legend draws each line's stroke, so a dashed line is dashed in
    the key too. Square swatches showed only colour, and same-colour pairs had identical entries.
  - **Isolated points.** A point with no neighbour now gets a marker (`markIsolated`). Without
    one, a lone day between gaps was not drawn at all.
- **Budget bars** label their line in the page's language. It was a fixed English "budget" at
  10 px, clipped by the top margin.
- **Three tables were truncated before they reached `DataTable`** (Cost daily, GitHub daily,
  ingest volume), so search and sorting saw only the first 60 or 80 rows. They now pass `limit`,
  which applies after filtering and sorting.

- **Loading states everywhere.** A thin progress bar runs across the top whenever data is being fetched, and `Loading` is a spinner rather than grey text indistinguishable from "No data". Tables, empty states and tiles now wait for the page's first answers before claiming there is nothing to show: a tile shows a placeholder instead of "—", a table a spinner instead of "No rows". This is decided once, in the shared components, so every page and every page added later gets it.
- **Copilot Credits collected nightly from the Copilot Cost Management API** (Graph beta,
  migration 0021, collector `m365-copilot-credits`). Replaces the manual Cost Management export
  for every month the API covers — verified equal to it to the credit for October and November —
  and adds what the export never had: credits per person **per day** back to 2026-06-30, per
  service (Cowork, Copilot code, Work IQ…), per month by funding class (prepaid against overage
  and pay-as-you-go billed on top), the prepaid balance, and the spending policy's limits.
  Application permissions `CopilotCostManagement.Read.All` and
  `CopilotCostManagement-Reports.Read.All`, plus `User.Read.All` to key people by UPN.
  `AIGOV_COPILOT_COST_API=off` switches it off.
- **Credit control on the Cowork page.** `vw_Kpi_CopilotCreditBudget` sets the running month
  against the policy's limit and the prepaid balance: the 14-day pace, the month-end projection,
  the day the limit would be reached, when prepaid credit runs out, euros where a rate is set, and
  an ok / warning / critical status. `vw_Kpi_CopilotCreditBurnup` draws it.
  `vw_Kpi_CopilotCreditFunding`, `vw_Kpi_CopilotCreditsByService`, `vw_Kpi_CopilotCreditsDaily`
  and `vw_Kpi_CopilotCreditSpikes` (days of 2,000+ credits at five times a person's average)
  complete it.
- `npm run capture:credits` captures the redacted `tests/fixtures/m365/copilot-cost.json`.

### Changed

- **Sign-in moves to the panel's own Entra registration, on Static Web Apps Standard** (decided
  2026-11-30; closes H-05). Only this tenant's people can sign in, and only those assigned
  `Panel.Exec` or `Panel.Admin` on the enterprise application — roles live in Entra, not in
  Static Web Apps invitations, so disabling a leaver's account removes their access and there is no
  25-person cap. A new `rolesSource` function, `POST /api/auth/roles`, passes the two panel roles
  through from the token and grants nothing to another tenant, another provider, or when
  `AIGOV_TENANT_ID` is unset. The registration has **no client secret**: it trusts the Static Web
  App's own managed identity (`id-aigov-web`, new in `main.bicep`) through a federated
  credential. `infra/scripts/create-login-app.sh` creates it; the web deploy workflow fills the
  tenant into the sign-in issuer from `AZURE_TENANT_ID` and refuses to ship the placeholder. About
  9 USD a month.

- **Navigation is by product.** The menu was by question — cost, adoption, people, agents — which
  put one product on up to four pages: GitHub's cost per person under _Adoption → GitHub_, Studio
  credits under _Agents_, the totals under _Cost_. It is now _Summary_; _Products_ (GitHub Copilot,
  M365 Copilot, Cowork, Copilot Studio, AI Foundry); _Management_ (people and licences, cost and
  budget, needs attention); _System_. The `/adoption/*`, `/agents` and `/governance` paths redirect.
- **The summary opens on consumption by product.** `vw_Kpi_ProductSummary` gives one row per
  product with its month-to-date spend against last month, its consumption in its own unit (AI
  credits, licences, Copilot Credits against the contracted capacity, tokens), active users and how
  fresh its data is; each row opens the product's page. It replaces the "what changed" card. The
  attention strip on the summary keeps the items a manager acts on (idle seats, zombie and unowned
  agents); unreadable environments, failing collectors and unpriced rows stay on the attention and
  health pages.
- **Cowork has its own page**, apart from M365 Copilot, saying what it will show and that the
  Purview audit collector is pending — rather than the product being absent from the menu.
- **The Copilot Studio page** (formerly _Agents_) gives units with every credit figure, opens the
  agent table on active agents instead of the idle ones, and hides the credit and cost columns while
  no per-agent credits are loaded instead of showing `0 · 0 €` for every agent. Studio's cost reads
  "not priced in €" rather than "not measured": the credits are measured, they have no euro figure.

### Fixed

- **The Cowork page no longer hides credits while the audit log is empty.** It returned early
  when Purview had nothing yet, which is how a new deployment starts, and took the credits — from
  another source entirely — with it.
- **The Purview audit search no longer starts outside the retention.** The start is held two days
  inside what Audit (Standard) keeps. _Corrected 2026-12-01:_ this entry first said Purview fails a
  search that starts beyond the retention, and that this was why the first search in Azure failed.
  That was wrong. Purview fails searches intermittently, with no reason given, and the same 180-day
  window succeeded on a later run. The clamp is harmless and stays, but it fixed nothing. The
  remedy was already there: a failed search is dropped and asked for again on the next run.
- **Two collection runs can no longer overlap.** A manual trigger during the nightly started a
  second run that MERGEd into the same rows. On the Basic database the two blocked each other until
  both timed out. A run now takes a database lock (`sp_getapplock`, owned by a transaction on its
  own connection) before writing. A run that finds it taken logs `collection skipped` and stops
  without failing. A run that dies frees the lock with its connection.
- **SQL statements no longer time out after 15 seconds.** That is the `mssql` default, and the
  Basic (5 DTU) database exceeded it on the first full audit load. The default is now two minutes,
  added to `AIGOV_SQL_CONNECTION` unless it sets its own `Request Timeout=`.
- **A Copilot Studio 403 no longer fails the nightly run.** `studio-capacity` and
  `studio-environments` are refused until the identity is registered with Power Platform, which is
  a standing access decision rather than an outage. They are now logged as `collector refused`, the
  same rule the run already applied to environments whose Dataverse refuses the identity. Their
  collector state still records the failure, so the Health page shows it. Any other status still
  fails the run. Errors now carry the HTTP status as a number (`HttpStatusError`) instead of only
  inside a message.
- **A host shut down mid-collection now says so.** Flex Consumption recycles instances on its own
  schedule. A run cut off that way used to stop logging with no error and no `collection finished`.
  The collector host now logs `host shutting down mid-collection` from the Functions
  `appTerminate` hook, when the shutdown is graceful.

- **The fully loaded cost per GitHub developer was overstated.** `vw_Kpi_GitHubCostPerDeveloper`
  divided Copilot _plus_ the whole Enterprise Cloud bill by Copilot seats, so each Copilot developer
  carried the Enterprise seats of colleagues without Copilot: EUR 42.96 for November instead of
  EUR 36.80. Each product is now divided by its own seats, and the view adds
  `EnterpriseUserMonths`, `EnterpriseEur` and `EnterpriseEurPerSeat`. The idle-seat waste priced
  from it moves the same way.
- **`npm run db:fresh` would fail on a database holding audit or credit data.** `purgeData` did
  not delete `FactCopilotInteraction`, `FactCopilotTool`, `FactCopilotCredit` or `AuditQuery`, so
  deleting `DimPrincipal` hit their foreign keys.

- **Studio environments showed 0 credits where there were no credit data.** `vw_Kpi_StudioEnvironments`
  summed credits with `ELSE 0`, so every environment with sessions read "0 credits"; it is now null,
  and the page hides the column until a PPAC export provides per-environment credits.

- **Agent owners were never read, and every agent counted as owned.** The Dataverse `bots` query
  did not send `Prefer: odata.include-annotations`, so the owner's display name never came back and
  the table showed "—" for all agents; ownership was taken from `_ownerid_value`, which
  Dataverse fills on every row, so the summary said 100 % owned. The annotation is now requested,
  `odataPages` sends request options with every page rather than the first, and an agent owned by
  Dataverse's built-in `SYSTEM` user counts as unowned.

### Added

- **Azure deployment (M10).** `infra/main.bicep` creates the whole estate in one resource group
  in West Europe: Static Web Apps Free (web and API), Azure SQL serverless on the free offer with
  auto-pause, a Flex Consumption Function App for the collectors, Key Vault for the two GitHub
  tokens, identity-only Storage, Log Analytics and Application Insights, and an optional email
  alert when no collection has succeeded for 26 hours. The collectors' only credential is a
  user-assigned managed identity — Graph, Power Platform, Dataverse, ARM, Key Vault, SQL and
  storage all accept it — so no password or certificate is deployed with them. Around the template:
  `infra/sql/create-collector-user.sql`, `infra/scripts/grant-graph-roles.sh` (Graph application
  permissions for a managed identity, which the portal cannot grant), the manual
  `deploy-collector.yml` workflow signing in by OIDC, and the first-deploy runbook in
  `infra/README.md`.
- **`apps/collector-host`:** the nightly timer (`collectNightly`, 03:30 UTC by default) around
  `runCollection`, which moved from `scripts/collect.ts` into `@aigov/collectors` so a laptop run
  and the scheduled one are the same code. A run with any failed collector still writes the rest,
  then fails the execution so the alert sees it. `scripts/bundle-api.ts` became
  `scripts/bundle-functions.ts`, bundling either app (`npm run build:collector`), and CI builds
  both bundles.

- **Who holds a GitHub Enterprise Cloud seat, and whether Copilot sits beside it.** Enterprise
  Cloud is billed per organization member and costs more than Copilot, but billing only gave the count. The `github-members` collector
  snapshots the organization member list daily into `panel.FactGitHubMember` (migration 0020; a
  table of its own because Enterprise rows in `FactLicense` would double every Copilot seat count),
  using the metrics token's `read:org`. `vw_Kpi_GitHubSeatHolders` (personal) classifies each holder
  as Copilot in use, Copilot idle, Copilot removed (seen in the usage reports, seat now gone) or
  Enterprise only, with what their seats cost a month; `vw_Kpi_GitHubSeatSummary` gives the counts
  to everyone and compares members against billed seats. The GitHub page shows both
  in a new _Seats_ card. Only Copilot use is visible — other GitHub activity needs the enterprise
  audit log — so the page proposes a review, never a removal.

- **Copilot Studio use per environment and per agent, from the Purview audit log.** The audit
  log names a Studio agent as `Copilot.Studio.<environment id>-<schema name>` (or
  `Copilot.Studio.Declarative.…` for a declarative agent, which has no environment), so its
  conversations can be counted in every environment — including those whose Dataverse refuses the
  collector, and beyond the ~30 days Dataverse keeps transcripts. `DimAgent.SchemaName` (migration 0019) joins them to the inventory. `vw_StudioAuditActivity` parses the identity;
  `vw_Kpi_StudioEnvironmentActivity` and `vw_Kpi_StudioAgentActivity` give agents used,
  interactions, people and conversations per environment and per agent, with this month's tenant
  credits apportioned by interactions as an explicitly labelled **estimate** (declarative agents
  get none). The Studio page gains both tables, the environment row filtering the agent table.
  Activity found in the log but not in the inventory is labelled as a flow, prompt or deleted
  agent. Agent lifecycle now counts an audit conversation as activity, so an agent in an unreadable
  environment that people use reads as active rather than unknown.
- **Copilot Credits per person per month, loaded from the Cost Management export**
  (`npm run ingest -- copilot-credits <file> [--month YYYY-MM]`, migration 0018). Cowork and the
  other usage-billed Copilot services draw Copilot Credits, which Purview does not record. Until the
  beta Copilot Cost Management Graph API is consented, the admin centre's _Consumption → Users &
  groups_ export is the source. It has no period column, so the month is read from its
  last-activity dates — an export spanning months (year to date) is refused rather than
  double-counted — and the current month loads as month to date. Rows are keyed by person and
  month and a load deletes the month first, so the closed month replaces its month-to-date file.
  `vw_Kpi_CopilotCreditsMonthly` and `vw_Kpi_CopilotCreditsPeople` add a credits block to the
  Cowork page. Credits only — no price per credit is configured.
- **Copilot interactions from the Purview audit log, and a Cowork page built on them**
  (`m365-copilot-audit`, migration 0017). The audit log is the only API that reports Copilot use
  per person per day, and the only automatic source for Cowork, which until now could only be
  loaded from a hand-exported CSV. `panel.FactCopilotInteraction` holds one row per person, day,
  app and conversation thread with interactions, prompts, the licence type and the agent; the
  thread is stored as a SHA-256 hash, so tasks can be counted without keeping a reference to the
  chat. `panel.FactCopilotTool` holds Cowork's tool calls per person per day. A record's accessed
  files and sites, message ids and client IP are dropped in the parser, and audit records carry no
  prompt text. A Purview search takes hours (2½–3 here, unrelated to its length), so the collector
  is asynchronous: each run harvests the searches earlier runs started (`panel.AuditQuery`) and
  then starts the next; one still running after 24 h is abandoned and its days searched again.
  The first load reused a finished 180-day search. `vw_Kpi_CoworkHeadline`, `vw_Kpi_CoworkMonthly`,
  `vw_Kpi_CoworkPeople` and `vw_Kpi_CoworkTools30d` feed the Cowork page, which shows people,
  tasks, prompts, tasks per person, the monthly trend, the tools used and who uses it — including
  7 people using Cowork without an M365 Copilot licence assigned. The Graph app needs
  `AuditLogsQuery.Read.All`. The fixture comes from `npm run capture:audit -- <queryId>`, which
  reads a finished search and trims and redacts in the same step.
- **The whole panel runs locally in Docker.** `npm run stack:up` builds and starts SQL Server, a
  one-shot `tools` container (migrations, views, config sync), the Functions API built exactly as
  `build:api` bundles it for Static Web Apps, and the web build behind nginx standing in for SWA —
  `/.auth/me` and the `x-ms-client-principal` header carry the `AIGOV_DEV_ROLE` principal, as the
  Vite proxy does. It reuses the `db:up` container and volume. `stack:seed` and `stack:fresh` run
  the seed and the purge inside the network. Web and API are published on 127.0.0.1 only, because
  neither signs anyone in. SQL Server's memory is capped (`AIGOV_SQL_MEMORY_MB`, default 2048)
  after the container was OOM-killed on a shared VM. `.gitattributes` pins LF so a Windows
  checkout passes `format:check` and the container's shell script can be sourced.
- **Days a report would not serve are now retried.** `collectUsersDay` logged a refused day,
  advanced past it and never asked again; 2026-07-13 was recovered only after someone noticed a
  credit discrepancy and reset a watermark by hand, and the block turned out to have been
  transient. `panel.CollectorGap` (migration 0016) records each refused unit, the next run requests
  it alongside its planned window in date order, and a day is closed by loading it — including the
  204 that means nobody worked. After `RETRY_LIMIT` attempts it stops being re-requested but is
  never deleted: `vw_Kpi_CollectorHealth` gains `OutstandingGaps`, `ExhaustedGaps` and a status of
  **`incomplete`**, because a collector running green over a history it has given up on is the same
  reassuring-looking figure this project keeps finding. `vw_Kpi_CollectionGaps` lists them.
- **The licence page renders both new measures.** Copilot coverage shows `ActiveWithoutCopilot`
  and `LicenceCandidate` together with the non-people reachable as their own tab and
  each account's classification reason attached, replacing prose that told the reader to do a human
  pass. A new section shows the Office app footprint, with `unmeasured` as a first-class tile and
  tab rather than a fold into "opens nothing".
- **`getM365AppUserDetail` collector** (`m365-app-detail`). Which Office applications each person
  actually opens, which is the counterpart to which Copilot licence they hold. Unlike
  every other M365 report in this project its per-app columns are **Yes/No over the period, not
  dates**, so the parser reads booleans and a `No` means "not in these 30 days" rather than
  "never". Rows land in `panel.FactTenantProduct` at `Kind = 'activity'`, joining entitlement on
  the UPN. Exposed as `vw_Kpi_M365AppFootprint`.
- **Account classification for the coverage list.** `config/account-classes.json` →
  `panel.DimAccountClass` (migration 0015) separates people from meeting rooms, printers, service
  accounts and shared mailboxes; external B2B guests are detected structurally from `#EXT#` rather
  than from config, because that is a Microsoft convention and a hand-kept list would go stale.
  On a real tenant, accounts "active without Copilot" shrank by about two fifths once guests, shared mailboxes, meeting rooms, service accounts and devices were set apart. Both counts are published and every excluded account keeps its row, its class and
  its reason — a list that quietly shrank by a third would be the same defect in a new place.
- **M0 — scaffold.** npm workspaces monorepo, TypeScript strict config, ESLint 9 flat config,
  Prettier, Vitest, and a CI workflow running lint + typecheck + unit tests with no database and
  no live API access.
- `packages/core`: `rowKey()` — the deterministic SHA-256 natural-key hash that makes fact writes
  idempotent under re-collection.
- `docker/sql`: local SQL Server 2022 container (linux/amd64 under Rosetta), host port 1434.
- **M1 — data foundation.** `db/migrations/0001_initial.sql` creates the full §4 model with the
  grain and currency invariants enforced as CHECK constraints; a `GO`-aware migration runner;
  `writeFacts()` upserting on `RowKey`; `CollectorState` read/write; and Zod schemas for
  `rates.json`, `budgets.json` and `alerts.json`.
- **Incremental collection.** `planFetch()` and a per-collector registry describing how each of the
  nine collectors can be incremental — `timestamp` (Foundry metrics, Studio transcripts),
  `date` with a restatement overlap (GitHub, Cost Management), `snapshot` (GitHub seats),
  `reportDate` (M365 rolling report) and `fileHash` (the two manual CSVs).

- **M2 — auth, secrets and fixture capture.** `getSecret()` resolving `process.env` → `.env` →
  Key Vault; Entra clients for Graph (certificate auth), Azure ARM and Dataverse, with an
  `@odata.nextLink` pagination walker; and `connectGitHub()`, which refuses to start unless the
  metrics and billing tokens are genuinely separate.
- **Fixture redaction.** `redactDeep()` pseudonymizes identifiers with stable, recognisable fakes
  so captured payloads still join in tests; `captureFixture()` redacts between the response and
  the disk write, and refuses to write if `findLeaks()` finds anything unredacted.
- **M3 — GitHub Copilot collector.** Seats (snapshot, paginated), org metrics (day-granular with
  a 3-day restatement overlap), per-user NDJSON reports, and a premium-request CSV ingester keyed
  on content hash. Parsers are pure functions tested against fixtures; orchestration wires
  `planFetch` → fetch → parse → dimension upsert → MERGE → watermark.
- `db/migrations/0002_adoption_grain.sql` — extends amendment A1 to `panel.FactAdoption`, which
  had required a `PrincipalKey` and so could not represent GitHub's tenant-level daily
  engagement without inventing a synthetic "tenant" person.
- **M4 — M365 Copilot collector.** The `version='v2'` usage report, parsed from CSV with tolerant
  header matching, working identically whether or not the tenant conceals user details.
  Incrementality is the report's own refresh date: an unpublished report skips the whole fetch.
- **Shared CSV parsing** in `@aigov/core` (`parseCsv`, `resolveColumns`, `cell`), now used by both
  the GitHub premium-request export and the Graph usage report.
- **M5 — Azure AI Foundry collector.** Azure Monitor token metrics (the one truly incremental
  source in the estate) and Cost Management daily actuals with a 7-day restatement overlap.
  Deployments are registered as `Azure`-sourced agents; nothing lands at principal grain, because
  Foundry meters deployments rather than people.
- **Currency conversion (amendment A2) now live.** `loadFxRates`/`toEur` resolve `CostEur` through
  effective-dated `DimFxRate` rows, and leave it null rather than assuming parity when no rate
  covers the date.
- `db/migrations/0003_foundry_units.sql` — adds the `billed_cost` unit and the `Azure` agent
  source, plus a constraint making a billed row with no currency unstorable.
- **M6 — Copilot Studio collector.** Session volume from Dataverse `conversationtranscript`
  (genuinely incremental), agent inventory from `bot`/`botcomponent` written as a dated
  `FactGovernance` snapshot, and the manual PPAC credit export ingested by content hash.
- **`npm run ingest`** — one CLI for both manual exports (Copilot Studio credits, GitHub premium
  requests), with the monthly Copilot Studio procedure documented in `docs/setup.md`.
- **`npm run seed`** — populates a local database with synthetic but structurally real data, by
  running the real collectors against fixtures and then amplifying across a date range with
  deterministic jitter. Includes idle seats, unowned agents, a zombie agent and USD costs, so KPI
  views and charts have the awkward cases to work against.
- **M7 — KPI view layer.** 26 `panel.vw_Kpi_*` views covering §5.1–§5.8, three base views that
  make four incompatible metering units comparable in euros, a registry indexing them, `getKpi()`,
  and `config/*.json` synced into queryable tables by `npm run config:sync`.
- **CI parity check** asserting the registry and `db/views/` agree in both directions, so the
  single-definition rule is enforced mechanically rather than by convention.
- **`npm run test:kpi`** — a third test tier that seeds and then asserts every KPI returns rows.
- **`npm run collect`** — the runner that wires the real auth clients to the collectors. Until now
  every collector took an injected client and only tests injected one, so nothing in the repo could
  reach a tenant. `--check` validates credentials without collecting; an unconfigured surface is
  skipped, a configured one that fails turns the exit code non-zero.
- **Rate-limit handling** honouring `Retry-After` and `x-ratelimit-reset` with jittered exponential
  backoff, wired into every GitHub, Graph, Dataverse and ARM request.
- **Structured logger** writing JSON lines and scrubbing identifiers in the writer, so
  `docs/privacy.md` rule 4 is enforced rather than trusted.
- **M8 — REST API** (`apps/api`). Azure Functions v4 serving `/api/kpi/*` over the KPI views, with
  Entra App Role enforcement, an OpenAPI document generated from the registry, and handlers kept
  independent of the Functions host so the authorization surface is testable without one.
- `infra/staticwebapp.config.json` and `infra/README.md` — SWA route protection and the App Role
  definitions, authored for the operator to deploy.
- **M9 — React + ECharts frontend** (`apps/web`). Eight pages over the KPI API, a validated
  four-hue categorical palette in both light and dark, RAG status that never relies on colour
  alone, and a table view on every chart.
- **`npm run db:fresh`** and mutual guards between seeded and collected data. Both writers stamp
  `panel.DatasetOrigin` and refuse to run on the other's rows, because a seeded row is
  indistinguishable from a collected one once written. The API reports the origin and the app shows
  a banner on every page when the data is synthetic.
- **A read-only database role for the API**, `panel_api_reader` (migration 0011). On the Static
  Web Apps Free plan the API runs as managed functions, which cannot hold a managed identity, so it
  signs in to SQL with a password. The role reads the `vw_Kpi_*` views and `panel.DatasetOrigin` and
  is refused every base table and every write — proven against SQL Server by
  `apiReader.int.test.ts`. View grants live in `db/views/900_api_reader_grants.sql`, re-applied on
  every migrate, so a measure added later is granted without anyone remembering to.
  `infra/sql/create-api-reader.sql` creates the login in Azure.
- **`forbidden.html`**, the page Static Web Apps serves on a 403. The config already pointed there
  but the file did not exist. It names the signed-in account, because the integrated Entra provider
  accepts any Microsoft account and the usual cause is signing in with the wrong one.
- **`npm run build:api`** bundles the API into `apps/api/deploy/`: one file holding the API, core
  and every dependency, plus `host.json` and a `package.json` with nothing to install. SWA builds
  the API folder in isolation and cannot resolve the `@aigov/core` workspace package. Core is
  bundled from source rather than `dist/`, so a stale build cannot ship. Verified by running the
  bundle in the Functions host on Node 22 from a folder with no `node_modules`, signed in as a
  reader-only SQL login: all four functions register, and every route answers correctly per role.
  CI now builds the bundle on every push.
- **`.github/workflows/deploy-swa.yml`** deploys the web build and the API bundle to Static Web
  Apps. Manual dispatch only; it re-runs lint, typecheck and unit tests first.

- **Copilot Studio environments are discovered** from the Power Platform API instead of typed into
  `AIGOV_DATAVERSE_ENVIRONMENT_URLS`, which is now only an optional filter. Every environment is
  recorded in `panel.DimEnvironment` with its access status, so one the collector cannot read shows
  as **unknown** rather than as having no agents (migration 0013).
- **Tenant Copilot Credit capacity** from `/licensing/entitlements/MCSMessages`: monthly
  entitlement and month-to-date consumption, snapshotted daily into `panel.FactCreditCapacity`, with
  `vw_Kpi_StudioCreditCapacity` projecting month-end use. `vw_Kpi_StudioEnvironments` lists every
  environment with its custom and Microsoft-installed agents, sessions and credits. Both are on the
  Copilot Studio page.
- **`DimPrincipal.ClaimedEmail`** (migration 0012) for addresses a person typed themselves, kept
  apart from `Upn`, and `LinkStatus` on `vw_PersonIdentity` and the people page.
- `client.ts` refuses an `Authentication=` value the `mssql` driver would silently ignore.
- **Summary measures** (`db/views/070_summary.sql`): `headlineMtd`, `spendBurnup`, `spendMonthly`,
  `costPerActiveUser`, `adoptionFunnel`, `attentionQueue`, `agentLifecycle` (personal),
  `governanceIndex` and `dataFreshness`. `totalCostMtd` gains `DeltaPct` and `idleSeatCost` gains
  `ReclaimableEurPerYear`. No table changes, so no migration.
- **Bilingual interface**, Spanish by default with an ES/EN switch. Each page owns a typed
  `{ es, en }` dictionary under `apps/web/src/i18n/`, with English bound to the Spanish shape so a
  missing string fails the typecheck. Numbers and dates follow the chosen locale.
- **Summary page** for both roles: month-to-date spend against last month and budget, a cumulative
  burn-up with forecast, cost per active user per surface, seats in use, reclaimable euros per year,
  the adoption funnel, what changed, the governance index and data freshness. Administrators also
  get the **attention queue**, and a **Needs attention** page lists each item in full.
- **Agents page**, replacing the separate Copilot Studio and Governance pages: credit capacity, a
  map of every environment with unreadable ones hatched, lifecycle stages, and agents ranked by
  risk (administrators) or the top credit burners (executives).
- **Data health page**, replacing Ops: freshness per surface, collector health, unpriced
  consumption and ingest volume.

### Changed

- **Navigation is grouped by question** — Summary, Needs attention, Cost & budget, Adoption,
  People & licences, Agents, Data health — instead of one page per data source. GitHub, M365 and
  Foundry become tabs under Adoption. Old paths redirect.
- Six measures that the summary supersedes for an agent (`monthEndForecast`, `activeRatio28d`,
  `agentInventory`, `dataCoverage`, `collectorHealth`, `ingestVolume`) leave the MCP tool list to
  keep it at 30. Their API routes are unchanged.

- **Hosting settled on Static Web Apps Free** (decided 2026-10-10): integrated Entra sign-in with
  invited roles, the API as managed functions on Node 22, and a SQL password for the API as the one
  exception to managed identity. `staticwebapp.config.json` gains `platform.apiRuntime` and an
  anonymous route for the 403 page; `PLAN.md` §3 and `infra/README.md` describe the trade-offs.

- Stack decided against `PLAN.md`'s original proposal: **Azure SQL** replaces file-based Parquet
  storage, **React + ECharts on Static Web Apps** replaces Power BI, and **TypeScript** replaces
  PowerShell 7 throughout. See `PLAN.md` §3.

### Fixed

- **GitHub billing no longer fails, nor bills other organizations to the configured one.** The
  enterprise billing endpoint now splits a SKU's day per organization and per repository, which
  collided on RowKey and failed every month with a primary-key violation. `billingFacts` sums the
  lines of one organization, day and SKU, and labels each row with the organization the line
  names — it used `AIGOV_GITHUB_ORG`'s first entry for all of them, and November 2026 already
  carries two organizations. Monthly totals reconcile to the API to the cent.
- **M365 report periods moved off D30, which Microsoft stopped serving on 2026-11-27.** The trend
  report answered D30 with 400 and now requests D180, which also gives a fresh database six months
  of daily adoption on its first run. The usage detail answered D30 with 502 and now requests D90.
  Its live header gained "Prompts submitted for …" and "Active Usage Days" columns, which are
  period totals and are not parsed yet.
- **Sortable columns order by the figure they display.** `PivotGrid`'s "Last active" reduced its
  cell to the most recent activity in the group and its sort key to `Math.max` — the stalest — so
  the header ordered the table by a number that appeared nowhere on screen. Both now share
  `freshestOf`. `DataTable` had no sorting at all despite identical-looking headers, and now uses
  the same three-state cycle, with absent values last in both directions and truncation applied
  after sorting rather than before.
- **The M365 entitlement views read the entitlement snapshot**, not whatever the newest row in
  `panel.FactTenantProduct` happens to be. That table is written by two collectors dated
  independently, so the day `m365-teams-activity` published ahead of `m365-tenant-products`
  (20260818 against 20260816), `MAX(DateKey)` selected a day carrying no entitlement at all:
  `vw_Kpi_TenantProducts` returned three `teams:*` rows and lost all products including the four
  Copilot SKUs and the unpurchased Copilot Studio trials, and `vw_Kpi_CopilotCoverage` reported
  nobody holding any Copilot, an inflated count of people active without one, and a NULL display
  name for every person. Both collectors were individually correct and every test passed; only the
  overlap was wrong. `0014_tenant_product_kind.sql` adds a `Kind` discriminator — NOT NULL with no
  default, so the next collector to share this table has to declare what it is writing — and the
  views slice on it.
- **A GitHub seat holder could have their usage attributed to a colleague.** The profile email
  that links a GitHub account to a person is user-editable, yet it was stored as `Upn` and merged
  on exact match. It is now `ClaimedEmail`, and links only when it names a directory address that
  no other account claims; two accounts claiming one address are both left unlinked and flagged
  `conflict`. Existing GitHub rows are moved across by migration 0012.
- **Studio transcripts shared one watermark across environments**, so every environment after the
  first started reading where the previous one stopped and skipped its own earlier sessions. State
  is now kept per environment; `CollectorState.Collector` is widened for it.
- **Microsoft-installed Studio agents** (`ismanaged`) are flagged
  and kept out of the inventory, unowned-agent and zombie measures.
- **Zombie agents are only named where sessions were actually readable.** An agent in an
  environment that refused the collector showed credits and zero sessions — the zombie signature —
  while possibly busy. `vw_Kpi_StudioAgentUsage30d` likewise reports sessions as unknown there.
- **Ingesting the PPAC export or collecting sessions erased agent owners.** `upsertAgents` now
  changes `Owner` only when the source knows owners.
- `npm run db:fresh` left `FactTenantProduct` — collected tenant data — behind.
- Docs said the collector's SQL connection uses `Authentication=Active Directory Default`, which
  `mssql` silently treats as SQL authentication. The working value is `Active Directory Integrated`.

- Four defects in the original `PLAN.md` §4 data model, applied before any code was written:
  ambiguous fact grain (A1), missing FX handling (A2), missing collector watermark store (A3),
  and an unspecified store read primitive (A4).
- **`vw_LicenseCostDaily` carries the latest snapshot forward** instead of pricing only days that
  happen to have one. A collector that missed a night made that day free, understating M365
  month-to-date spend 4.5x (EUR 70.70 against a true EUR 322.70).
- **`vw_Kpi_AgentInventory` reads `DimAgent`**, so Azure model deployments appear. It previously
  read `FactGovernance`, which only the Studio collector writes — leaving the largest consumers in
  the estate invisible on the page built to inventory them.
- **M365 Copilot now emits `FactLicense` rows.** Every row of the usage report is an assigned
  licence, and without them §5.1 reported €0 spend for the most expensive surface in the estate —
  there was nothing for the per-seat rate to multiply.
- **`activeRatio28d` counts seated principals**, not every row in `DimPrincipal`. GitHub carries two
  identity namespaces internally (seats key on account id, the premium export keys on login), so
  the original denominator roughly halved the ratio while looking entirely reasonable.
- `findLeaks()` now inspects only _values_ when given a structure, not property names. Dataverse
  OData annotations are named things like `_ownerid_value@OData.Community.Display.V1.FormattedValue`,
  which is indistinguishable from an email address and registered as a false leak on a clean
  fixture. `findLeaksInFile()` parses JSON before scanning; CSV and NDJSON still scan as text.
- Migrations 0002 and 0003 check constraint existence via `sys.check_constraints` rather than
  `OBJECT_ID('CK_...')` — a bare constraint name resolves against `dbo` and returns NULL for
  anything in the `panel` schema, which silently skipped a DROP and made the following ADD collide.
- Privacy posture corrected to match actual intent: named per-user attribution is the primary
  lens for `Panel.Admin`, controlled by role scope rather than by aggregation. `README.md`,
  `docs/privacy.md`, `CLAUDE.md` and `PLAN.md` §6 updated.
- `User.Read.All` removed from the permissions matrix entirely. `User.ReadBasic.All` cannot return
  `department`, and department is out of v1 — so no credential now reads the directory.
