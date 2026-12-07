# KPI definitions

Every measure in PLAN.md §5 is defined **once, as a SQL view** under `db/views/`. The API selects
from the view, React renders the result, and Phase 3's MCP tools call the same routes — so a
measure cannot drift between consumers. `packages/core/src/kpi/registry.ts` indexes the views and
adds no arithmetic; a CI test asserts the registry and the SQL agree in both directions.

Views are re-created on every deploy (`CREATE OR ALTER`), not version-tracked like migrations. A
view is code over a stable schema; versioning it would mean a migration per wording change.

```bash
npm run db:migrate     # schema + views
npm run config:sync    # config/*.json -> DimUnitRate, DimFxRate, DimBudget, DimCapacity
npm run seed           # synthetic data to develop against
npm run test:kpi       # seeds, then asserts every KPI returns rows
```

## Three rules that apply to every measure

**1. Never sum across grains.** `FactConsumption` holds rows at tenant, environment, agent and
principal grain, and `FactAdoption` at tenant and principal grain. GitHub reports aggregate
engagement _and_ per-user engagement for the same days, from different endpoints. Any measure that
does not filter to one grain roughly doubles, and still returns a plausible number.

**2. Billed € beats computed €, structurally.** `vw_CostAttributed` enforces it: within a scope
(surface, day, agent-or-principal), if any billed row exists, computed rows in that scope are
excluded. This is not defensive coding — Foundry emits token rows _and_ a billed-cost row for the
same deployment-day, and the moment someone adds a token rate to `rates.json` to see what list
price would have been, every Foundry euro would otherwise be counted twice.

**3. Absent is not zero.** A missing rate leaves `AmountEur` null, not 0; an agent with no sessions
gets a null credits-per-session, not 0; a day GitHub suggested nothing gets a null acceptance rate,
not 0%. Zero is a measurement. `vw_UnpricedConsumption` exists so the gap is visible rather than
silently deflating a total.

## Base views

| View                     | Meaning                                                                                                                                                  |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vw_ConsumptionEur`      | Every consumption row with one euro amount, from billed data or quantity × dated rate × dated FX. Carries `AmountSource` ∈ billed / computed / unpriced. |
| `vw_CostAttributed`      | The subset of priced rows that may be summed — rule 2 above.                                                                                             |
| `vw_LicenseCostDaily`    | Per-seat spend, which is not consumption. The monthly fee spread across the days of its own month.                                                       |
| `vw_CostAll`             | `vw_CostAttributed` + `vw_LicenseCostDaily`. Every cost measure reads this.                                                                              |
| `vw_UnpricedConsumption` | What the totals are **not** counting, and why.                                                                                                           |

> Licence cost needs its own view because nobody _consumes_ a licence — they hold one, so no
> collector emits a usage row for it. Without `vw_LicenseCostDaily` the Overview reported €0 for
> M365 Copilot: the most expensive surface in the estate, and the most obviously wrong number on
> the page.

## §5.0 Summary

Every measure here reads views that already exist, so the summary cannot disagree with the page a
reader drills into.

| KPI                 | View                       | Notes                                                                                                                                                                      |
| ------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `headlineMtd`       | `vw_Kpi_HeadlineMtd`       | One row. The change against last month uses **only surfaces that had spend last month**; the budget is the sum for **measured** surfaces only.                             |
| `spendBurnup`       | `vw_Kpi_SpendBurnup`       | Cumulative per day of month. The forecast is the same linear projection as `monthEndForecast`, so the line ends on the forecast tile.                                      |
| `spendMonthly`      | `vw_Kpi_SpendMonthly`      | Twelve months. `SurfacesWithCost` tells a newly collected surface apart from growth.                                                                                       |
| `costPerActiveUser` | `vw_Kpi_CostPerActiveUser` | Per surface, 28 days and the 28 before. **Never blended**: with concealed identities one person is two principals, and a smaller cost per person would be wrong good news. |
| `adoptionFunnel`    | `vw_Kpi_AdoptionFunnel`    | Seated → active 28d → habitual (active in ≥3 of the last 4 weeks). Seated principals only. Null where a surface has no per-user activity.                                  |
| `attentionQueue`    | `vw_Kpi_AttentionQueue`    | One row per item, even at zero. A **NULL count means the check could not run** (anomalies exist for Foundry only), and the UI shows it grey, never as clear.               |
| `agentLifecycle`    | `vw_Kpi_AgentLifecycle`    | **Personal** (names owners). Active / zombie / idle, or **unknown** where the environment is unreadable. Draft and disabled need fields the inventory does not store yet.  |
| `governanceIndex`   | `vw_Kpi_GovernanceIndex`   | Shares are over agents whose state is known; dividing by all agents would blame the estate for the collector's missing access.                                             |
| `dataFreshness`     | `vw_Kpi_DataFreshness`     | Newest day with facts per surface, collector health, the age of the last manual import, and Studio environment coverage.                                                   |

## §5.1 Overview

| KPI                | View                      | Notes                                                                                                                             |
| ------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `totalCostDaily`   | `vw_Kpi_TotalCostDaily`   | Cost per surface per day.                                                                                                         |
| `totalCostMtd`     | `vw_Kpi_TotalCostMtd`     | Compares against the **same elapsed days** of the prior month, so a comparison on the 3rd is not a full month against three days. |
| `monthEndForecast` | `vw_Kpi_MonthEndForecast` | Linear, and labelled as such. Wrong across a month boundary and wrong for a ramping surface.                                      |
| `budgetStatus`     | `vw_Kpi_BudgetStatus`     | RAG against `config/budgets.json`. A surface with no cost rows reports **`unknown`**, never `green` — see below.                  |
| `activeRatio28d`   | `vw_Kpi_ActiveRatio28d`   | **Denominator is seated principals, not `DimPrincipal`.** See below.                                                              |

> `budgetStatus` distinguishes **not measured** from **nothing spent**. A budgeted surface with no
> cost rows at all yields `MtdEur = NULL`, `PctOfBudget = NULL`, `HasData = 0` and `Rag = 'unknown'`,
> and the Overview draws no bar for it. The trap it avoids is that `LEFT JOIN` plus
> `COALESCE(…, 0)` renders an uncollected surface as €0 of its budget — 0%, green, comfortably
> under. That is the most dangerous wrong number the panel can produce, because it looks like good
> news and so nobody investigates. It applies well beyond deferred surfaces: a collector that has
> been failing for a week produces exactly the same empty result.
>
> The corollary is in `config/budgets.json` — **do not budget a surface you are not collecting.**
> Azure AI Foundry is deferred to phase 2 and therefore has no entry; add one when its collector
> runs. `npm run config:sync` deletes budgets removed from the file, so the table follows.

> `activeRatio28d` is counted **per surface and never blended**. A GitHub login and an Entra object
> id are different identity namespaces; one human with both is two principals. Worse, GitHub alone
> has two namespaces internally — the seats endpoint keys on account id, the premium-request export
> keys on login — so counting every row in `DimPrincipal` roughly halved the ratio while looking
> entirely reasonable. Cross-surface resolution is what `DimPrincipal.PersonKey` is reserved for.

## §5.2 Licence efficiency

| KPI                 | View                       | Notes                                                                                                                                                   |
| ------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idleSeats`         | `vw_Kpi_IdleSeats`         | **Personal.** Latest snapshot only — `FactLicense` accumulates a dated snapshot per run, so summing across days counts each seat once per day observed. |
| `idleSeatCost`      | `vw_Kpi_IdleSeatCost`      | Monthly euro cost of seats idle >28 days.                                                                                                               |
| `reclaimCandidates` | `vw_Kpi_ReclaimCandidates` | **Personal.** Named individuals.                                                                                                                        |

## §5.3 GitHub Copilot

| KPI                       | View                             | Notes                                                                                                                                 |
| ------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `githubEngagementDaily`   | `vw_Kpi_GitHubEngagementDaily`   | Tenant-grain rows only.                                                                                                               |
| `githubAcceptanceRate28d` | `vw_Kpi_GitHubAcceptanceRate28d` | Total acceptances ÷ total suggestions, **not** the mean of daily rates — averaging ratios weights a quiet Sunday like a busy Tuesday. |
| `githubBreakdown28d`      | `vw_Kpi_GitHubBreakdown28d`      | Engaged users by language, editor, model.                                                                                             |
| `githubPremiumUsage`      | `vw_Kpi_GitHubPremiumUsage`      | **Personal.** vs the allowance in `config/budgets.json`. Only requests beyond the allowance count as overage.                         |

## §5.4 M365 Copilot

| KPI                | View                      | Notes                                                                                                                 |
| ------------------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `m365ActiveByApp`  | `vw_Kpi_M365ActiveByApp`  | Most recent report only — it is a rolling 28-day aggregate, so summing snapshots counts the same activity repeatedly. |
| `m365PromptVolume` | `vw_Kpi_M365PromptVolume` | Includes the pseudonymized user count.                                                                                |
| `m365HabitCohort`  | `vw_Kpi_M365HabitCohort`  | Weeks active out of the last four snapshots.                                                                          |
| `m365AppFootprint` | `vw_Kpi_M365AppFootprint` | Which Office apps each person opens, against the Copilot products they hold. See the trap below.                      |

## §5.5 Copilot Studio

| KPI                   | View                         | Notes                                                                                                                             |
| --------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `studioAgentUsage30d` | `vw_Kpi_StudioAgentUsage30d` | Credits-per-session is **null** when an agent had no sessions — a zombie agent is exactly the case where 0 would read as healthy. |
| `studioPrepaidRunway` | `vw_Kpi_StudioPrepaidRunway` | Prepaid balance ÷ 28-day average burn, with projected exhaustion and RAG.                                                         |

**Not implemented:** §5.5's abandonment and resolution proxies. Both require counting conversation
turns, which requires reading `conversationtranscript.content` — the literal prompts and responses,
excluded by `docs/privacy.md` rule 1. They are absent rather than approximated from something else,
because a plausible wrong number is worse than a missing one. Promoting them is a decision about
the privacy rule, not a parsing gap.

## §5.6 Azure AI Foundry

| KPI                           | View                                 | Notes                                                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `foundryDeploymentDaily`      | `vw_Kpi_FoundryDeploymentDaily`      | Tokens and billed euros per deployment.                                                                                                                                                                                   |
| `foundryCostPerMillionTokens` | `vw_Kpi_FoundryCostPerMillionTokens` | The efficiency measure.                                                                                                                                                                                                   |
| `foundryAnomaly`              | `vw_Kpi_FoundryAnomaly`              | >3σ above the 28-day mean, **excluding the day under test from its own baseline**, and requiring ≥14 observed days — with a handful of points the standard deviation is meaningless and every second day looks anomalous. |

> Foundry contributes **no per-person data at all**. It meters deployments, and the credential
> calling one is normally an application rather than a human. Every Foundry row is `Grain='agent'`.

## §5.7 Governance & inventory

| KPI                  | View                        | Notes                                                                                                                                                    |
| -------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentInventory`     | `vw_Kpi_AgentInventory`     | **Read per source.** Since migration 0003 "agent" spans Copilot Studio agents _and_ Azure model deployments; a blended count answers no useful question. |
| `agentsWithoutOwner` | `vw_Kpi_AgentsWithoutOwner` | Includes **how long** — a new unowned agent is paperwork, a two-month-old one is a governance failure.                                                   |
| `zombieAgents`       | `vw_Kpi_ZombieAgents`       | Credits with zero sessions in 30 days. Studio only: Foundry has no session concept, so flagging one would be an artefact of the query.                   |
| `dataCoverage`       | `vw_Kpi_DataCoverage`       | GitHub gets a 72-hour freshness allowance because its metrics genuinely lag 2–3 UTC days; a permanently red indicator is one nobody reads.               |

## §5.8 Ops & data quality

| KPI               | View                     | Notes                                                                           |
| ----------------- | ------------------------ | ------------------------------------------------------------------------------- |
| `collectorHealth` | `vw_Kpi_CollectorHealth` | Watermark, last success, failures, gap counts and status per collector.         |
| `collectionGaps`  | `vw_Kpi_CollectionGaps`  | Every unit a collector could not load, and whether it is retrying or exhausted. |
| `ingestVolume`    | `vw_Kpi_IngestVolume`    | Rows per fact table per day, so an ingest that silently halves becomes visible. |

## Scope and the role boundary

Each KPI declares `scope: 'aggregate' | 'personal'` in the registry. `personal` measures name
individuals and the API refuses them to `Panel.Exec` (M8). The flag lives next to the view rather
than being inferred at the route layer, because a measure mis-marked as aggregate would be served
to Exec silently — and a role boundary that fails open is not a boundary.

Currently personal: `idleSeats`, `reclaimCandidates`, `githubPremiumUsage`, and the Cowork people,
conversation and attribution lists in §5.9, among others the registry marks.

## Validation status

These views are **correct** against seeded data — joins, grain filters and deduplication are
asserted by `npm run test:kpi`. They are not yet **right**: no number has been checked against a
real tenant, because no credentials exist. The two are different claims and only the first is made
here.

## §5.3a GitHub cost management (the CFO view)

| KPI                      | View                            | What to know                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `githubCostPerDeveloper` | `vw_Kpi_GitHubCostPerDeveloper` | **Two figures, never merged.** `CopilotEurPerDeveloper` is the marginal cost of the Copilot decision — what cancelling saves. `FullyLoadedEurPerDeveloper` adds the Enterprise Cloud seat a Copilot seat requires, and is what is actually paid. Each product is divided by **its own** seats (`EnterpriseEurPerSeat`): every member holds Enterprise, only some hold Copilot. `IsPartialMonth` flags the accruing month. |
| `githubSeatSummary`      | `vw_Kpi_GitHubSeatSummary`      | Enterprise Cloud seats billed against members listed, split by Copilot status, with the monthly cost of the seats under review. `SeatsNotListed` is billed seats the member list cannot name (an enterprise owner outside every organization).                                                                                                                                                                            |
| `githubSeatHolders`      | `vw_Kpi_GitHubSeatHolders`      | **Personal.** One row per Enterprise seat holder: `copilot-active`, `copilot-idle`, `copilot-removed` (seen using Copilot, seat now gone) or `enterprise-only`. Only Copilot use is visible, so no Copilot is a reason to review the Enterprise seat, not proof it is unused.                                                                                                                                             |
| `githubCreditAllowance`  | `vw_Kpi_GitHubCreditAllowance`  | `gross − discount = net`. The discount **is** the allowance, so it is the headroom meter. A month inside the allowance nets to zero, which without the gross figure looks identical to a month nobody used it.                                                                                                                                                                                                            |
| `githubIdleSeatWaste`    | `vw_Kpi_GitHubIdleSeatWaste`    | Idle seats priced at both rates, because whether reclaiming one also frees the GHEC seat depends on whether that person still needs GitHub.                                                                                                                                                                                                                                                                               |
| `githubUnitEconomics`    | `vw_Kpi_GitHubUnitEconomics`    | Cost per 1,000 accepted lines. Accepted lines is a proxy: accepted code is not necessarily kept code.                                                                                                                                                                                                                                                                                                                     |
| `githubCostBySku`        | `vw_Kpi_GitHubCostBySku`        | Daily billed spend per SKU, with gross and discount.                                                                                                                                                                                                                                                                                                                                                                      |
| `githubUsageByUserModel` | `vw_Kpi_GitHubUsageByUserModel` | The pivot grid's dataset. See below.                                                                                                                                                                                                                                                                                                                                                                                      |

> **`githubUsageByUserModel` euros against a model are modelled, not measured.** GitHub meters
> credits per user per day and never per model. The view weights each model's activity by its
> premium-request multiplier and scales the result so every user-day's parts sum to the credits
> actually billed — so the parts always reconcile to a real number and no euro appears that was
> never charged. Two flags keep that honest: `Model = '(unattributed)'` carries credits burned on a
> day with no model activity, and `UsesDefaultMultiplier` marks a model with no configured
> multiplier. With no multipliers configured the attribution degenerates into a plain activity
> share; see `docs/model-multipliers.md`.
>
> `IncludedEur` and `PaidEur` split that value into the part the monthly allowance absorbed and
> the part actually invoiced. The share comes from the bill — GitHub reports gross and discount per
> day, and their ratio is what the plan covered that day. Reading it daily is what makes it close
> to exact: the allowance behaves as a shared pool consumed in date order, so a day is almost
> always all-absorbed or all-charged, and the ratio only apportions within the one or two days a
> month where the pool ran dry partway. GitHub does not say whose request exhausted it, so no split
> can do better, and the parts always sum to the invoice.
>
> `CreditsEur` prices those credits at **gross**, not net — the list value of the burn rather than
> what appeared on the invoice. Net is zero for every credit the included allowance absorbed, so
> pricing at net would value a heavy month at nothing and erase the signal worth watching. The
> price per credit is read from the tenant's own billed lines (gross over quantity) rather than
> configured, so it cannot drift out of date. What was actually charged is
> `githubCreditAllowance`'s question, and it is answered there.
>
> The grain is (Date, Principal, Model) and every measure is **additive**, so grouping by person or
> by model is a safe rollup. Acceptance rate is deliberately not a column: derive it as
> `SUM(Acceptances) / SUM(Generations)` over whatever is displayed. Averaging per-row rates weights
> a developer who wrote three lines the same as one who wrote three thousand.

## §5.2a People across surfaces

| KPI              | View                    | What to know                                                                                                                        |
| ---------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `personLicences` | `vw_Kpi_PersonLicences` | Every AI licence a person holds, one row per person per surface, with a traffic-light activity band and the licence's monthly cost. |

> **People are linked by email, and never merged on a resemblance.** The surfaces share no identity
> namespace — GitHub returns a login and a numeric id, Microsoft 365 a UPN — and
> `DimPrincipal.PersonKey` is still unset because nothing in the Copilot payloads bridges them. The
> seat holder's **profile email**, read from `/users/{login}` and stored as the GitHub principal's
> `Upn`, is what does. The authoritative route is the SAML NameId, which needs a `read:enterprise`
> token; SCIM is refused outright.
>
> That email is user-editable, so it is matched exactly and never inferred from. A principal whose
> email matches nothing stays its own person. Two rows for one human is untidy and visible; a wrong
> merge attributes one person's spend to another and is neither.
>
> `ActivityBand` is green within 7 days, amber within 28, red beyond — and **`unknown` when the
> surface has never reported activity**, which is not the same as stale. A seat assigned yesterday
> and not yet used is not evidence of waste, and putting a new joiner on a reclaim list is how a
> report loses its audience.
>
> `MonthlyEur` is the surface's configured licence rate, which for GitHub is the Copilot seat
> alone. Reclaiming a Copilot seat saves the Copilot licence; whether the platform seat underneath
> can also go is `githubCostPerDeveloper`'s question.

## §5.4 Microsoft 365 Copilot — what the API does and does not publish

**There is no per-user consumption for this surface.** No prompt counts, no tokens, no credits, on
`v1.0` or `beta`. The user-detail report carries a last-activity date per application and nothing
quantitative; `copilotActivityUserDetailsByPeriod` on beta resolves to `array<{reportPeriod}>` and
holds no measures. So the panel reports **breadth** — who can use what, and who did — and says so
rather than implying a depth that is not there.

| KPI                 | View                       | What to know                                                                 |
| ------------------- | -------------------------- | ---------------------------------------------------------------------------- |
| `m365AppAdoption`   | `vw_Kpi_M365AppAdoption`   | Reach per application on two bases, deliberately never both called "active". |
| `m365AdoptionDaily` | `vw_Kpi_M365AdoptionDaily` | Daily licensed and active users per application, from the trend report.      |
| `m365UserApps`      | `vw_Kpi_M365UserApps`      | Which applications each person used, and how recently.                       |

> **Two bases, and the difference is enormous.** `UsersInWindow` counts anyone who touched an
> application at least once in the report window; `PeakDailyActive` and `LatestDayActive` come from
> the daily trend. Word Copilot reached about two thirds of its licensed users over the window and **one** on
> the latest day. Both are correct. Presenting either as "active users" without its basis is how a
> page ends up showing two contradictory numbers for the same application, which it briefly did.
>
> The window figure is the reclaim signal — nobody should lose a licence for not opening Word on a
> particular Monday — and the daily figure answers capacity-style questions.
>
> `anyApp` is excluded from `m365AppAdoption`. It is the trend's roll-up rather than an
> application, and it has no per-user column in the snapshot, so joining it produced a confident
> "0 of N" that was a wrong number dressed as a measured one.

## §5.4a Office app footprint — three states, not two

`vw_Kpi_M365AppFootprint` answers "does the person holding this Copilot licence open the
applications it is sold to improve?" It has two traps, and both are about what a `0` means.

**`getM365AppUserDetail` answers Yes/No over the report period, not with dates.** Every other M365
report in this project puts a last-activity date in its per-app columns. A parser copied from
`usage.ts` would read `Yes` as an unparseable date, get null, and report that nobody opens
anything — tenant-wide, without throwing, and with every test still green. `No` means "did not open
Word in these 30 days"; it never means "never opens Word".

**The report does not cover the whole tenant.** About three in five accounts appear in it. `Footprint` is
therefore three-valued, and the order of the `CASE` arms is load-bearing:

| `Footprint`         | Meaning                                                   |
| ------------------- | --------------------------------------------------------- |
| `unmeasured`        | Not in the app report at all. **Nobody has looked.**      |
| `opens_nothing`     | In the report, opened none of the six apps in the period. |
| `no_authoring_apps` | Opened something, but no Word, Excel or PowerPoint.       |
| `active`            | Opened at least one authoring app.                        |

`ISNULL(AppsOpened, 0)` would fold `unmeasured` into `opens_nothing` and take that list from a few dozen to three times as many, three-quarters of it people nobody has measured. The reassuring shape here is a large,
confident reclaim list.

## §5.2b Who is a person

`vw_Kpi_CopilotCoverage` publishes two counts and the difference between them:

- **`ActiveWithoutCopilot`** — every account active in Microsoft 365 with no Copilot licence.
- **`LicenceCandidate`** — the subset that is a person this tenant could actually licence.
- **`AccountClass`** and **`ClassReason`** — what the rest are, and why.

Both ship, deliberately. A single filtered figure that had dropped by two fifths would be a better
number with no account of where the difference went, which is the failure mode this panel keeps
finding in other forms.

Classification comes from `config/account-classes.json`, loaded by `npm run config:sync` into
`panel.DimAccountClass`. Rules match a SQL `LIKE` pattern against the UPN **or** the display name,
because neither alone suffices: one office's rooms are `room-*` with display names like `Delta (8)`, while a department's shared mailbox has a UPN indistinguishable from a person's.

There is no `person` class and the schema refuses one. An account is a person when nothing claims
otherwise, which keeps the burden of proof on the assertion that something is not.

External B2B guests are **not** in the config. `#EXT#` in the UPN is a Microsoft convention rather
than a local naming habit, so the view detects them structurally; a hand-kept list would go stale
the next time a partner is invited. The tenant holds guests and none holds Copilot — which is
not an adoption gap, because this tenant cannot licence them.

## §5.8a Gaps, and why a green collector can be lying

A collector that walks a day at a time has three outcomes per day: it loaded, there was nothing to
load, or the host refused. `panel.CollectorGap` records the third.

The failure this exists for: a refused day was logged, skipped, and never asked about again. The
watermark advanced past it, so nothing would ever return to it. 2026-07-13 was recovered only
because someone noticed a credit discrepancy and reset a watermark by hand — and the block
had cleared by the next night.

- A gap is closed by **loading** it, never by giving up on it. A `204` — "valid report, nobody
  worked that day" — closes it too; that is a definitive answer, and leaving it open would retry
  every weekend forever.
- After `RETRY_LIMIT` attempts a gap stops being re-requested. It is **never deleted**.
- `vw_Kpi_CollectorHealth` reports `incomplete` rather than `ok` when a collector has an exhausted
  gap. Without that arm, a collector runs green every night over a history that is permanently a
  day short: `LastError` is null, `ConsecutiveFailures` is 0, and the only tell is a trend line
  nobody is comparing against anything.

The table starts empty. It records gaps from the moment it exists; days lost before migration 0013
were never written down and cannot be recovered from it.

## §5.9 Cowork credits by client and GAP

`db/views/087_cowork_clients.sql`; the page is _Clientes y GAPs_ (`/clients`). A **client** is a
Cowork project named for it; a **GAP** is a conversation inside it whose title names `GAP<n>`
(`PLAN.md` §2.2c–d, `docs/setup.md`). Credits come per session from the Cost Management API, and a
session is one conversation; which project and task folder it worked in comes from Cowork's own
file operations in the audit log, matched to the session by the nearest write of the same person.

Every view reads one base, `vw_CoworkSessionAttribution`, which gives each session a single
answer, so the page, the funnel and the people lists cannot disagree:

| `Attribution`    | Meaning                                                                        |
| ---------------- | ------------------------------------------------------------------------------ |
| `client`         | At least three quarters of its project events, within 120 s, are one client's. |
| `severalClients` | It has project events, but no client holds three quarters of them. Unassigned. |
| `outsideProject` | No project event within 120 s. Unassigned.                                     |
| `beforeFolders`  | It ended before Cowork's first file operation (2026-10-18 here). Unknowable.   |
| `notYetRead`     | It began after the folder collector's watermark. Not read yet, not "outside".  |

A `client` session also has a `GapStatus`: `projectName` (the project is named
`<client> - GAP<n>`), `title` (its task folders name exactly one GAP), `severalGaps`,
`noGapInTitle`, or `noFile` (it never took or produced a file, so Cowork kept no title). Only the
first two carry a GAP; the rest stay in their client as "no GAP", never dropped. A task folder
belongs to the one session most of its events point at.

| KPI                       | View                             | Scope     | Notes                                                                                                  |
| ------------------------- | -------------------------------- | --------- | ------------------------------------------------------------------------------------------------------ |
| `coworkAttribution`       | `vw_Kpi_CoworkAttribution`       | aggregate | Per month, quarter and year: all credits down to those with a client and a GAP, each loss with reason. |
| `coworkClients`           | `vw_Kpi_CoworkClients`           | aggregate | Per period and client: credits, no-GAP credits, people, conversations, GAPs, largest GAP, euros.       |
| `coworkClientGaps`        | `vw_Kpi_CoworkClientGaps`        | aggregate | Per period, client and GAP (NULL = no GAP): credits, share of the client, people, conversations.       |
| `coworkClientGapWeekly`   | `vw_Kpi_CoworkClientGapWeekly`   | aggregate | Credits per Monday-to-Sunday week by client and GAP.                                                   |
| `coworkProjectWeekly`     | `vw_Kpi_CoworkProjectWeekly`     | aggregate | Per week: share of conversations and of credits inside a project — adoption of the convention.         |
| `coworkClientPeople`      | `vw_Kpi_CoworkClientPeople`      | personal  | Per period, client and person: GAPs, credits, no-GAP credits, conversations.                           |
| `coworkConversations`     | `vw_Kpi_CoworkConversations`     | personal  | Per period and conversation: person, client, GAP or why none, times, credits.                          |
| `coworkAttributionPeople` | `vw_Kpi_CoworkAttributionPeople` | personal  | Per period and person: credits short of a client and a GAP, and the main reason.                       |

Traps these views avoid:

- **Periods are rows, not sums.** Month, quarter and year are each computed in SQL
  (`PeriodKind`, `PeriodStart`). People and conversations are distinct counts; adding three
  months' people counts someone active in all three three times.
- **The top of the funnel is every credit**, the panel's usual per-person total. Sessions hold
  almost all of it; the rest (`NoSessionCredits`) is worked out per person and day, only on days
  both collectors have loaded — the per-day collector lags the session collector by days, and a
  plain difference of totals would read that lag as credits outside any conversation.
- **Unknown is not unassigned to a person's discredit.** `beforeFolders` and `notYetRead` are
  counted apart and left out of `vw_Kpi_CoworkAttributionPeople`: they are nobody's to fix.
- **Client names are an aggregate; people behind them are not.** `docs/privacy.md` makes totals by
  client visible to `Panel.Exec`; a registry test fails if an aggregate view here selects a person
  column.
- **Euros are computed**, at the `copilot_credit` rate in `panel.DimUnitRate`, and flagged
  `unpriced` when none is set — never zero.
