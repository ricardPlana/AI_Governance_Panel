# Permissions matrix

> Status: **complete as of M2.** Every credential the panel uses has a row stating what
> it grants, why the panel needs it, and what an attacker could do with it.

The governing principle: **no single credential can do everything.** Where a platform would let one
token cover both metrics and billing, we deliberately split it.

**Nothing here reads the directory.** `User.Read.All` was considered for department resolution and
rejected: `User.ReadBasic.All` cannot return `department` (Microsoft's description says so
explicitly), so the only Graph route was a tenant-wide directory read — too broad a grant for one
rollup dimension. Department is out of v1 (PLAN.md §12.4).

| Surface          | Credential                                         | Grants                                                                                   | Why needed                                                                                 | Blast radius if leaked                                                                       |
| ---------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| GitHub Copilot   | Fine-grained PAT                                   | Copilot Business (read), Administration (read), Members (read)                           | `/orgs/{org}/copilot/metrics` and the NDJSON reports, **for every org in the estate**      | Read org membership and Copilot usage across the listed orgs. Cannot touch billing.          |
| GitHub Copilot   | **Separate** classic PAT                           | `manage_billing:copilot`                                                                 | Premium-request billing data                                                               | Read/modify Copilot billing. Cannot read org metrics.                                        |
| M365 Copilot     | Entra app: secret, certificate or managed identity | `Reports.Read.All` (application)                                                         | Copilot usage reports                                                                      | Read all tenant usage reports.                                                               |
| M365 Copilot     | Same Entra app                                     | `AuditLogsQuery.Read.All` (application)                                                  | Copilot interactions per person from the Purview audit log; the only source for Cowork     | Search the whole tenant audit log — every workload, not just Copilot. No content of prompts. |
| M365 Copilot     | Same Entra app                                     | `CopilotCostManagement.Read.All`, `CopilotCostManagement-Reports.Read.All` (application) | Copilot Credits per person, service and month; the prepaid balance; spending-policy limits | Read Copilot spend and policy settings. Cannot change a policy or a limit.                   |
| M365 Copilot     | Same Entra app                                     | `User.Read.All` (application)                                                            | Turn the Cost Management API's user ids into the UPNs the rest of the panel keys on        | Read every user's directory profile.                                                         |
| Azure AI Foundry | Service principal                                  | Monitoring Reader, Cost Management Reader                                                | Token metrics + billed €                                                                   | Read metrics and cost across the subscription's scope. No write.                             |
| Copilot Studio   | Power Platform reader (see below)                  | Read environments and licensing on `api.powerplatform.com`                               | Environment discovery; tenant Copilot Credit capacity                                      | Read the environment list and credit totals. No people, no content.                          |
| Copilot Studio   | Dataverse application user, per environment        | Read on `conversationtranscript`, `bot`, `botcomponent`                                  | Sessions and agent inventory                                                               | Read conversation transcripts — treat as the most privacy-sensitive credential in the set.   |
| Azure SQL        | Managed identity (prod) / `az login` (dev)         | db_datareader + db_datawriter on `panel`                                                 | Store and serve facts                                                                      | No standing secret exists to leak.                                                           |

## Why the GitHub split is enforced in code

`connectGitHub()` calls `GET /user` with each token, reads the `x-oauth-scopes` response header,
and **refuses to start** if:

- both environment variables hold the same value;
- the metrics token carries `manage_billing:copilot`; or
- the billing token does not.

A fine-grained PAT returns no `x-oauth-scopes` header at all, so an empty scope list on the metrics
token is the healthy case — it means the token is fine-grained and structurally cannot reach
billing. See `assertTokenSeparation()` in `packages/core/src/auth/github.ts`.

This costs two API calls at startup. That is deliberate: a mis-scoped token discovered here is
cheap, whereas one discovered mid-collection leaves a half-written run to reason about. And a
comment in `.env.example` would not survive a hurried setup.

## How credentials are resolved

`getSecret()` resolves in one order everywhere: `process.env` → gitignored `.env` → Azure Key
Vault. Locally that means a `.env` file; in production the Function App's managed identity reads
Key Vault and **no standing secret exists at all**. Collector code is identical in both.

A blank value counts as absent, because `.env.example` ships every key present but empty — a
half-filled `.env` would otherwise mask Key Vault and fail later as a confusing 401.

Key Vault entry names are the env var lower-cased with dashes: `AIGOV_GITHUB_METRICS_PAT` →
`aigov-github-metrics-pat`.

## GitHub Enterprise Cloud

The estate is GHEC with data residency, which serves its own API host — a tenant at
`acme.ghe.com` answers on `api.acme.ghe.com`. `AIGOV_GITHUB_API_URL` sets it; it defaults to
`https://api.github.com` so the open-source path is unchanged. Pointing at github.com from a
data-residency tenant fails as an unknown token, which reads as a bad PAT rather than a wrong host.

Copilot seats are **Business**, so there are no enterprise-level Copilot endpoints. Several
organizations are therefore collected one at a time, and every row carries its organization —
see migration 0005.

Enterprise Cloud seat holders come from `GET /orgs/{org}/members` with the **metrics** token
(`read:org`); the billing token is answered with an empty list. The member list cannot name an
enterprise owner who belongs to no organization. `GET /enterprises/{ent}/consumed-licenses` would,
but answers 404 without `read:enterprise` — adding that scope to the billing token is the step that
closes the gap, and would also give the SAML identity that links a GitHub account to a person.

## Graph credentials — three options, one code path

`connectGraph()` takes the first that is configured, so switching between them changes no
collector code:

| Configured                  | Credential       | When                                                    |
| --------------------------- | ---------------- | ------------------------------------------------------- |
| `AIGOV_GRAPH_CERT_PATH`     | Certificate      | Tenants whose app-management policy bans secrets        |
| `AIGOV_GRAPH_CLIENT_SECRET` | Client secret    | Local development — simplest to set up                  |
| neither                     | Managed identity | **Production.** No credential to rotate, leak or expire |

A client secret is a bearer string: it leaks through logs, screenshots, clipboards and CI output,
and Microsoft caps it at 24 months. A certificate's private key never has to be transported —
only the public half is uploaded. Locally that advantage is largely theoretical, since the private
key then sits in a file beside the `.env` it was protecting.

In Azure the right answer is neither: grant the Function App's managed identity
`Reports.Read.All` and there is no credential at all. Getting there is a matter of removing
`AIGOV_GRAPH_CLIENT_SECRET`, not of changing code.

Azure ARM, Dataverse and the Power Platform API use `DefaultAzureCredential` — `az login`
locally, managed identity or the `AZURE_CLIENT_*` variables in production.

## Copilot Studio — one read-only identity, two grants

The Studio collector discovers environments itself (migration 0013) and then reads each one, so
its identity needs:

1. **Power Platform API read** — the environment list and `/licensing/entitlements/MCSMessages`.
   Two ways to grant it, neither yet proven for an application on this tenant:
   - the **Power Platform RBAC _Reader_ role** at tenant scope. Read-only, which is what is
     wanted, but the RBAC model is in preview and its coverage of the licensing routes for a
     service principal is undocumented;
   - **registering it as a Power Platform management application**
     (`pac admin application register --application-id <appId>`). GA, but the application is then
     treated as a Power Platform administrator — far beyond read. Use only if the Reader role
     does not reach the licensing route.
2. **A Dataverse application user in every environment to read**, with a custom security role
   granting Organization-level **Read** on _Copilot_ (`bot`), _Copilot component_ (`botcomponent`)
   and _Conversation transcript_ (`conversationtranscript`) — nothing else. The collector never
   selects transcript `content`, but the role cannot express that: the grant can read it, which is
   why this is the most sensitive credential here. An environment without the user answers 403 and
   is shown as **not readable — unknown**, never as empty.

Use a **certificate**, not a client secret (`AZURE_CLIENT_CERTIFICATE_PATH`), or the collector
Function App's managed identity once it exists. Delegated `az login` as a Power Platform
administrator works today for every environment where that person holds a Dataverse role; on
2026-10-10 that was about two thirds; the rest answered 403.

The licensing API's **per-agent** route (`/licensing/entitlements/MCSMessages/resources`) answered
403 to a delegated administrator token issued to the Azure CLI. Whether a token carrying a
Power Platform licensing permission fares better is the open question in PLAN.md §2.3; until then
agent-level credits come from the PPAC export.

## Rotation

| Credential                 | Rotation                              | Owner    |
| -------------------------- | ------------------------------------- | -------- |
| GitHub fine-grained PAT    | 90 days (GitHub max for fine-grained) | Operator |
| GitHub classic billing PAT | 90 days                               | Operator |
| Graph certificate          | 12 months, calendar reminder at 11    | Operator |
| Studio reader certificate  | 12 months, calendar reminder at 11    | Operator |
| Managed identities         | No rotation — no secret exists        | n/a      |

## Still open

- [ ] Confirm whether the enhanced-billing endpoint exposes `premium_request` SKUs for this org
      (PLAN.md §2.1 `[VERIFY]`). If it does, the classic PAT becomes unnecessary and the matrix
      loses a credential entirely.
- [ ] Smoke-test each client against live endpoints — blocked until `.env` is populated. The
      clients are implemented and unit-tested, but only the GitHub scope logic and the OData
      pagination walker have been exercised; token acquisition itself is unverified.
