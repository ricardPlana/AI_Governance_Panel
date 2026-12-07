# Operating the panel

The rules below cost real time to learn. Each is enforced somewhere now, but anyone working on the
panel — a person or an agent — should know them before touching collectors, views or tests.

## Operational rules learned the hard way

1. **Adding a KPI needs the Functions host restarted.** The registry is compiled in and read once
   at boot, so a new measure 404s until restart. `/api/health` reports `kpiCount`; if it lags the
   registry, restart rather than debug. The 404 message says so too.
2. **`npm run test:int` and `test:kpi` refuse to run against a database holding collected data**,
   because they delete the rows they own. That guard exists because they once destroyed a
   completed backfill.
3. **`npm run ingest` refuses anything under `tests/fixtures/`** without `--force`. That guard
   exists because testing an ingester end to end wrote invented people into the tenant's data.
4. **Scripts resolve `@aigov/core` from `dist`**, so a source change needs `tsc --build` — which
   `npm run typecheck` performs — before `npm run collect` sees it. A silently stale spec is how a
   column came back NULL on rows that had values.
5. **Never edit a fact-table spec with a first-match replace.** `FACT_LICENSE` and
   `FACT_TENANT_PRODUCT` end in the same three columns; a column meant for one landed on the other
   and would have broken seat collection on the next run. Anchor on `Quantity`, which only
   `FACT_TENANT_PRODUCT` has, and assert the anchor is unique before replacing.
6. **A view over `FactTenantProduct` must state its `Kind`.** Three collectors write to that table
   and each is dated by its own report. `MAX(DateKey)` across the whole table means "whichever
   report published last", which is a question no KPI is asking. See migration 0014.
7. **The integration and KPI tiers cannot run against the live database** (rule 2), so verify SQL
   work against a scratch one: point `AIGOV_SQL_CONNECTION` at `Database=aigov_scratch` in the
   environment — `process.loadEnvFile` does not override an already-set variable, so `.env` will
   not win — then `npm run db:migrate && npm run config:sync` and run the tier. The guard passes
   because a fresh database has no `live` origin.
8. **A manual run in Azure is a request, not a guarantee.** On Flex Consumption,
   `POST /admin/functions/collectNightly` answers 202 and the run can still be lost if the host is
   recycling. A run can also be cut off by drain mode, which is logged as
   `host shutting down mid-collection`. Check for `collection starting` in App Insights before
   waiting on a result. Triggering again while a run is going is harmless: the second run finds
   the run lock taken and logs `collection skipped`. Before the lock existed, two runs deadlocked
   the Basic database. The Windows PowerShell 5.1 `Invoke-WebRequest` needs `-UseBasicParsing`.
   Declining its parse prompt does **not** cancel the request, which is how one trigger once
   became two runs.
9. **The local SQL Server needs its memory capped.** Left alone it sizes itself to the Docker VM,
   and it was OOM-killed once on a 2.9 GB VM shared with other containers.
   `docker/sql/docker-compose.yml` caps it at `AIGOV_SQL_MEMORY_MB` (2048, its minimum).
10. **On Windows, run the backend as containers.** `npm run stack:up` (or `docker compose … up api`)
    needs neither Azure Functions Core Tools nor `apps/api/local.settings.json`; `npm run api`
    needs both.

## Standing decisions

- **Azure AI Foundry is deferred to phase 2.** Its collector is off (`collectFoundry` in
  `infra/main.bicep`) and its budget entry was removed, so it cannot read as €0 of budget, green.

## A rule for sortable columns

A column's sort key must be built from the same reduction its cell renders. `PivotGrid`'s "Last
active" showed the freshest activity in a group and sorted by the stalest, so the header ordered the
table correctly by a number nobody could see. `freshestOf` in `apps/web/src/sorting.ts` exists to
make the two the same expression; use it rather than writing a second reduction beside a cell.

Absent values sort last in **both** directions — they are off the scale, not at an end of it — and
`limit` truncates after sorting, never before.

`DataTable` sorts a column without a `sortValue` by `row[column.key]`. That is right when the cell
renders that field, and it is why most columns need nothing. Give a column its own `sortValue`
when its cell shows something other than `row[key]`: a name built from several fields, or a badge
over a different column. A column whose key matches no field on the rows stays unsortable.

**Text that carries a status uses `--text-critical` / `--text-good` / `--text-studio`, never
`--status-*` or a series colour.** Those are for marks and fall below 4.5:1 as text. Check a new
text colour at 4.5:1 against `--surface`, `--surface-2` and `--page` in both themes before using
it. The 2026-12 accessibility pass did this with axe-core over every page.

**Line charts take at most three named colours, from `tokens.lines`, then "Other" in
`seriesOther`.** Lines cross, so every pair has to stay apart, and only three palette colours do
in both themes. Never colour a series with a status colour, never cycle (`i % n`), and give a
second measure of the same thing the same colour, dashed. Pass `limit` to `DataTable` rather
than slicing the rows yourself, or search and sorting work on the slice.

## The recurring failure this project keeps finding

Nearly every defect found here has the same shape: **a number that is arithmetically correct and
semantically wrong**, where the wrong reading is the reassuring one.

An uncollected surface reading €0 of budget as green. A month inside the credit allowance netting
to zero and looking like no usage. Prompt columns absent from a report summing to "nobody prompts".
Accounts active without Copilot presented as people who need licences, when several are meeting

rooms. Two different definitions of "active" on one page.

More of the same family:

- A `MAX(DateKey)` that picked the wrong report and reported **nobody in the tenant holds Copilot**.
  Note the polarity: this one reads as _bad_ news — a bigger upsell list — and bad news does not
  trip the "too good to be true" reflex, so it survives longer. The check still catches it. Ask
  what the figure would look like if the data were simply missing.
- People absent from the Office app report, one `ISNULL(..., 0)` away from appearing on a list
  headed "holds Copilot, opens nothing".
- A collector reporting a clean green run over a history it had permanently given up on filling.
- A sortable column that ordered the table by a number that was never rendered. The control worked;
  what it sorted by was invisible, which is the same failure wearing a different hat.

None of these throw. Tests pass. The tell is always the same — a zero, or a green, that would be
good news if it were true. When a figure looks reassuring, check what it would look like if the
data were simply missing.
