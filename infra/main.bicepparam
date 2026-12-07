// Parameters for infra/main.bicep. Nothing here is edited per deployment: who administers it, from
// where, and the SQL admin password are read from the environment at deploy time, so no personal
// identifier or secret is ever committed (infra/README.md, step 2). The GitHub tokens go straight
// into Key Vault afterwards.
using './main.bicep'

param location = 'westeurope'
// Only if SQL refuses the region above (RegionDoesNotAllowProvisioning) — e.g. spaincentral.
param sqlLocation = readEnvironmentVariable('AIGOV_SQL_LOCATION', '')
param prefix = 'aigov'

// The Entra user who administers SQL and runs the migrations.
param sqlEntraAdminLogin = readEnvironmentVariable('AIGOV_ADMIN_UPN')
param sqlEntraAdminObjectId = readEnvironmentVariable('AIGOV_ADMIN_OBJECT_ID')
param sqlAdminPassword = readEnvironmentVariable('AIGOV_SQL_ADMIN_PASSWORD')
// Basic (5 DTU, 2 GB) unless AIGOV_SQL_SKU says S0 or S1 — if pages turn slow.
param sqlSku = readEnvironmentVariable('AIGOV_SQL_SKU', 'Basic')

// Your public IP, to run `npm run db:migrate` against Azure SQL. Remove the rule once done.
param operatorIpAddress = readEnvironmentVariable('AIGOV_OPERATOR_IP', '')

// Who loads the GitHub tokens into Key Vault (usually the same person as the SQL admin).
param vaultOperatorObjectId = readEnvironmentVariable('AIGOV_ADMIN_OBJECT_ID')

param githubOrg = 'Contoso'
param githubApiUrl = 'https://api.contoso.ghe.com'

// Foundry is deferred (docs/operations.md). Turning it on also grants subscription-wide readers.
param collectFoundry = false
param foundryResourceIds = ''

param collectSchedule = '0 30 3 * * *'
param alertEmail = ''

// Graph through an app registration that trusts the collector identity, when nobody can grant the
// Graph permissions to the identity itself (infra/README.md, step 6).
param graphAppClientId = readEnvironmentVariable('AIGOV_GRAPH_APP_CLIENT_ID', '')
