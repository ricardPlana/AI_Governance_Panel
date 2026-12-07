# Setup

## Local development

```bash
npm install
cp .env.example .env
npm run db:up     # SQL Server 2022 in Docker, host port 1434
```

`npm run db:down` stops it; `npm run db:reset` destroys the volume and starts clean.

### Everything in Docker

To run the panel without installing the Functions Core Tools, or to see the API exactly as it is
bundled for Static Web Apps:

```bash
cp .env.example .env      # MSSQL_SA_PASSWORD is the only value the stack needs
npm run stack:up          # build + start → http://localhost:5180
npm run stack:seed        # synthetic data, when nothing has been collected
npm run stack:logs        # follow all four services
npm run stack:down        # stop; the database volume is kept
```

| Service | What it is                                                                  | Host port      |
| ------- | --------------------------------------------------------------------------- | -------------- |
| `sql`   | The same container and volume `npm run db:up` starts                        | 1434           |
| `tools` | One-shot: migrations, views, `config:sync`. Shows `Exited (0)` when done    | —              |
| `api`   | `npm run build:api` output on the Azure Functions host image                | 127.0.0.1:7080 |
| `web`   | `vite build` behind nginx: SPA fallback, `/.auth/me`, `/api` with principal | 127.0.0.1:5180 |

`docker/docker-compose.yml` defines it; `docker/app/Dockerfile` has one target per service.

- **It replaces `npm run api` and `npm run dev:web`**, on the same ports — stop those first. Use
  them instead when you want hot reload.
- **Same role switch as `vite dev`:** `AIGOV_DEV_ROLE=Panel.Exec` in `.env`, then
  `npm run stack:up`. nginx refuses to start on any other value. Web and API listen on 127.0.0.1
  only, because neither signs anyone in.
- **Code changes need `npm run stack:up` again** — it rebuilds; nothing is mounted from the host.
  That includes a new KPI, for the same reason `npm run api` needs a restart.
- **Collectors still run on the host** (`npm run collect`, against port 1434 as usual): Power
  Platform and Foundry use the host's `az login`, and tenant credentials stay in the host's `.env`
  rather than in a container.
- `npm run stack:fresh` is `db:fresh` inside the network. `stack:seed` takes the seed's flags:
  `npm run stack:seed -- --days 30 --users 8`.
- SQL Server's memory is capped at `AIGOV_SQL_MEMORY_MB` (default 2048, its minimum). The Docker
  VM needs about 4 GB for the whole stack.

### Ports

Nothing here uses a stack default, because those are the first ports every other project on a
machine also claims — and a dev server that quietly lands on a neighbour's port produces the most
confusing failure available: the app loads and shows somebody else's data.

| Service         | Port | Stack default | Override         |
| --------------- | ---- | ------------- | ---------------- |
| SQL Server      | 1434 | 1433          | `AIGOV_SQL_PORT` |
| Functions API   | 7080 | 7071          | `AIGOV_API_PORT` |
| Vite dev server | 5180 | 5173          | `AIGOV_WEB_PORT` |

All three live in `.env`. The Vite server uses `strictPort`, so it fails rather than hunting for
the next free port — silently moving makes the printed URL and the one you have open disagree.

**Apple Silicon:** the `mcr.microsoft.com/mssql/server` image is `linux/amd64` only and runs under
Rosetta. Azure SQL Edge was the native arm64 alternative and has been retired.

## Seeding a local database

```bash
npm run seed                            # 90 days, 25 users
npm run seed -- --days 30 --users 8     # smaller
npm run seed -- --reset                 # wipe first
```

Runs the real collectors against the committed fixtures, then replays the same payload shapes
across a date range with deterministic jitter. Everything it writes is **synthetic** — structurally
identical to real data, but no number in it means anything.

It exists because a KPI view can be _correct_ (right joins, right grain, no double-count) without
being _right_ (matching what GitHub's UI says). The first is testable against any data; the second
needs a tenant. Seeding unblocks the first.

The data deliberately includes the awkward cases the panel exists to surface: idle seats, agents
with no owner, a zombie agent burning credits with zero sessions, and USD costs that must convert
through `DimFxRate`.

## Switching between synthetic and real data

```bash
npm run db:fresh       # empty the data, keep schema, views and config
npm run collect        # then collect for real
```

**Both writers refuse to run on the other's data.** `npm run seed` and `npm run collect` go through
the same collectors and the same fact builders — that is what makes the seed a faithful rehearsal,
and also what makes a seeded row indistinguishable from a collected one once written. Mixing them
produces a panel whose totals are the sum of invention and fact, with nothing to say so.

So each stamps `panel.DatasetOrigin`, and each stops when it finds the other's stamp:

| Situation                      | Result                                                     |
| ------------------------------ | ---------------------------------------------------------- |
| `collect` on a seeded database | Refuses. Exit 1, names the remedy                          |
| `seed` on a collected database | Refuses — this one contaminates the only copy of real data |
| Either, after `db:fresh`       | Proceeds                                                   |
| Either, with `--force`         | Proceeds, and says loudly that it did                      |

`db:fresh` keeps rates, budgets and capacity: those are configuration restored by
`npm run config:sync`, not something collected.

**The panel says so too.** The catalogue endpoint reports the dataset origin, and the app shows a
banner on every page when the database holds synthetic data — amber for seeded, red for mixed. A
screenshot of a rehearsal circulating as a real figure is the risk that banner exists to prevent.

## Verification

```bash
npm run lint && npm run typecheck && npm test
```

Unit tests never touch the database or the network. Integration tests are named `*.int.test.ts`,
need `npm run db:up` first, and are excluded from CI.

## Credentials

Populate `.env` from `.env.example` as you reach M2. Resolution order at runtime is
`process.env` → `.env` → Azure Key Vault. In production nothing is set locally: Function Apps use
managed identities against Key Vault and Azure SQL.

See [`permissions-matrix.md`](permissions-matrix.md) for what each credential is, why it is needed,
and its blast radius if leaked.

## Running the collectors

```bash
npm run collect:check                # validate credentials, collect nothing
npm run collect                      # every configured surface
npm run collect -- --surface github  # one surface (comma-separated for several)
```

Start with `collect:check`. It connects to each configured surface and stops there, so a
mis-scoped token costs two API calls to discover rather than being found halfway through a run.

**A surface with no credentials is skipped, not failed.** You can bring surfaces online one at a
time. A surface that _is_ configured but cannot connect is a failure and turns the exit code
non-zero, even if the others succeeded — a GitHub outage should not cost you the night's Foundry
costs, but a scheduler still needs to notice.

| Exit code | Meaning                                    |
| --------- | ------------------------------------------ |
| 0         | Everything that was configured ran         |
| 1         | Something failed, or nothing is configured |
| 2         | Bad arguments                              |

A failed collector leaves its watermark untouched, so the next run resumes the same window rather
than skipping it. Re-running after a failure is always safe.

**One run at a time.** A run takes a database lock (`sp_getapplock` on `aigov-collection`) before
it writes anything. A run started while another is going, such as a manual trigger in Azure
during the nightly or a laptop run against the same database, logs `collection skipped` and stops
with exit code 0. The lock lives on the run's own connection, so a run that dies (a host recycled
mid-run) frees it without anyone's help.

**Refused, not failed.** Copilot Studio's tenant collectors (`studio-capacity`,
`studio-environments`) answer 403 until the identity is registered with Power Platform. That is
logged as `collector refused` and does not fail the run. The collector's own state still records
it, so the Health page keeps showing it. Any other status from them, and a 403 anywhere else,
still fails the run.

**SQL statements time out after two minutes**, not the driver's 15 seconds, which a Basic
database exceeds on large MERGEs. A `Request Timeout=` in `AIGOV_SQL_CONNECTION`, in
milliseconds, overrides it.

### Rate limits

All four APIs throttle and they disagree about how to say so. The clients honour `Retry-After` and
`x-ratelimit-reset`, and fall back to jittered exponential backoff. Two details worth knowing:

- **GitHub signals rate limits with `403`, not `429`.** A handler that only retries 429 reports a
  throttle as a permissions error, which looks exactly like a mis-scoped token.
- A wait longer than five minutes is **not** honoured. GitHub's primary limit resets on the hour,
  and sleeping 45 minutes inside a timer-triggered Function gets the invocation killed mid-write.
  Failing fast lets the next scheduled run resume from an intact watermark.

### Logs

One JSON object per line, so Application Insights parses them into queryable fields. Set
`AIGOV_LOG_LEVEL=debug|info|warn|error` (default `info`).

Identifiers are **scrubbed in the writer**: addresses and GUIDs are replaced with stable
pseudonyms before anything is written. `docs/privacy.md` rule 4 is enforced rather than trusted —
logs are the most over-shared artefact a system like this produces.

## Running the API

```bash
npm run db:up && npm run db:migrate && npm run config:sync && npm run seed
npm run api            # Functions host on :7080
npm run dev:web        # Vite dev server on :5180, proxying /api to the host above
```

> **Adding a KPI requires restarting the Functions host.** The registry is compiled into the API
> and read once at start, so a measure added while the host is running is invisible to it and the
> route answers `404 unknown_kpi` — which reads like a code defect and sends you to the registry,
> where the name already is. Vite hot-reloads and hides the asymmetry: the new page renders and
> only its data call fails.
>
> `curl localhost:7080/api/health` reports `kpiCount` and `startedUtc`. If `kpiCount` is behind
> the registry, restart rather than debug.

Endpoints:

| Route                   | Purpose                                             |
| ----------------------- | --------------------------------------------------- |
| `GET /api/health`       | Liveness. Says nothing about the database.          |
| `GET /api/kpi`          | The measures this caller may read, filtered by role |
| `GET /api/kpi/{name}`   | One measure. `?from=&to=&limit=` where applicable   |
| `GET /api/openapi.json` | The spec APIM exports as MCP tools in Phase 3       |

Authorization comes from the Entra App Role in the `x-ms-client-principal` header that Static Web
Apps forwards. To exercise it locally without SWA:

```bash
ADMIN=$(printf '{"userId":"u1","userRoles":["Panel.Admin"]}' | base64)
curl -H "x-ms-client-principal: $ADMIN" http://localhost:7080/api/kpi/budgetStatus
```

### Auth during `vite dev`

The API enforces authorization itself, so with no principal header every request is a 403 and the
dev server shows nothing. Rather than requiring the SWA CLI to see a chart, the Vite config injects
a development principal on the proxy and stubs `/.auth/me`. Both live inside `server`, which the
production build does not include — there is no configuration under which they reach a bundle.

```bash
npm run dev:web                              # as Panel.Admin
AIGOV_DEV_ROLE=Panel.Exec npm run dev:web    # as an executive, 403s and all
```

The second form is worth using before shipping a page: it is the only way to see what an executive
actually gets, including which nav entries disappear.

**A measure that names individuals returns 403 to `Panel.Exec` — not an empty result, and not a
filtered one.** Returning fewer rows would leave the caller believing they had seen everything,
which is a worse failure than being told no. The three personal measures are `idleSeats`,
`reclaimCandidates` and `githubPremiumUsage`.

## Monthly SOP: Copilot Studio credit export

**Why this is manual.** Copilot Studio ships no consumption API at all, and the token-to-credit
conversion is unpublished. Agent-level credit figures exist only inside Power Platform Admin
Center, as a download. This is the gap that justifies the project (PLAN.md §2.3) and, ironically,
the one part of the project that cannot be automated.

**Cadence:** monthly, in the first week, covering the previous month.

1. Sign in to [Power Platform Admin Center](https://admin.powerplatform.microsoft.com) as a Power
   Platform Administrator.
2. **Licensing → Copilot Studio**. Confirm the tenant summary shows both prepaid capacity and any
   pay-as-you-go consumption.
3. Download the **agent-level consumption report** for the previous month. Take the whole tenant,
   not one environment — an environment filter silently excludes agents you may not know exist,
   which is precisely what §5.7's inventory is for.
4. Save it as `ppac-credits-YYYY-MM.csv` **outside the repository**. It contains agent names and
   environment names; `tests/fixtures/raw/` is gitignored if you need somewhere local.
5. Ingest it:

   ```bash
   npm run ingest -- studio-credits ./ppac-credits-2026-07.csv
   ```

6. Confirm the run reported a non-zero row count. `file already ingested` means the exact same file
   was loaded before — harmless, but check you downloaded the right month.

### If the ingest fails

A missing-column error names both what it expected and what the file actually had. Microsoft
reshapes this export without notice, so the fix is usually to add the new spelling to
`COLUMN_ALIASES` in `packages/collectors/src/studio/creditsCsv.ts`. The parser deliberately fails
rather than importing zeroes: a silent zero renders as a collapse in agent activity, which is the
kind of plausible wrong number this panel exists to avoid producing.

### Known limitations

- **Rename fragility.** If the export carries no agent id column, agents are matched by name. An
  agent renamed between exports appears as two agents. The daily export does include an id; the
  monthly one has been seen without.
- **Grain.** A monthly export is stored against the first day of the month, so it will not line up
  with a daily trend. It is still correct for month-over-month comparison.
- **A missed month is a real gap**, not something a later export backfills. PLAN.md §13 promotes
  automating this download if the SOP slips more than once.

## To be completed

- [ ] **M2:** per-surface credential provisioning walkthrough.
- [ ] **M10:** deployment runbook for the Bicep under `infra/`.

## Cowork and Copilot interactions from the Purview audit log

The `m365-copilot-audit` collector reads every Copilot interaction from the Purview audit log
(Graph `security/auditLog/queries`, record type `copilotInteraction`): per person, per day, per
app, per conversation thread, with prompt counts and — for Cowork — the tools used. It is the only
automatic source for Cowork and feeds the Cowork page.

**Permission.** The Graph app needs `AuditLogsQuery.Read.All` (application), with admin consent,
in addition to `Reports.Read.All`. A 403 when the collector starts a search means it is missing.

**It is asynchronous.** A Purview search takes hours — 2½ to 3 on this tenant, regardless of how
many days it covers. So a run never waits: it harvests any search a previous run started that has
finished, then starts the next one. `panel.AuditQuery` holds the searches in flight. On a nightly
schedule the data therefore arrives a day later than the other M365 reports. A search still
running after 24 hours is abandoned and its days are searched again.

**Purview fails some searches, at random.** A search can come back `failed` with no reason given,
and the same window succeeds when asked again. In Azure the first 180-day backfill failed, and a
later search over the same span succeeded. Nothing needs doing about it: the failed search is
dropped, the watermark stays put, and the next run asks for the same window. It costs a day, not
data, and the collector itself does not count it as failed. Only failures night after night are
worth looking into. `panel.AuditQuery` keeps every search with its status.

**First run.** It searches the 180 days Audit (Standard) keeps, less the two oldest, which are
about to expire anyway. The next run, hours later, loads them. To reuse a search that has already finished (for instance one started by hand in
Purview), register it before collecting:

```sql
INSERT INTO panel.AuditQuery (QueryId, Collector, WindowStartUtc, WindowEndUtc, Status)
VALUES ('<query id>', 'm365-copilot-audit', '<start, UTC>', '<end, UTC>', 'succeeded');
```

**What is kept.** Counts only: interactions, prompts, the thread as a SHA-256 hash, the app, the
agent name, the licence type and Cowork tool names. The files and sites a record lists
(`AccessedResources`), message ids and client IP addresses are dropped in the parser. Audit
records hold no prompt or response text.

**What it cannot tell.** Whether a Cowork task was scheduled or started by hand — only the admin
centre export below has that.

## Copilot Credits from Cost Management

Cowork consumes **Copilot Credits**, billed by usage; the audit log above records the activity
but not the credits. The `m365-copilot-credits` collector reads them nightly from the Copilot Cost
Management Graph API (beta): per person and per service per day, per month by funding class
(prepaid, overage, pay-as-you-go), the prepaid balance and the spending policy's limits. It needs
`CopilotCostManagement.Read.All` and `CopilotCostManagement-Reports.Read.All` as **application**
permissions, plus `User.Read.All` to turn the API's user ids into UPNs (on this tenant
`CopilotCostManagement-UserData.Read.All` exists only as a delegated permission and is not needed).

- **First run** reads every day back to 2026-06-30 — about two minutes, slowed by throttling.
  Later runs re-read the last three days, which keep settling after they close.
- **The budget view** projects the month at the last 14 days' pace and says when the policy's
  limit would be reached; past it, the policy blocks consumption for everyone it covers.
- **Euros** need a price per credit in `config/rates.json`, surface `M365Copilot`: unit
  `copilot_credit` for prepaid credits and `copilot_credit_payg` for what is billed on top. Until
  then the panel shows credits and says the euros are unpriced.
- **Off switch:** `AIGOV_COPILOT_COST_API=off` stops the collector without a deploy, should the
  beta API change under it.

The admin centre export below stays as a fallback for a month the API has nothing for. Where both
exist, the API wins.

1. [Microsoft 365 admin centre](https://admin.microsoft.com/) → **Copilot** → **Cost management** →
   **Consumption**.
2. Select **Users & groups**, choose a period — a closed month such as _October 2026_, or _Month to
   date_ — and **Export**. Never _Year to date_: it overlaps every month and is refused.
3. Load it:

```bash
npm run ingest -- copilot-credits ~/Downloads/neptuneconsumptionusers_….csv
```

The file has no period column; the month is read from its last-activity dates and printed back
("loaded as 2026-10 (closed month)"). Pass `--month YYYY-MM` if it cannot tell. Loading a month
again replaces it, so load _Month to date_ whenever you like and the closed month once it ends.
The figures sum every credit-billed service under the spending policy, not Cowork alone.

## Cowork credits by project and conversation

Two collectors feed this, and neither needs a permission the app does not already hold
(`CopilotCostManagement-Reports.Read.All`, `AuditLogsQuery.Read.All`):

- `m365-copilot-sessions` reads each person's credits per session — a session is one Cowork
  conversation, and its credits are what `/cost` shows inside it. Its first run reads back to the
  first credit and takes a few minutes; it saves its place every two weeks of data.
- `m365-cowork-projects` runs a second audit search, for the file operations Cowork makes, and
  from them reads which project and which task folder each conversation worked in. Like the
  interactions search, one run starts it and a later run loads it. A search covers a month at
  most, so **the first load takes about seven runs** — a week of nights, or trigger the collector
  by hand a few times, ten minutes apart. `AIGOV_COWORK_PROJECTS=off` stops it without a deploy.

**What people have to do.** Nothing new if they already work the usual way:

- **One Cowork project per client**, named for the client: `Cliente1`. The project's name is
  what the panel reports under, so spell a client the same way each time (capitals, accents and
  spaces do not matter). Work outside any project is reported as outside any project.
- **One conversation per GAP inside it, with the GAP in the first message** — "GAP01: …". Cowork
  titles the conversation from that message, and the panel reads `GAP<n>` from the title.

What to know about the second point:

- The title reaches the panel only through the folder Cowork makes when a conversation **takes
  or produces a file** (`Cowork/Tasks/<title>-<date>`). A conversation that never touches a file
  still shows under its project with its credits, but with no GAP.
- A project named `<client> - GAP<n>` is read as that client and that GAP, for teams that
  prefer a project per GAP.
- Whether renaming a conversation afterwards renames its folder has not been tested. Get the
  GAP into the first message.

## Exporting the Cowork usage report

The Purview collector above is the automatic source for Cowork. This export adds only the split
between scheduled and user-initiated tasks, which Purview does not record. It exists only in the
admin centre, so it is fed by hand — alongside Copilot Studio credits and GitHub premium requests.

**To export it:**

1. Sign in to the [Microsoft 365 admin centre](https://admin.microsoft.com/).
2. Left navigation → **Copilot**.
3. Under Copilot, select **Cowork**.
4. Open the **Usage** tab.
5. Set the **date range** at the top of the page. It defaults to the last 28 days; the detail table
   goes back to 2026-04-01.
6. Scroll to **Cowork usage details** and select **Export**. A CSV downloads.

Requires a role that can read usage reports — Global Reader, Reports Reader, or Global Admin.

**To load it:**

```bash
npm run ingest -- cowork ~/Downloads/cowork-usage-2026-08.csv
```

The file is identified by content hash, so re-running on the same download is a no-op rather than
a duplicate load. Ingesting anything under `tests/fixtures/` is refused without `--force`, because
fixtures contain invented people and a collected dataset must not be mixed with them.

### If it refuses

The parser fails loudly and prints the header it received when a required column is missing, which
is deliberate: a tolerated rename would produce a table of zeros that reads as "nobody used
Cowork". Send the header line and the columns will be aliased.

**What the export does and does not contain.** Per person: total tasks, scheduled tasks,
user-initiated tasks, active days, last activity date. A task is a conversation thread, and
continuing one does not start another. It carries **no money** — the Copilot Credits a task
consumes are reported separately under Cost Management, so nothing loaded from this file should be
presented as a euro figure.
