# Infrastructure

Everything here is **authored, not executed**. The operator runs it; nothing in this repository creates
an Azure resource.

## Hosting shape: Static Web Apps Standard

| Piece     | Runs as                                                    | Signs in to SQL as                     |
| --------- | ---------------------------------------------------------- | -------------------------------------- |
| Web       | Static Web Apps **Standard**                               | —                                      |
| API       | SWA **managed functions**, Node 22 (`platform.apiRuntime`) | `aigov_api`, a password-based SQL user |
| Collector | Function App, Flex Consumption, nightly timer, not linked  | Its user-assigned managed identity     |

Standard (about 9 USD a month) is chosen for sign-in alone (decided 2026-11-30; it closes H-05 of
the hardening study):

- **Only this tenant's people can sign in**, through the panel's own Entra app registration.
- **Roles are assigned in Entra**, on the enterprise application, and reach the panel through the
  `rolesSource` function. A leaver whose account is disabled loses access with no step here.
- **No client secret.** The registration trusts the Static Web App's own managed identity
  (`id-<prefix>-web`) through a federated credential, so there is nothing to store or let expire.

The API still runs as managed functions, which cannot hold a managed identity — hence the SQL
password, contained by a read-only role. Standard would allow linking a separate Function App with
an identity instead; that is a later, separate change.

## `staticwebapp.config.json`

Sign-in, route protection and the API runtime.

- **`auth`** selects the custom Entra registration. Its issuer carries a placeholder,
  `__AIGOV_TENANT_ID__`, that the deploy workflow fills from the `AZURE_TENANT_ID` variable — a
  tenant-specific issuer is what keeps other tenants out. `clientIdSettingName` and
  `clientSecretSettingName` name application settings (step 9 below), not values;
  `OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID` is the documented switch to the managed identity in place
  of a secret.
- **`rolesSource`** points at `POST /api/auth/roles` (`apps/api/src/rolesSource.ts`), which Static
  Web Apps calls once per sign-in. It is allowed anonymously in the routes because it runs before
  the person has any role; Static Web Apps documents that it then stops answering external
  requests, and a forged call could only make it echo roles back, which grants nothing.

It must end up at the **root of the web build output** (`apps/web/dist/`), where SWA reads it. The
deploy workflow copies it there; it lives here so that access rules are reviewed as infrastructure
rather than buried in the frontend.

**These routes are a front door, not the control.** The API enforces the same rules itself
(`apps/api/src/principal.ts`), because a route rule edited in the portal must not be able to
silently open the personal measures, and because from Phase 3 the API is also reached through API
Management as an MCP server.

`/forbidden.html` is explicitly anonymous. The catch-all requires a panel role, so without that
exemption the "you have no access" page would itself be refused to the people it is for. It holds
no data.

## People and roles

Only accounts of this tenant that hold one of the panel's two app roles can sign in: the enterprise
application has **Assignment required** on, so Entra itself refuses everyone else. Every route
also requires one of the roles, and the API checks them again.

| Role          | Sees                                              |
| ------------- | ------------------------------------------------- |
| `Panel.Exec`  | Aggregate cost, adoption and governance measures  |
| `Panel.Admin` | Everything, including measures naming individuals |

Assign `Panel.Admin` to the smallest set of people who genuinely need individual detail — that
assignment, not the code, is what limits who can observe whom.

### Giving someone access

Entra admin center → **Enterprise applications** → _AI Governance Panel_ → **Users and groups** →
**Add user/group** → pick the person → pick `Panel.Exec` or `Panel.Admin` → **Assign**.

Worth knowing before it bites:

- **A change takes effect at the person's next sign-in.** Roles are read once, when they sign in;
  someone mid-session keeps what they had until the session ends or they sign out and back in.
- **Groups** can be assigned instead of people only with Entra ID P1 (part of Microsoft 365
  E3/E5 and Business Premium). Without it, assign person by person.
- **Leavers** lose access when their account is disabled. Review the assignments anyway — a person
  who changes role inside the company keeps theirs until someone removes it. Entra's access
  reviews can schedule that if the tenant has P2.
- The **Role management** page of the Static Web App no longer applies: with `rolesSource` set,
  Static Web Apps ignores invitations.

## Database

Azure SQL Basic (5 DTU, 2 GB), with **SQL authentication enabled** alongside Entra. That is the one place
this design departs from Entra-only, and only because managed functions have no identity. Defender
for Cloud will recommend Entra-only authentication; this section is the answer.

The API's user, `aigov_api`, belongs to `panel_api_reader` and nothing else. That role reads the
`vw_Kpi_*` views and the dataset-origin marker, and is refused every base table and every write —
proven by `packages/core/src/db/apiReader.int.test.ts`. A leaked password therefore exposes what a
`Panel.Admin` already sees, and nothing more.

Order of operations:

1. Point `AIGOV_SQL_CONNECTION` at the Azure database as the Entra admin and run
   `npm run db:migrate`. That creates the role (migration 0011) and grants it every KPI view
   (`db/views/900_api_reader_grants.sql`, re-applied on every migrate).
2. Run `infra/sql/create-api-reader.sql`, following the instructions at its top.
3. Put the resulting connection string in the Static Web App's application settings as
   `AIGOV_SQL_CONNECTION`. It lives nowhere else.

The collector uses its managed identity and needs read-write on the fact tables; it never uses
`aigov_api`. Its connection string says `Authentication=Active Directory Integrated`, which the
`mssql` driver resolves to `DefaultAzureCredential`. **Not** `Active Directory Default`: other
drivers accept that spelling, but `mssql` silently replaces it with SQL authentication, so
`client.ts` refuses it at startup rather than failing later with a misleading login error.

## Deploying the web app and API

`.github/workflows/deploy-swa.yml`, **run manually** (Actions → _Deploy web and API_ → Run
workflow). It never runs on push: publishing the panel to the tenant's people should be a decision,
not a side effect of a merge.

It needs one repository secret, `AZURE_STATIC_WEB_APPS_API_TOKEN` — the Static Web App's deployment
token (portal → the app → _Manage deployment token_). Reset the token there if it ever leaks.

What it ships:

- **Web:** `apps/web/dist`, built in the workflow, with `staticwebapp.config.json` copied in from
  here at the last step.
- **API:** `apps/api/deploy`, produced by `npm run build:api` (`scripts/bundle-functions.ts`). SWA builds
  the API folder in isolation and cannot resolve the `@aigov/core` workspace package, so it gets
  one self-contained bundle and `skip_api_build: true`. CI builds the bundle on every push, so a
  dependency that will not bundle fails a pull request rather than a deploy.

Application settings for the managed functions, in the portal (never in the repository):

| Setting                                  | Value                                                     |
| ---------------------------------------- | --------------------------------------------------------- |
| `AIGOV_SQL_CONNECTION`                   | The `aigov_api` connection string from _Database_ above   |
| `AZURE_CLIENT_ID`                        | The sign-in app registration's client id                  |
| `OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID` | The **web identity's** client id — not the registration's |
| `AIGOV_TENANT_ID`                        | The tenant id; `rolesSource` grants nothing without it    |
| `AIGOV_LOG_LEVEL`                        | Optional; `info` by default                               |

`create-login-app.sh` prints the middle three.

## Verify after the first deploy

Things the documentation does not settle, to check once on the live site:

- [ ] **Roles reach the panel.** A person assigned `Panel.Admin` signs in and sees the per-person
      tables; `/.auth/me` lists the role. Microsoft's pages do not show the token's `roles` claim
      in the `rolesSource` payload — `rolesSource.ts` reads both claim spellings, but if neither
      arrives everyone lands on `forbidden.html`, and the fallback is reading the assignments from
      Graph with the access token the payload also carries.
- [ ] An assigned `Panel.Exec` user opening a personal measure gets the API's **JSON 403**,
      rendered as the error state on the Licenses page. If it gets the HTML of `forbidden.html`
      instead, SWA's `responseOverrides` is rewriting API responses, and the 403 override needs
      scoping.
- [ ] Someone of this tenant **not** assigned a role is refused by Entra at sign-in (AADSTS50105).
- [ ] A personal Microsoft account or another tenant's account is refused at sign-in.
- [ ] `POST /api/auth/roles` from outside answers 404 or 401, not a role list. Harmless either way
      (see `staticwebapp.config.json` above), but worth knowing.
- [ ] `/api/health` answers anonymously; `/api/kpi` without a role is refused.

## Deploying to Azure — the first time, in order

`main.bicep` creates every resource; the steps around it are the grants and uploads Bicep cannot
make (database users, Graph permissions, secrets, deployment credentials). Each step says who can
run it. Commands are bash; run them from the repository root.

**0. Prerequisites.** Azure CLI with Bicep (`az bicep version`), Node 22 and `npm ci` for step 4. Sign in and choose the subscription; you need **Owner** on it — the template assigns roles,
which Contributor cannot:

```bash
az login
az account set -s "<subscription name or id>"
az role assignment list --assignee "$(az ad signed-in-user show --query id -o tsv)" \
  --scope "/subscriptions/$(az account show --query id -o tsv)" --include-inherited \
  --query "[].roleDefinitionName" -o tsv          # must include Owner
```

A subscription that has never hosted these services may need their providers registered once
(`az provider show -n <name> --query registrationState` to check):

```bash
for p in Microsoft.Web Microsoft.Sql Microsoft.KeyVault Microsoft.Storage \
  Microsoft.OperationalInsights Microsoft.Insights Microsoft.ManagedIdentity; do
  az provider register -n "$p"
done
```

**1. Resource group.**

```bash
az group create -n rg-aigov -l westeurope
```

**2. Parameters.** `main.bicepparam` reads who you are, where you are and the SQL admin password
from the environment, so nothing personal is ever committed. In the same shell as step 3:

```bash
export AIGOV_ADMIN_UPN="$(az ad signed-in-user show --query userPrincipalName -o tsv)"
export AIGOV_ADMIN_OBJECT_ID="$(az ad signed-in-user show --query id -o tsv)"
export AIGOV_OPERATOR_IP="$(curl -s https://api.ipify.org)"   # SQL firewall, for step 4
export AIGOV_SQL_ADMIN_PASSWORD="$(openssl rand -base64 32)"
echo "$AIGOV_SQL_ADMIN_PASSWORD"   # into the password manager now — it is not recoverable
```

The SQL admin password is a break-glass credential: nothing uses it day to day.

If the deployment fails with `RegionDoesNotAllowProvisioning` on the SQL server, the region has
stopped taking new SQL servers for now — a capacity measure Azure applies to popular regions. Put
SQL alone somewhere else and run step 3 again; everything else stays put:

```bash
export AIGOV_SQL_LOCATION=spaincentral   # or northeurope, swedencentral, francecentral
```

**3. Deploy the template.** Preview first, then deploy:

```bash
az deployment group what-if -g rg-aigov -f infra/main.bicep -p infra/main.bicepparam
az deployment group create -g rg-aigov -f infra/main.bicep -p infra/main.bicepparam \
  --query properties.outputs
```

The outputs name everything the next steps need; keep them at hand.

**4. Database schema, then its two users.** Migrations run from your workstation as the Entra
admin; the variable on the command line wins over `.env`.

```bash
AIGOV_SQL_CONNECTION="Server=tcp:<sqlServerFqdn>,1433;Database=aigov;Authentication=Active Directory Integrated;Encrypt=true" \
  npm run db:migrate
AIGOV_SQL_CONNECTION="…same…" npm run config:sync
```

Then, in the portal's query editor on the `aigov` database signed in as the Entra admin, run
`infra/sql/create-collector-user.sql` and `infra/sql/create-api-reader.sql` (its instructions are
at its top). Afterwards close the firewall again: `unset AIGOV_OPERATOR_IP` and redeploy, or
delete the `operator` firewall rule.

**5. GitHub tokens into Key Vault.** `read -rs` keeps them out of shell history.

```bash
read -rs PAT && az keyvault secret set --vault-name <keyVaultName> -n aigov-github-metrics-pat --value "$PAT" -o none
read -rs PAT && az keyvault secret set --vault-name <keyVaultName> -n aigov-github-billing-pat --value "$PAT" -o none
unset PAT
```

**6. Graph permissions for the identity** — needs a Global Administrator or Privileged Role
Administrator:

```bash
infra/scripts/grant-graph-roles.sh id-aigov-collector
```

It grants the five application permissions in `docs/permissions-matrix.md`: usage reports, the
audit log, the two Copilot Cost Management reads and `User.Read.All`.

Nobody with either role at hand? Reuse a consent that already exists. The development app
registration already holds all five; its owner — no admin role needed — adds a federated
credential trusting the identity (the app → _Certificates & secrets_ → _Federated credentials_ →
scenario _Managed identity_ → `id-aigov-collector`). Then redeploy step 3 with that app's client id:

```bash
export AIGOV_GRAPH_APP_CLIENT_ID=<the app's Application (client) ID>
```

The collector then signs in to Graph as that app, its identity standing in for the secret. The
cost: Graph sign-in logs no longer tell development from production. Granting the identity its own
permissions later and redeploying without the variable switches back.

**7. Copilot Studio access for the identity.** The same two grants the local identity holds
(_Copilot Studio — one read-only identity_ in `docs/permissions-matrix.md`), now for
`id-aigov-collector` (client id in the outputs): Power Platform API read, and an application user
with the read-only security role in each environment to collect. This is the step most likely to
need iteration — until it is done those environments show as _not readable_ rather than empty,
and the rest of the run is unaffected.

**8. Deploy the collectors.** GitHub Actions signs in to Azure by OIDC, so no publish profile or
secret is stored:

1. Entra → App registrations → a new registration (for example `aigov-deploy`).
   Under _Certificates & secrets → Federated credentials_ add one, scenario **Other issuer**,
   with issuer `https://token.actions.contoso.ghe.com` (this enterprise has data
   residency; on github.com it would be `token.actions.githubusercontent.com`), audience
   `api://AzureADTokenExchange`, and subject

   ```
   repo:Contoso@<org-id>/ai-governance-panel@<repo-id>:environment:production
   ```

   This enterprise puts the **immutable ids** of the organization and repository into the subject,
   so a repository later created under the same name cannot deploy. The plain
   `repo:Contoso/ai-governance-panel:…` form fails with AADSTS700213; when in doubt, the
   _Sign in to Azure_ step logs the exact subject it presented.

2. Give it **Website Contributor** on the Function App only.
3. In the repository, create the environment `production` with variables
   `AZURE_DEPLOY_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`,
   `AZURE_COLLECTOR_APP_NAME` (the `functionAppName` output).
4. Actions → _Deploy collectors_ → Run workflow.

**9. Sign-in, then the web app and API.** First the Entra app registration — needs an Application
Administrator or Cloud Application Administrator:

```bash
infra/scripts/create-login-app.sh rg-aigov
```

It prints three settings. Set them together with the API's connection string from step 4, in one
call, then the deployment token, then run the workflow (_Deploying the web app and API_ above):

```bash
az staticwebapp appsettings set -n <staticWebAppName> --setting-names \
  AIGOV_SQL_CONNECTION="Server=tcp:<sqlServerFqdn>,1433;Database=aigov;User Id=aigov_api;Password=<…>;Encrypt=true;TrustServerCertificate=false" \
  AZURE_CLIENT_ID=<printed> \
  OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID=<printed> \
  AIGOV_TENANT_ID=<printed>
# Repository secret AZURE_STATIC_WEB_APPS_API_TOKEN:
az staticwebapp secrets list -n <staticWebAppName> --query properties.apiKey -o tsv
```

The web workflow also reads `AZURE_TENANT_ID` from the `production` environment (step 8) to fill
the sign-in issuer, and stops if it is missing.

**10. First collection.** Portal → the Function App → `collectNightly` → _Test/Run_, rather than
waiting for 03:30 UTC. The first run backfills what each source still holds (GitHub about a
year, Purview 180 days, Studio transcripts 30 days). **Manual CSV loads do not travel** from the
local database: re-run `npm run ingest` for each file with `AIGOV_SQL_CONNECTION` pointed at Azure,
as in step 4.

**11. Give people access** — _People and roles_ above — and work through _Verify after the first
deploy_.

### Still open

- The rest of the §5.10 alert rules. The template carries one: no successful collection in 26
  hours, by email, when `alertEmail` is set. Budget alerts wait on the Teams-or-email decision.
