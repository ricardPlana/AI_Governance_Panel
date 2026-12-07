# AI Governance Panel — Build Plan

**Working repo name:** `ai-governance-panel` (brand candidates: _CrossPilot_, _Copilot Ledger_ — pick before first publish)
**Owner:** the operator · **Plan date:** 2026-08-15 · **Status:** M0 complete
**Fact freshness:** everything below verified 2026-08-15 unless noted. Flags: `[VOLATILE]` = re-verify before building on or publishing it · `[VERIFY]` = unconfirmed, needs one test call.

> **Revision 2 (2026-08-15).** §3 (stack), §7 (layout), §8 (milestones), §11 (distribution),
> §12 (open decisions) and Appendix A were rewritten after three architecture decisions:
> **Azure SQL as primary store**, **no Power BI**, and **all-TypeScript**. §4 carries four
> model fixes (A1–A4). The §2 API dossier, §5 KPI spec, §6 privacy guardrails, §9 prerequisites,
> §10 kill conditions and §13 backlog are unchanged.

---

## 1. Mission & positioning

Cross-stack AI usage, cost, and governance panel for the Microsoft AI estate in use at the company: **GitHub Copilot (Business plan)**, **Microsoft 365 Copilot**, **Copilot Studio**, and **Azure AI Foundry / Azure OpenAI**, with the **Agent 365 registry** as an optional inventory source. The core IP is a unified data model that normalizes four incompatible consumption units (premium requests, Copilot Credits, tokens, licenses) into one cost/adoption/governance view.

**What this is NOT:**

- Not an Agent 365 replacement. A365 (GA 2026-05-01) is Microsoft's identity/inventory/security control plane for agents. We _consume_ its registry; we never rebuild it.
- Not a single-surface viewer. Prior art already owns those niches — `github-copilot-resources/copilot-metrics-viewer` (GitHub-only) and PowerTricks' Copilot Studio Monitor + PPAC Reports Extractor (Studio-only). Credit them in the README. The moat is cross-stack normalization to €, plus (later) the Business-Applications risk overlay via the Agent Blast Radius Analyzer.

**Dual purpose:** internal governance tool at the company + open-source/blog asset for the MVP portfolio. Every milestone maps to publishable content (§11).

---

## 2. Ground truth: verified API map (2026-08-15)

### 2.1 GitHub Copilot — **verified live 2026-08-19** against `api.contoso.ghe.com`

> **Revision 4 (2026-08-19).** Everything below was probed against the real tenant with both PATs.
> It replaces Revision 3, which was written from documentation and was wrong in three ways that
> mattered: the aggregate metrics endpoint is gone, per-user reports **do exist** (under a name we
> had not tried), and Copilot Business **does** reach enterprise-level endpoints on this host.
>
> The estate is GitHub Enterprise Cloud with data residency, **one** organization (`Contoso`), Copilot Business. `AIGOV_GITHUB_ORG` still accepts a comma-separated list and every
> fact still carries `Scope`; that machinery is now exercised with a single value rather than
> removed, because a second org is a configuration change, not a schema change.

**What is served (all verified 200):**

| Need                      | Endpoint                                                               | Token                | Grain         |
| ------------------------- | ---------------------------------------------------------------------- | -------------------- | ------------- |
| Seats, `last_activity_at` | `GET /orgs/{org}/copilot/billing/seats`                                | either               | principal     |
| Seat breakdown            | `GET /orgs/{org}/copilot/billing`                                      | billing              | tenant        |
| **Per-user daily usage**  | `GET /orgs/{org}/copilot/metrics/reports/users-1-day?day=`             | metrics (`read:org`) | **principal** |
| Org daily rollup          | `GET /orgs/{org}/copilot/metrics/reports/organization-1-day?day=`      | metrics              | tenant        |
| Enterprise daily rollup   | `GET /enterprises/{ent}/copilot/metrics/reports/enterprise-1-day?day=` | **billing**          | tenant        |
| Enterprise per-user       | `GET /enterprises/{ent}/copilot/metrics/reports/users-1-day?day=`      | **billing**          | principal     |
| **Billed cost by SKU**    | `GET /enterprises/{ent}/settings/billing/usage?year=&month=`           | billing              | tenant        |

**What is NOT served (404, verified with both tokens):**

- `GET /orgs/{org}/copilot/metrics` — the aggregate daily JSON. **Gone.** Bare, with `since`/`until`,
  and with an explicit API version header alike. `/orgs/{org}/copilot/usage` likewise.
- Report names that do not exist: `organization-7-day`, `organization-28-day`, `user-1-day`
  (**singular** — the real one is plural `users-1-day`, which is how we first concluded per-user data
  was unavailable), `user-28-day`, `team-1-day`, `teams-1-day`, `repository-1-day`,
  `repositories-1-day`, `seats-1-day`, `models-1-day`, `organizations-1-day`.
- `GET /organizations/{org}/settings/billing/usage` — only the **enterprise** billing path works.

**Status codes are the API's vocabulary here — read them precisely:**

| Code  | Meaning                                                                                                  |
| ----- | -------------------------------------------------------------------------------------------------------- |
| `204` | Valid report, **no activity that day**. Weekends return 204. Not an error; not zero either.              |
| `400` | Beyond retention. The edge sits near **365 days**; 400 days is refused.                                  |
| `422` | Missing the required `day` query parameter.                                                              |
| `404` | Report name not served on this host, **or** caller lacks access — GitHub deliberately conflates the two. |
| `403` | On enterprise reports, `read:org` is refused: they need `manage_billing:copilot`.                        |

**`users-1-day` payload — the richest source in the whole project.** One NDJSON row per user per day:

- Scalars: `user_id`, `user_login`, `day`, `organization_id` (org report only), `enterprise_id`,
  `user_initiated_interaction_count`, `code_generation_activity_count`,
  `code_acceptance_activity_count`, `loc_suggested_to_add_sum`, `loc_suggested_to_delete_sum`,
  `loc_added_sum`, `loc_deleted_sum`, `used_agent`, `used_chat`, **`ai_credits_used`**
- `ai_adoption_phase`: `{phase_number, phase, version}` — GitHub's own cohort classification
  (`0:No Cohort`, `1:Phase 1` observed)
- Breakdown arrays, each carrying the same counter set: `totals_by_ide` (plus
  **`last_known_plugin_version`, `last_known_ide_version`**), `totals_by_feature`,
  `totals_by_language_feature`, `totals_by_language_model`, `totals_by_model_feature`

> **Prefer the org report over the enterprise one.** They are otherwise identical — same rows, same
> populated breakdowns, same `ai_credits_used` totals, verified across six days — but the org report
> carries `organization_id` and the enterprise report does not, and the org report works with the
> narrower `read:org` token. The enterprise report adds only `used_cli`,
> `used_copilot_coding_agent`, `used_copilot_cloud_agent`, `used_copilot_app`.

**Billing usage payload:** `date`, `product`, `sku`, `quantity`, `unitType`, `pricePerUnit`,
`grossAmount`, `discountAmount`, `netAmount`, `organizationName`, `repositoryName`. Daily rows.
SKUs observed: `Copilot Business` (`UserMonths`), `Copilot Enterprise`, **`Copilot AI Credits`**
(`AICredits`), `Enterprise Cloud`, `Actions Linux`. There is **no currency field** — amounts are
USD, which is exactly what `DimFxRate` (amendment A2) exists to convert.

> **AI Credits currently bill at `netAmount` 0** while consumption is inside the included
> allowance. Quantity is still reported, so credit burn is
> measurable _before_ it becomes chargeable. A panel that only watched € would show nothing until
> the month it suddenly showed a lot.

**Reconciliation available for free:** `ai_credits_used` summed over `users-1-day` should track the
billed `Copilot AI Credits` quantity. Two independent endpoints measuring one thing is a data
quality check that costs nothing to run.

**Hard rules:** keep **two tokens** — `read:org` for org reports, `manage_billing:copilot` for
billing and enterprise reports; the split is now load-bearing rather than hygienic, since each is
refused where the other works. Both must be **SAML-authorized** for the org or every Copilot
endpoint returns 403. Data latency remains 2–3 full UTC days, so the 4-day sliding window and
`RowKey` idempotency stand unchanged.

### 2.2 Microsoft 365 Copilot (includes Copilot Chat and Cowork surfaces)

- **Usage:** `GET https://graph.microsoft.com/v1.0/copilot/reports/getMicrosoft365CopilotUsageUserDetail(period='D28', version='v2')` — v2 adds per-user **prompt counts + agent activity**; CSV on v1.0, JSON on beta; paginate via `@odata.nextLink`. Also `getMicrosoft365CopilotUserCountSummary` / `…Trend`. Use the `/copilot/…` path — the older `/reports/…` path is deprecated.
- **Scope:** licensed users only. Unlicensed Copilot Chat usage → Purview Audit Log (`Search-UnifiedAuditLog`) or Office 365 Management Activity API.
- **Permissions:** `Reports.Read.All` (application) with admin consent; delegated alternative via Reports Reader / Global Reader / AI Administrator roles.
- **Pseudonymization:** tenant setting "conceal user details" may hash UPNs. The panel must work in pseudonymized mode — that is a design requirement, not a bug.
- **Deep tier — EXCLUDED from v1:** `aiInteractionHistory: getAllEnterpriseInteractions` returns literal prompts/responses/resources. Compliance-grade, slow, privacy-hot. Feature-flag only; never surfaces in the dashboard (§6).

### 2.2a Graph AI/Copilot endpoint survey — **probed live 2026-08-20**

Every AI- or Copilot-related Graph endpoint, tested on `v1.0` and `beta` against the tenant.
Categorised 1–4 by what it would add to the panel, not by what it does.

**Working, in use**

| Endpoint                                                  | Cat | Note                                                                       |
| --------------------------------------------------------- | --- | -------------------------------------------------------------------------- |
| `/copilot/reports/getMicrosoft365CopilotUsageUserDetail`  | 4   | Per-person last activity per app. No volume of any kind.                   |
| `/copilot/reports/getMicrosoft365CopilotUserCountTrend`   | 4   | 30 days of daily enabled/active per app — the only M365 history there is.  |
| `/reports/getOffice365ActiveUserDetail`                   | 4   | The whole tenant with `Assigned Products`. Answers who has **no** Copilot. |
| `/reports/getTeamsUserActivityUserDetail`                 | 3   | Collaboration volume; a targeting signal when joined to entitlement.       |
| `/reports/getM365AppUserDetail`                           | 4   | Which Office apps a person opens. **Yes/No over the period, not dates.**   |
| `/copilot/reports/getMicrosoft365CopilotUserCountSummary` | 2   | Redundant with the trend's latest day.                                     |

**Working, not yet used**

| Endpoint                                   | Cat | Why                                                                                        |
| ------------------------------------------ | --- | ------------------------------------------------------------------------------------------ |
| `/reports/getSharePointActivityUserDetail` | 2   | Overlaps `getOffice365ActiveUserDetail`, which already carries a SharePoint activity date. |
| `/reports/getOneDriveActivityUserDetail`   | 2   | As above.                                                                                  |
| `/reports/getEmailActivityUserDetail`      | 2   | As above, and volume here says little about AI.                                            |
| `/reports/getTeamsDeviceUsageUserDetail`   | 1   | Desktop vs mobile vs web. No governance question depends on it.                            |

**Exists but refused — a permission or a licence away**

| Endpoint                                     | Status                            | Cat   | What it would unlock                                                                                                                                                                                                                         |
| -------------------------------------------- | --------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/subscribedSkus`                            | 403 `Authorization_RequestDenied` | **4** | `prepaidUnits` vs `consumedUnits` per SKU — **licences bought against licences assigned**. The panel currently cannot see a purchased licence nobody holds, which is waste that is invisible by construction. Needs `Organization.Read.All`. |
| `/organization`                              | 403                               | 2     | Tenant metadata. Same permission, little value alone.                                                                                                                                                                                        |
| `/copilot/admin/catalog/packages`            | 403 `UnknownError`                | 3     | The agent inventory — every agent in the org, its host and platform. **This is PLAN.md M11**, and the 403 rather than 404 shows the API is present and gated. Requires a **Microsoft Agent 365 licence**.                                    |
| `/admin/serviceAnnouncement/healthOverviews` | 403                               | 3     | Service incidents, which would let §5.8 distinguish "the collector broke" from "Microsoft was down". Needs `ServiceHealth.Read.All`.                                                                                                         |

**Not available on this tenant**

| Endpoint                                | Status | Cat   | Why not                                                                                                             |
| --------------------------------------- | ------ | ----- | ------------------------------------------------------------------------------------------------------------------- |
| `/copilot/retrieval`, `/copilot/search` | 401    | 1     | Built for _consuming_ Copilot, not governing it. Per-user Copilot licence required, and they emit no usage data.    |
| `/copilot/chat`                         | 400    | 1     | As above.                                                                                                           |
| `/copilot/admin/settings`               | 404    | —     | Not served here.                                                                                                    |
| AI interaction history                  | 404    | **0** | Out of scope by policy regardless — it carries prompt and response content, which this project never collects (§6). |

**Cowork and Copilot Credits have no Graph API at all.** Confirmed against the `copilotReportRoot`
resource doc, which lists exactly three methods, and by probing twenty candidate paths on both API
versions. Both live in the admin centre with CSV export, alongside Copilot Studio credits — three
of the estate's surfaces now fed by hand.

> **Superseded for credits, 2026-12-01.** The Copilot Cost Management API (§2.2b) now serves
> Copilot Credits. Cowork _activity_ still comes from the Purview audit log, and the scheduled vs
> by-hand split only from the admin centre export.

### 2.2b Copilot Cost Management API (beta) — **probed live 2026-12-01**

Base `https://graph.microsoft.com/beta/copilot/costManagement`. Application permissions
`CopilotCostManagement.Read.All` and `CopilotCostManagement-Reports.Read.All`, consented on the
Graph app; `User.Read.All` turns its user ids into UPNs. Every read below answered 200 app-only.

| Endpoint                                             | Gives                                                                                    | Notes                                                                                                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `usageReports/userUsageRecords?startDate&endDate`    | Credits and sessions per user (Entra object id) per day                                  | One **completed** UTC day per request (`endDate` = start + 1); today answers 400. `$top` 1–100. Paging is not a snapshot — dedupe on user. |
| `usageReports/serviceUsageRecords?startDate&endDate` | Credits per service per day: `cowork`, `copilotCode`, `workIQ`, …                        | **Excludes overage**: August and September sum to the prepaid credits only.                                                                |
| `usageReports/fundingUsageRecords?month=YYYY-MM`     | Credits per month by `fundingClass`: prepaid, overage, payAsYouGo, nonBillable           | A month with no usage answers **404** ("no represented usage"), not an empty list. Fresh within hours.                                     |
| `usageReports/groupUsageRecords`                     | Credits per group per day                                                                | Works; naming the groups needs a group read permission. Not collected.                                                                     |
| `getTenantCreditBalance`                             | Prepaid purchased / consumed / remaining, pay-as-you-go consumed                         | Current state only, no history. `consumed` is the running month; `remaining` does not equal purchased − consumed.                          |
| `spendingPolicies`                                   | Each policy: scope, status, billing methods, period limit, per-user limit, last modified | `.../assignedGroups` answers **403**. Pay-as-you-go is billed through an Azure subscription named in `billingInstrument`.                  |
| `userBalances/{userId}`, `.../serviceBalances`       | Per-user, per-service allowance and block reason                                         | Works; not collected — with no per-user limit the policy blocks everyone at once, which the tenant figures already show.                   |

Verified against the admin centre export to the credit, month by month. History starts **2026-06-30**, the tenant's first credit.
Throttling answers 429 with `Retry-After` around 20 s during a first-run backfill; the Graph client
retries. Collector: `m365-copilot-credits`, kill switch `AIGOV_COPILOT_COST_API=off`.

### 2.2c Cowork credits by client and GAP — **probed live 2026-12-03**

The question: people organise Cowork work by client and GAP; can the credits be shown that way?
What each source turned out to hold:

| Source                                                              | Holds                                                                                             | Does not hold                                                          |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `usageReports/userUsageDetails/{userId}/sessions` (Cost Management) | Credits per session with first and last activity. `sourceSessionId` is a GUID.                    | Any title or project. The id is **not** the audit `ThreadId`.          |
| Audit `copilotInteraction` (already collected)                      | Person, time, thread, tools.                                                                      | A conversation title or a project — six months of records, none.       |
| Audit `sharePointFileOperation` by app `Copilot Cowork`             | Person, time and the **project folder**: `…/Cowork/Projects/<name>-<8 hex>/`, mostly `memory.md`. | The conversation. Project folders are flat, in every project observed. |

So the project is readable and the conversation inside it is not: **the GAP has to be in the
project's name, one project per GAP** (`Cliente1 - Gap01`). Credits reach a project by matching a
session to the project events of the same person at the same time.

> **Superseded on 2026-12-04 — see §2.2d.** The conversation can be told apart after all, by the
> folders Cowork writes outside the project. The rows of the table and the quirks below still
> hold.

Quirks, each of which cost a probe:

- **Session window:** at most 24 h, not across a UTC month boundary, not in the future. A whole
  completed UTC day satisfies all three, the last day of a month included. `{userId}` must be the
  Entra object id; anything else answers 400.
- **Sessions fall short of the day's credits, never over.** 99.6–99.9 % of a month from August
  on; 38 % of July, the first month. Show the remainder as credits with no session.
- **The project path is not fixed.** `/personal/<user>/Documents/Documents/Cowork/Projects/…` on
  most accounts, with a localized folder name in place of the second `Documents` on others. Match
  on `/Cowork/Projects/<folder>` and nothing before it.
- **Filter the search by keyword.** Two and a half hours of file operations were thousands of records;
  `keywordFilter: "Cowork/Projects"` returned a few dozen with every one of the project events. `objectIdFilters`
  with a wildcard lost four of them; the app's name as keyword returned hundreds.
- **Other apps touch the folder too** — OneDrive's sync client downloads `memory.md` after Cowork
  writes it. Only operations by `Copilot Cowork` count as work in the project.
- **Not verified:** whether renaming a project renames its folder, and how a project name with
  characters OneDrive forbids is written. The name parser reads separators generously for that
  reason.
- **A name with spaces and a hyphen is written as typed** (seen 2026-12-04): a project called
  `ClienteX - GAP01` is the folder `ClienteX - GAP01-<8 hex>`.

Reading what a conversation was about (`aiInteractionHistory`) would settle the GAP without a
convention and is excluded for the reason it always was: it is prompt content (§6).

### 2.2d Cowork conversations inside a project — **probed live 2026-12-04**

§2.2c concluded "one project per GAP". That was rejected the next day: a project per GAP throws
away the grouping people actually work in (project = client, conversation = GAP). So the question
became whether a conversation inside a project can be told apart. It can, without opening a file,
because Cowork writes to three places and the audit log shows the path of each write:

| Path (app `Copilot Cowork`)                                                           | What it is                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `…/contentstorage/<container>/Document Library/cowork/sessions/<guid>/workspace/…`    | The conversation's own storage. **`<guid>` is the Cost Management `sourceSessionId`.**            |
| `…/personal/<user>/Documents/<Documents>/Cowork/Projects/<name>-<8 hex>/`             | The project: `memory.md`, `project.json`, `references.json`. Flat — no folder per conversation.   |
| `…/personal/<user>/Documents/<Documents>/Cowork/Tasks/<title-slug>-<yyyy-mm-dd>[-n]/` | Created when a conversation takes or produces a file (`input/`, `output/`). Named from its title. |

Measured over 2026-11-20 → 2026-12-03:

- **Session ↔ credits is exact.** Sessions holding 99.6 % of the credits have their own
  `sessions/<guid>` folder in the audit log under the same id. `/cost` inside a conversation shows
  this same per-session figure (approximate, by Microsoft's own wording).
- **Session ↔ project and session ↔ task folder are by nearest write, not by id.** Tie each
  project or task event to the session folder of the same person written closest in time: the
  median distance is 7 s for task folders (nearly all point at one session) and 29 s for projects.
  Overlapping whole session spans is much worse — people run conversations side by side — and put
  22 % of credits in "several projects"; nearest write leaves 3.5 %.
- **Coverage, by credits:** 38.7 % in one project, 3.5 % in several, 57.3 % outside any project.
  A task folder (so, a title) for 74.0 %, several for 14.4 %, none for 11.2 %. Within project
  work: about two thirds one title, a fifth several, an eighth none.
- **A conversation that never touches a file has no task folder**, so no title. The two test
  conversations in the `Cliente1` project on 2026-12-03 were billed and tied to the project, and
  had none.
- **The search is bigger.** `keywordFilter: "CopilotCowork"` returned tens of thousands of records for the two
  weeks, every one by the app; `"Cowork/Projects"` returns about a twentieth of that and misses
  the session and task folders.
- **Not verified:** how the title slug is made (first prompt, or a summary of it), whether
  renaming a conversation renames its folder, and whether a task folder ever serves two
  conversations. None of the layout is documented by Microsoft; Cowork is in preview.

The audit `ThreadId` (57 characters, a chat-thread id) is still not the session id, and nothing in
a `copilotInteraction` record names a project. Reading `project.json` or the session's
`events.jsonl` would give an exact link and is excluded: it means opening people's files, and the
second is the conversation itself (§6).

Confirmed on 2026-12-07 with a test conversation: asked for a Word document, "Conversación
sobre Gap01" (started 2026-12-03) got `Cowork/Tasks/conversación-sobre-gap01-2026-12-03/output/`.
So the folder is the title in lower case with hyphens, accents kept, and the date is the day the
conversation **started**, not the day the file was made. Nothing appeared in the project's folder.

A task folder's name is a summary of what was asked, so it is closer to content than anything
else the panel reads. Only a `GAP<n>` is kept from it; a project's name is kept as typed (decided
2026-12-07, `docs/privacy.md`).

First full load, 2026-12-07 (local database): 2 % of events with no session write within five minutes.

- **Cowork's file operations begin on 2026-10-18 on this tenant.** The four searches before that
  returned no record at all, though credit sessions go back to the end of June. Sessions older
  than that cannot be given a project or a title.
- **Give a folder to the session most of its events point at, not to every session one of them
  points at.** A long conversation's task folder is touched again when another conversation is
  at work. Counting any event, 36 % of credits since October sit in sessions with several task
  folders; by majority, over the two weeks measured above, 14 %.
- The test conversation closed the loop: its task folder's events of 2026-12-07 read as `GAP01`
  and pointed, 0 to 7 s away, at the session that had read the `Cliente1` project on 2026-12-03.

Collectors: `m365-copilot-sessions`, `m365-cowork-projects` (kill switch
`AIGOV_COWORK_PROJECTS=off`). The second stores each project or task event with the session
written nearest to it by the same person and the distance in seconds; the session writes
themselves, three quarters of the records, are read and not stored. The app-name keyword returned
every project event the path keyword did over 2026-11-20 → 2026-12-02. At some 3 KB
a record, a search covers a month at most and only five fields of a record are held while it is
read.

### 2.3 Copilot Studio — the gap that justifies this project

- **No official analytics/consumption API** (confirmed gap as of 2026-08; token→credit conversion is a black box). `[VOLATILE — kill condition §10]`
- **Credits:** PPAC → Licensing → Copilot Studio shows prepaid + pay-as-you-go consumption at tenant/environment/**agent** level, now multi-harness (Copilot Chat, Standard, GitHub Copilot harness). Agent-level credit consumption reports are **manual downloads** → v1 collector is a CSV ingester with a documented monthly SOP. Automating the download is a later enhancement (prior art: PPAC Reports Extractor — decide fork vs. reimplement, with credit).
- **Sessions/transcripts:** Dataverse per environment — `conversationtranscript` table via Dataverse Web API. Agent inventory fallback (no A365 needed): `bot` / `botcomponent` tables.
- **Environments are discovered, not configured** (verified live 2026-10-10, implemented in migration 0013). `GET api.powerplatform.com/environmentmanagement/environments?api-version=2024-10-01` lists every environment with its Dataverse `url`. A delegated Power Platform administrator could read the `bots` table in about two thirds of them; the rest **answered 403**, including production environments. A refused environment is stored as `forbidden` and rendered as **unknown**, never as zero agents. `AIGOV_DATAVERSE_ENVIRONMENT_URLS` survives only as an optional filter.
- **Microsoft-installed agents dominate the bot table:** the large majority of rows are `ismanaged` (Dynamics 365 Sales, Customer Service…). They are flagged `DimAgent.IsManaged` and kept out of the inventory, unowned and zombie measures, which would otherwise be unreadable.
- **Transcripts are retained ~30 days** (oldest stored row on 2026-10-10 was ~30 days old). The collector must run at least weekly or sessions are lost for good. State is now **per environment** (`studio-transcripts:<envId>`): one shared watermark made every environment after the first skip its own earlier sessions.
- **Lookup quirk:** `$select=_bot_conversationtranscriptid_value` works, but `$apply=groupby(...)` on the same lookup answers 400 under either spelling — counting is client-side.
- **Tenant credit capacity has an API:** `GET /licensing/entitlements/MCSMessages?api-version=2024-10-01` returns monthly entitlement, **month-to-date** consumption (with `lastUpdatedOn`), allocation, availability and pay-as-you-go — delegated admin, 200. Snapshotted daily into `FactCreditCapacity` (never summed: it is a running total).
- **Per-agent credits remain manual.** `/licensing/entitlements/MCSMessages/resources` answered **403** to a delegated admin token issued to the Azure CLI client, which carries no licensing scope. A community repo reports the route restricted since 2026-09 with "a supported alternative expected later in 2026"; Microsoft's ValueLens (PR #152, merged 2026-10-09) nonetheless reads it with a delegated user through a pre-authorized connector. `[VERIFY]` with a token from an app holding Power Platform API licensing permission before replacing the CSV.
- Testing/evals are out of scope here (that's the Prompt Regression Harness project).

### 2.4 Azure AI Foundry / Azure OpenAI — the only true token source

- Azure Monitor metrics per resource/deployment (prompt + generated tokens) + **Cost Management API** for actual billed €.
- Auth: service principal with **Monitoring Reader** + **Cost Management Reader** on the target subscription/resource groups.

### 2.5 Agent 365 — optional inventory source (purchase pending)

- Licensing (verified 2026-08-15): **foundational tier is free** for Microsoft Cloud customers (agent identity, registry visibility, basic usage insights, core admin governance); premium is $15/user/mo standalone or in M365 E7; **≥1 licensed user enables the product**; a single licensed user can manage fleet-scale agents; licenses are required for users who _interact with, manage, or sponsor_ agents using premium capabilities; standalone add-on **prerequisite = Microsoft 365 E5** (enterprise) per the June 2026 Product Terms. **ACTION before purchase:** confirm the company's base licensing meets the prerequisite.
- **API:** Graph Package Management (beta): `GET /beta/copilot/admin/catalog/packages` (+ `/{id}`). **Preview** → wrap behind an adapter + feature flag; no production-critical dependency. Precedent for churn: the previous agent-registry Graph API was retired 2026-06-15 with ~6 weeks' runway.
- Reference implementations: `microsoft/copilot-agent-inventory-samples`.

### 2.6 MCP exposure path — Phase 3 facts

- **APIM as MCP server:** API Management's built-in AI gateway can expose one or more operations of any managed REST API as **remote MCP server tools**; it can also front an existing external MCP server (must speak MCP spec ≥ 2025-06-18) with auth and rate-limit policies. For REST-exposed servers APIM supports **tools only** — no MCP resources or prompts. Instance must be on a tier that supports MCP servers. `[VERIFY]` immediately before M13: GA-vs-preview status and exact tier list (v2 SKU coverage arrived after the classic tiers).
- **Copilot Studio side:** MCP support is **GA since 2025-05-29**. Three attach paths: the **onboarding wizard** (recommended), a **custom connector** from an OpenAPI spec tagged `x-ms-agentic-protocol: mcp-streamable-1.0`, and tenant-wide registration through **Agent 365 (preview)**. Constraints that shape our API design: **Streamable HTTP only** (SSE unsupported since Aug 2025); the agent must use **generative orchestration** (classic can't call MCP); MCP rides on **Power Platform connector infrastructure**, so DLP policies govern it; auth options are none / API key / OAuth 2.0 (we use OAuth + Entra); tool budget **128 max, 25–30 recommended** per agent; tools + resources supported, prompts not.
- **Hosting note:** Microsoft supports custom MCP servers on Functions/App Service/Container Apps, but our route is REST-first + APIM export — the Functions API never needs to speak MCP natively.

---

## 3. Architecture & stack (REVISED — supersedes the original PowerShell/Power BI plan)

**Stack: TypeScript end to end.**

| Layer      | Technology                                                                          |
| ---------- | ----------------------------------------------------------------------------------- |
| Collectors | Azure Functions v4 (Node/TS), **timer triggers**                                    |
| Store      | **Azure SQL Database** (serverless); local dev = SQL Server 2022 in Docker          |
| KPI layer  | **SQL views** `panel.vw_Kpi_*`                                                      |
| API        | SWA **managed functions** (Functions v4, Node 22), **HTTP triggers**, Zod → OpenAPI |
| Web        | Vite + React + TypeScript + **Apache ECharts**, on **Azure Static Web Apps (Free)** |
| Auth       | SWA integrated Entra provider + **invited roles** `Panel.Exec` / `Panel.Admin`      |
| Phase 3    | **API Management** exposing the same API as an MCP server for Copilot Studio (§2.6) |

Managed identities wherever the plan allows (collector→SQL, collector→Key Vault, collector→Graph);
Entra ID for user auth; zero secrets in code. **One deliberate exception:** SWA managed functions
cannot hold an identity, so the API reads SQL as `aigov_api`, a password user confined to the
read-only `panel_api_reader` role (KPI views only; see `infra/README.md`, decided 2026-10-10).

**The rule that makes the MCP endgame cheap — "one brain, three faces":** every KPI in §5 is
defined **once, as a SQL view**. The API selects from the view; React only renders; MCP tools later
call the same routes. No KPI arithmetic lives in TypeScript or in a React component. CI asserts
view ↔ query wrapper ↔ route parity.

**Why the stack changed from the original plan**

- _Power BI removed:_ the deliverable is a code-rendered web panel on SWA, not a report. This also
  moves §5.0's row-level security from Power BI roles into server-side API authorization — an
  upgrade, since Power BI RLS is bypassable by anyone with dataset access.
- _SQL replaces Parquet/CSV files:_ with a live UI on the request path, a query engine beats
  fanning out across ~1,800 daily partition files per 90-day view. Files remain the better
  landing-zone design in the abstract; the serving requirement decided it.
- _TypeScript replaces PowerShell 7:_ the frontend is TypeScript regardless, PowerShell is
  unsupported in SWA managed functions, and one language means one toolchain and one CI lane. Cost:
  §11's PowerShell Gallery distribution channel is void.
- _Phase 2 is no longer gated._ The web app **is** the product, so the original gate criteria and
  the "not before 2026-11" date no longer apply. Only Phase 3 (APIM/MCP) remains gated.

**Cost:** SWA **Free** (roles assigned by invitation, max 25 people, rather than by Entra App Role; upgrade to Standard only if group-driven assignment, tenant-restricted sign-in or a managed identity for the API becomes necessary) + Azure
SQL serverless + Functions Consumption ≈ **$15–25/mo**.

---

## 4. Unified data model (the actual IP)

**Dimensions**

- `DimDate`
- `DimSurface` ∈ { GitHubCopilot, M365Copilot, CopilotStudio, Foundry }
- `DimPrincipal` (PrincipalId — pseudonymizable, UPN nullable, `Dept` + `DeptSource` resolved from Entra `department`)
- `DimAgent` (AgentId, Name, Surface, Environment, Owner, Source ∈ {A365, Dataverse})
- `DimUnitRate` (Surface, Unit, Currency, RatePerUnit, ValidFrom) — `[VOLATILE]` by design
- **`DimFxRate` (Currency, ValidFrom, EurPer1)** — amendment A2

**Facts**

- `FactConsumption` (RowKey, Date, Surface, Principal?, Agent?, **Grain**, Unit, Quantity, **Cost**, **Currency**, CostEur, CostSource ∈ {computed, billed})
- `FactAdoption` (RowKey, Date, Surface, Principal, ActiveFlag, FeatureBreakdownJson)
- `FactLicense` (RowKey, Date, Surface, Principal, Assigned, LastActivityDate)
- `FactGovernance` (RowKey, Date, Agent, OwnerPresent, EnvClass, RiskScore — reserved for Blast Radius Analyzer integration)

**Operational**

- **`CollectorState`** (Collector, LastSuccessUtc, Watermark, RowsWritten, LastRunUtc, LastError) — amendment A3
- `SchemaVersion` (Version, AppliedUtc, Description)

### Amendments applied (defects found in review, fixed before any code)

| ID     | Defect                                                                                                                                                                                             | Fix                                                                                                                                                        |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A1** | `FactConsumption` had **ambiguous grain** — `Principal?` and `Agent?` both nullable, so org-level and per-user rows shared a table and `SUM(CostEur)` silently double-counted on the §5.1 Overview | Explicit `Grain ∈ {tenant, environment, agent, principal}` + deterministic `RowKey`. Exactly one grain per `(Surface, Unit, Date)` feeds additive measures |
| **A2** | **No FX handling** — GitHub bills USD, Azure/M365 bill EUR, and "billed € beats computed €" guarantees mixed-currency billed data                                                                  | Facts carry native `Cost` + `Currency`; `CostEur` derives through `DimFxRate`, so the conversion is auditable instead of baked in at config-authoring time |
| **A3** | **No state/watermark store**, yet §5.7 Coverage and §5.8 Ops both depend on "last successful run per collector"                                                                                    | `CollectorState` table                                                                                                                                     |
| **A4** | **Store read primitive unspecified** — §3 said KPIs read "the store" but nothing defined how                                                                                                       | KPIs are SQL views; a single typed query layer in `packages/core` wraps them                                                                               |

**Rules:**

- Billed € always beats computed € when both exist; keep both, distinguished by `CostSource`.
- `RowKey` = SHA-256 of the natural key. Every write is a MERGE on it, which is what makes GitHub's
  4-day sliding-window re-pull converge instead of duplicating.
- **Never sum across grains.**

---

## 5. Functional spec — pages, KPI definitions, and alerts (v1)

This section is the contract for M7/M8/M9. Every measure below gets a `panel.vw_Kpi_*` view and a
matching entry in `docs/kpi-definitions.md`.

### 5.0 Cross-cutting UX & security

- **Global slicers on every page:** date range (default: last 90 days), Surface, Environment (Studio/Foundry), Department.
- **Drill convention:** surface page → agent/user detail. Per-user detail exists only when the user-detail feature flag is on (§6).
- **Authorization:** two Entra App Roles — `Panel.Exec` (aggregates only; per-user routes return **403 from the API**, not merely hidden in the UI) and `Panel.Admin` (full). Works-council-safe by default.
- **Currency & rates:** all € derived via `DimUnitRate` + `DimFxRate`; billed € overrides computed € (CostSource precedence, §4).

### 5.1 Page: Overview (exec)

- **Total AI cost € (MTD + 90d trend)** = Σ `FactConsumption[CostEur]` at a single grain, stacked by surface; MoM %.
- **AI-active ratio (28d)** = distinct active principals / distinct licensed-or-seated principals, per surface and blended.
- **Month-end forecast (v1, linear)** = MTD spend / elapsed days × days in month, per surface.
- **Budget status (RAG)** = spend vs `budgets.json` monthly € per surface.

### 5.2 Page: License & seat efficiency

- **M365 Copilot idle** = assigned licenses with no activity 28d; **idle €/mo** = idle count × license rate.
- **GitHub idle seats** = seats with `last_activity_at` > 28d; idle € = count × seat rate.
- **Top idle departments**; **reclaim candidates** table (`Panel.Admin` only).

### 5.3 Page: GitHub Copilot

- **Engaged users** (DAU/WAU from org metrics), **acceptance rate** = acceptances ÷ suggestions shown (28d rolling), **chat interactions per engaged user**.
- **Model mix** (% interactions by model) and editor/language breakdown.
- **Premium requests:** consumption vs monthly allowance per user; **% of users ≥80% allowance**; **overage €** = over-allowance requests × overage rate (`[VOLATILE]`).
- **PR impact:** Copilot-assisted PR share, PR cycle time (org report parity metrics).

### 5.4 Page: M365 Copilot adoption

- **Active users by app** (Teams, Word, Excel, PowerPoint, Outlook, Chat, Loop) from the v2 report.
- **Prompts per active user** and **agent activity** (v2) — top agents used.
- **Licensed vs unlicensed Chat signal** — unlicensed count is audit-derived, directional only (labeled as such).
- **Habit cohort:** % of licensed users active in each of the last 4 weeks.

### 5.5 Page: Copilot Studio

- **Credits by agent** (top 10 burners, MoM delta); **credits per session**.
- **Prepaid runway** = remaining prepaid credits ÷ avg daily burn (28d) → projected exhaustion date; RAG when <30 days.
- **Sessions** from `conversationtranscript`; **resolution proxy** = sessions without escalation/fallback topic hits; **abandonment proxy** = sessions <2 user turns. Both labeled as proxies.
- **PAYG spend €** (billed, from PPAC report).

### 5.6 Page: Azure AI Foundry

- **Tokens in/out and € per deployment/model**; €/1K-token trend.
- **Daily anomaly flag** = day > μ+3σ over 28d window, per deployment.
- **Share of total AI cost.**

### 5.7 Page: Governance & inventory

- Agent count by source (A365/Dataverse) and environment class; **agents without owner**.
- **Zombie agents** = 0 sessions and >0 credits in 30d.
- Cross-links to idle seats/licenses (5.2).
- **Coverage** = % surfaces with fresh data (GitHub <72h given its latency; others <24h), read from `CollectorState`.

### 5.8 Page: Ops & data quality (`Panel.Admin` only)

- Last successful run + rows ingested per collector; API error and 429 counts; schema-drift warnings from the normalizer. Sourced from `CollectorState`.

### 5.9 Best-practice score (v1.5) — the actual checks (`checks.yaml`)

- **GitHub:** metrics-API policy enabled · dual-PAT hygiene (no admin god-token) · seat review <90d · suggestions-matching-public-code policy set · premium overage budget configured.
- **M365 Copilot:** concealment stance documented · monthly usage review done · agent inventory reviewed <30d · unlicensed Chat monitored.
- **Copilot Studio:** every agent has an owner · environment classes assigned · DLP policy applied to agent environments · transcript retention configured · per-agent monthly consumption limits set in PPAC.
- **Foundry:** subscription budgets + alerts on · deployments tagged (owner, cost-center) · content filters at defaults or stricter.

Score = weighted % of passed checks per surface; page shows a gauge per surface + list of failing checks. This layer survives even if Microsoft ships every missing API (§10).

### 5.10 Alert rules (wired in M10; delivery via Teams incoming webhook, email fallback)

1. Collector failed or data older than SLA (ops).
2. Surface spend ≥80% / ≥100% of monthly budget.
3. Any user ≥80% of premium request allowance (Admin channel only).
4. Copilot Studio prepaid runway <30 days.
5. New agent without owner detected.
6. Foundry daily anomaly (3σ).

Config: `budgets.json` (monthly € + thresholds per surface) and `alerts.json` (rule toggles; webhook URL via env var, never in repo). Both validated with Zod.

---

## 6. Privacy & compliance guardrails (EU / works-council-safe)

- **Named per-user attribution is the primary lens** — answering "who used what, how much, at what cost" for a single person is the reason the panel exists. It therefore processes employee personal data by design.
- **The control is role scope, not aggregation.** `Panel.Admin` sees named individuals; `Panel.Exec` sees aggregates only and receives a 403 from the API on per-user routes. Enforcement is server-side.
- **Metering, not inspection.** Consumption per person is in scope; prompt and response content is excluded at the API level (see below), not merely hidden.
- **Not all surfaces can attribute to a person.** GitHub and Copilot Studio can; M365 Copilot can only when the tenant's concealment setting is off; **Azure AI Foundry cannot at all** — it meters deployments, not people.
- **Never store prompt/response text.** The `aiInteractionHistory` module stays out of v1 entirely (flag-only, own doc, never dashboarded).
- **Retention:** raw data 13 months by default; purge job included.
- **Fixtures are redacted at capture**, never "captured raw then cleaned".
- README section **"Metering, not inspection"** — also the editorial angle for the blog. The honest version of that post is more interesting than the reassuring one: a tool that attributes cost to individuals, and the access controls that make it defensible.
- **Deployer responsibilities** (lawful basis, transparency, works council consultation where applicable, keeping `Panel.Admin` small) are documented in `docs/privacy.md`. The repo ships technical controls; it cannot ship a legal basis.

---

## 7. Repo layout (REVISED)

```
ai-governance-panel/
├─ CLAUDE.md · README.md · LICENSE (MIT) · CHANGELOG.md · PLAN.md (this file)
├─ packages/
│  ├─ core/          data model, DB client, migrations runner, Zod config schemas,
│  │                 getSecret(), typed KPI query layer
│  └─ collectors/    githubCopilot · m365Copilot · copilotStudio · foundry
│                    agentInventory (feature flag) · fixture capture harness
├─ apps/
│  ├─ api/           Azure Functions v4 (HTTP), Zod schemas → generated OpenAPI
│  ├─ collector-host/Azure Functions v4 (timers) wrapping packages/collectors
│  └─ web/           Vite + React + TypeScript + ECharts, Static Web Apps
├─ db/
│  ├─ migrations/    numbered .sql — tables, indexes, seed rows
│  └─ views/         vw_Kpi_* — the single definition of every §5 measure
├─ docker/sql/       local SQL Server 2022 (linux/amd64, host port 1434)
├─ infra/            Bicep + staticwebapp.config.json — AUTHORED, NEVER EXECUTED
├─ tests/fixtures/   sanitized API payloads per surface
├─ docs/             setup.md · permissions-matrix.md · kpi-definitions.md · privacy.md
└─ .github/workflows/ci.yml   (lint + typecheck + unit tests; no DB, no live APIs)
```

---

## 8. Milestones — with Definition of Done

| #                 | Scope                                                                                                                                  | Sessions | DoD                                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| **M0** ✅         | Monorepo scaffold, CI, local SQL container                                                                                             | 1        | `npm run lint && npm run typecheck && npm test` green; `npm run db:up` yields a healthy SQL instance        |
| **M1**            | DB foundation: migrations runner, `writeFacts` (MERGE), `query` read primitive, Zod config schemas                                     | 1        | Migration applies to an empty DB; round-trip test writes 100 rows, re-writes the same rows, still finds 100 |
| **M2**            | Auth clients, `getSecret()`, `docs/permissions-matrix.md`, fixture capture harness                                                     | 1        | Each client smoke-tested; a test proves captured fixtures contain zero real identifiers                     |
| **M3**            | GitHub collector: seats + org metrics + NDJSON reports + premium-CSV ingester                                                          | 2–3      | Seats match the UI; re-run produces zero row delta; 4-day sliding window documented                         |
| **M4**            | M365 collector: v2 JSON, pagination, summary/trend, pseudonym mode, Entra dept resolver                                                | 2        | Parses correctly with and without concealed UPNs                                                            |
| **M5**            | Foundry collector: Monitor metrics + Cost Mgmt daily; billed-vs-computed dedupe                                                        | 2        | € matches the Azure portal ±1% on a sample month                                                            |
| **M6**            | Studio collector: PPAC credit-CSV ingester (+ monthly SOP) + Dataverse transcripts + bot inventory                                     | 2–3      | Credits per agent reconcile with the PPAC screen                                                            |
| **M7**            | KPI view layer (~35 `vw_Kpi_*`) + config files + §5.9 checks + `docs/kpi-definitions.md`                                               | 2        | Every §5 measure has a view; CI asserts view ↔ wrapper ↔ route parity                                       |
| **M8**            | REST API: `/api/kpi/*`, Zod, generated OpenAPI, App Role enforcement                                                                   | 2        | Every §5 KPI callable over HTTP; spec validates; `Panel.Exec` gets 403 on per-user routes                   |
| **M9**            | React SWA frontend — the §5 pages in ECharts                                                                                           | 3–4      | All pages render on real data; Admin pages hidden _and_ server-enforced                                     |
| **M10**           | Deploy: Bicep, SWA config, timer schedules, §5.10 alerts                                                                               | 1        | IaC authored and reviewed; unattended nightly run completes; a test alert fires on an induced budget breach |
| **M11**           | A365 inventory adapter (feature flag)                                                                                                  | 1        | Blocked on licence purchase + E5 verification (§9)                                                          |
| **M12**           | Hardening: 429/Retry-After backoff, structured logs, dry-run, secret scanning, retention purge, final docs; then the clean public repo | 1        | Clean run under induced throttling; docs complete                                                           |
| **M13** _(gated)_ | APIM in front of the API → MCP server per §2.6; Copilot Studio "Governance Agent"                                                      | 2        | Agent answers "top credit-burning agents this month" end-to-end through an MCP tool call                    |

**Session rules:** one milestone per session (collectors take 2–3); tests before parser logic; live APIs never called from CI — fixtures only.

---

## 9. Prerequisite checklist (operator)

- [x] Entra app registration (certificate auth) with `Reports.Read.All` (application) + admin consent.
- [x] ~~`User.Read.All` admin consent~~ — **no longer required.** Department is out of v1 (§12.4), and it was the only thing needing that grant. No permission in this matrix now reads the directory.
- [ ] **Confirm the tenant's "conceal user details" setting** — determines whether M365 Copilot rows can carry real identities at all. Collectors detect it at runtime, so this blocks interpretation at M4, not the build.
- [x] GitHub: org policy **"Copilot Metrics API access"** enabled; fine-grained PAT (Copilot Business read, Administration read, members read) + separate classic PAT for billing.
- [x] Azure SP with Monitoring Reader + Cost Management Reader on the Foundry subscription(s).
- [x] Dataverse application user (read on `conversationtranscript`, `bot`, `botcomponent`) per production environment.
- [x] PPAC access (Power Platform Administrator) + monthly SOP for the credit-consumption report download.
- [ ] Agent 365: verify E5 prerequisite → buy N admin licenses → enable → one sanity call to the packages API. _(blocks M11 only)_
- [ ] **At M10:** create SWA (Standard), Key Vault, Azure SQL serverless, two Function Apps, Storage. Claude authors the Bicep; the operator runs it.
- [ ] **At M10:** register the Entra app for SWA auth and define App Roles `Panel.Exec` / `Panel.Admin`.

---

## 10. Kill conditions & watch list

- **Ignite 2026 (Nov):** if PPAC ships a consumption API → swap the M6 ingester for an API client (the adapter makes this a one-session change). If A365 adds cross-SKU cost analytics → pivot headline value to best-practice scoring + € normalization + Blast Radius risk overlay, and write the pivot post. Internal value of the collectors remains either way.
- Graph packages API is **preview** — the feature flag isolates the blast radius of any breaking change.
- GitHub billing endpoints/scopes are the most churn-prone surface `[VOLATILE]` — re-verify before every publish.
- APIM MCP-server status/tiers and Copilot Studio MCP constraints (streamable-only transport, tool budget, A365 registration preview) are moving targets `[VOLATILE]` — re-verify §2.6 immediately before M13.
- If the company upgrades Copilot **Business → Enterprise** → unlock `/enterprises/{ent}/…` metrics and billing, which would replace the manual premium-request CSV with an API client. Keep the org-level code path regardless (most OSS users are on Business). Note the estate is already GHEC _hosting_; that is separate from the Copilot SKU.

---

## 12. Open decisions (owner: the operator)

1. Brand name (repo can launch as `ai-governance-panel`; blocks M12 publish only).
2. ~~Production storage~~ — **RESOLVED: Azure SQL** (§3).
3. ~~Scheduler~~ — **RESOLVED: Azure Functions timer triggers** (§3).
4. ~~Department mapping~~ — **RESOLVED: out of v1.** `DimPrincipal.Dept` stays in the schema, unpopulated; the Department slicer is disabled. `User.ReadBasic.All` cannot return `department` (Microsoft's own description: _"Does not include reading office location and department"_), so the only Graph route was a tenant-wide `User.Read.All`, which is not worth it for one rollup dimension. Promote later via an Entra export keyed on object id — that needs no Graph consent and survives pseudonymization. GitHub team membership, already free via the `user-teams-1-day` report, covers org structure for that surface.
5. Agent 365 purchase timing (blocks only M11).
6. Alert delivery channel: Teams incoming webhook (recommended) vs email — blocks M10 only.
7. APIM tier for Phase 3: Basic v2 (low fixed cost, predictable) vs classic Consumption — pending the MCP tier-support check in §2.6 (blocks only M13).

---

## 13. Backlog — consciously OUT of v1 (nothing is silently missing)

| Feature                                                                                                                       | Why not v1                                                      | Promote when                                                    |
| ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------- |
| **Shadow / third-party AI visibility** (Purview DSPM for AI signals; A365 shadow-agent discovery)                             | Needs Purview posture + A365 licensing beyond admin-audit scope | A365 bought and E5 posture confirmed                            |
| **Chargeback / showback** (cost allocation per cost center, monthly export)                                                   | Dept mapping only just enabled                                  | Finance asks                                                    |
| **Remediation actions** (idle-seat reclaim via GitHub seats API, owner-nudge mails for zombie/ownerless agents)               | v1 is read-only by design — governance trust first              | Panel adopted ≥2 months, stakeholders request automation        |
| **Exec monthly digest** (PDF/email snapshot)                                                                                  | Scheduled export is cheap to add later                          | Exec sponsor asks for offline format                            |
| **Copilot Studio download automation** (replace manual PPAC CSV SOP; fork or reimplement PPAC Reports Extractor, with credit) | Manual SOP is acceptable at monthly cadence                     | SOP misses >1 month, or PPAC still has no API after Ignite 2026 |
| **Transcript topic mining** (top intents, failure clusters from `conversationtranscript`)                                     | Analytics depth beyond governance scope                         | Studio team requests quality insights                           |
| **`aiInteractionHistory` compliance module** (prompt/response export)                                                         | Privacy-hot; flag-only per §2.2/§6                              | Explicit legal/compliance mandate                               |
| **Ad-hoc drill-down / pivot builder**                                                                                         | The ~35 fixed KPIs cover the governance questions               | Users demand slicing beyond the defined measures                |
| **Multi-org GitHub / multi-tenant**                                                                                           | Company is single-org/single-tenant                             | OSS adoption demands it                                         |
| **Anthropic/Claude usage collector** (Admin Usage & Cost API)                                                                 | Not a company surface today                                     | Claude enters the company stack                                 |

---

## Appendix A — Claude Code context

Lives at `CLAUDE.md` in the repo root and is the authoritative version. It carries the
non-negotiables: KPIs defined only as SQL views · `RowKey` idempotency · never sum across grains ·
no prompt/response content ever stored · dual-PAT split · certificate auth for Graph · fixtures
redacted at capture · never call live APIs from CI · **Claude never creates Azure resources**.

## Appendix B — Source log (all verified 2026-08-15)

- GitHub Copilot usage metrics concepts — docs.github.com/en/copilot/concepts/copilot-usage-metrics/copilot-metrics
- Copilot usage metrics REST (org reports, NDJSON) — docs.github.com/en/rest/copilot/copilot-usage-metrics
- Copilot metrics REST (org/team live endpoints, policy, scopes) — docs.github.com/en/rest/copilot/copilot-metrics
- Changelog: org-level PR-metric parity (2026-02-25) — github.blog/changelog/2026-02-25-org-level-metrics-api-now-includes-pull-request-throughput-metric-parity/
- Changelog: team-level usage via user-teams report (2026-05-14) — github.blog/changelog/2026-05-14-team-level-copilot-usage-metrics-now-available-via-api/
- Premium requests / request-based billing (legacy) — docs.github.com/en/copilot/reference/copilot-billing/request-based-billing-legacy/github-copilot-premium-requests
- Per-user premium usage API gap (Business/enterprise-owned orgs) — github.com/navikt/copilot/issues/111
- Prior art (GitHub-only viz) — github.com/github-copilot-resources/copilot-metrics-viewer
- Graph: getMicrosoft365CopilotUsageUserDetail (v1.0/beta, v2 metrics) — learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/reports/copilotreportroot-getmicrosoft365copilotusageuserdetail
- Graph: aiInteractionHistory getAllEnterpriseInteractions — learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/ai-services/interaction-export/aiinteractionhistory-getallenterpriseinteractions
- PPAC: manage Copilot Studio credits & capacity (multi-harness) — learn.microsoft.com/en-us/power-platform/admin/manage-copilot-studio-messages-capacity
- Copilot Studio analytics API gap (Q&A) — learn.microsoft.com/en-us/answers/questions/2287557
- Prior art (Studio-only governance + extractor) — powertricks.io/copilot-studio-governance/
- Agent 365 overview (≥1 license enables; per-user) — learn.microsoft.com/en-us/microsoft-agent-365/overview
- Agent 365 licensing FAQ (who needs licenses; fleet-scale mgmt) — microsoft.com/licensing/faqs/122
- Agent 365 licensing analysis + E5 prerequisite (June 2026 Product Terms) — samexpert.com/agent-365/
- Agent 365 Graph Package Management API — learn.microsoft.com/en-us/microsoft-agent-365/admin/graph-api
- Microsoft samples — github.com/microsoft/copilot-agent-inventory-samples
- APIM: expose REST API as MCP server — learn.microsoft.com/en-us/azure/api-management/export-rest-mcp-server
- APIM: govern an existing MCP server — learn.microsoft.com/en-us/azure/api-management/expose-existing-mcp-server
- Copilot Studio: connect agent to an MCP server (streamable-only, wizard/connector paths) — learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-add-existing-server-to-agent
