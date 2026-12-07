#!/usr/bin/env bash
# Create (or bring up to date) the Entra app registration the panel signs people in with.
#
#   infra/scripts/create-login-app.sh <resource group>
#
# Run by a human after infra/main.bicep has deployed, signed in with `az login` as an Application
# Administrator or Cloud Application Administrator (admin consent for the sign-in scopes, and
# "assignment required", need one of those). It is safe to run again: every step checks first.
#
# What it sets up:
#
#   * a single-tenant registration, "AI Governance Panel", whose redirect URI is the Static Web
#     App's /.auth/login/aad/callback, with ID tokens enabled (the Static Web Apps runtime needs them)
#   * two app roles, Panel.Exec and Panel.Admin — the same strings the API checks
#   * its enterprise application with "Assignment required" on, so only people given a role can
#     even sign in; everyone else is refused by Entra before reaching the panel
#   * a federated credential trusting the Static Web App's managed identity (id-<prefix>-web), so
#     the registration has no client secret at all — nothing to store, leak or let expire
#
# What it does not do: assign people (Entra → Enterprise applications → AI Governance Panel →
# Users and groups), or set the Static Web App's settings — it prints that command, because the same
# call carries the database password (infra/README.md, step 9).
set -euo pipefail

rg="${1:-}"
if [[ -z "$rg" ]]; then
  echo "Usage: $0 <resource group, e.g. rg-aigov>" >&2
  exit 2
fi

display_name="AI Governance Panel"
fic_name="static-web-app-identity"
graph_app_id="00000003-0000-0000-c000-000000000000"
# Fixed so that re-running never replaces a role that people are already assigned to.
exec_role_id="aa48890a-0b72-43ec-aa62-9bdfa3234751"
admin_role_id="197dc8ab-38a0-46aa-99a9-fa5e9bf7e2b2"

tenant_id=$(az account show --query tenantId -o tsv)
swa_name=$(az staticwebapp list -g "$rg" --query "[0].name" -o tsv)
hostname=$(az staticwebapp list -g "$rg" --query "[0].defaultHostname" -o tsv)
identity_name=$(az identity list -g "$rg" --query "[?ends_with(name, '-web')] | [0].name" -o tsv)
if [[ -z "$swa_name" || -z "$identity_name" ]]; then
  echo "No Static Web App or web identity in '$rg'. Deploy infra/main.bicep first." >&2
  exit 1
fi
web_principal_id=$(az identity show -g "$rg" -n "$identity_name" --query principalId -o tsv)
web_client_id=$(az identity show -g "$rg" -n "$identity_name" --query clientId -o tsv)

workdir=$(mktemp -d)
trap 'rm -rf "$workdir"' EXIT

cat >"$workdir/roles.json" <<JSON
[
  {
    "id": "$exec_role_id",
    "value": "Panel.Exec",
    "displayName": "Panel.Exec",
    "description": "Aggregate cost, adoption and governance measures. Never a named individual.",
    "allowedMemberTypes": ["User"],
    "isEnabled": true
  },
  {
    "id": "$admin_role_id",
    "value": "Panel.Admin",
    "displayName": "Panel.Admin",
    "description": "Everything, including the measures that name individuals.",
    "allowedMemberTypes": ["User"],
    "isEnabled": true
  }
]
JSON

# openid, profile and email: what Static Web Apps asks for at sign-in, and nothing more.
scope_ids=$(az ad sp show --id "$graph_app_id" \
  --query "oauth2PermissionScopes[?value=='openid' || value=='profile' || value=='email'].id" -o tsv)
{
  printf '[{"resourceAppId":"%s","resourceAccess":[' "$graph_app_id"
  sep=""
  for id in $scope_ids; do
    printf '%s{"id":"%s","type":"Scope"}' "$sep" "$id"
    sep=","
  done
  printf ']}]'
} >"$workdir/access.json"

redirect_uri="https://$hostname/.auth/login/aad/callback"

app_id=$(az ad app list --display-name "$display_name" --query "[0].appId" -o tsv)
if [[ -z "$app_id" ]]; then
  app_id=$(az ad app create --display-name "$display_name" \
    --sign-in-audience AzureADMyOrg \
    --web-redirect-uris "$redirect_uri" \
    --enable-id-token-issuance true \
    --app-roles "@$workdir/roles.json" \
    --required-resource-accesses "@$workdir/access.json" \
    --query appId -o tsv)
  echo "  + app registration ($app_id)"
else
  # Redirect URI and ID tokens are brought back in line. App roles are left alone once they
  # exist: replacing them while people hold them is refused by Entra, and they never change.
  az ad app update --id "$app_id" \
    --web-redirect-uris "$redirect_uri" \
    --enable-id-token-issuance true \
    --required-resource-accesses "@$workdir/access.json"
  echo "  = app registration ($app_id), redirect URI and scopes refreshed"
fi

if [[ -z "$(az ad sp list --filter "appId eq '$app_id'" --query "[0].id" -o tsv)" ]]; then
  az ad sp create --id "$app_id" --output none
  echo "  + enterprise application"
fi
az ad sp update --id "$app_id" --set appRoleAssignmentRequired=true
echo "  = assignment required"

if [[ -z "$(az ad app federated-credential list --id "$app_id" --query "[?name=='$fic_name'].name" -o tsv)" ]]; then
  cat >"$workdir/fic.json" <<JSON
{
  "name": "$fic_name",
  "issuer": "https://login.microsoftonline.com/$tenant_id/v2.0",
  "subject": "$web_principal_id",
  "audiences": ["api://AzureADTokenExchange"],
  "description": "The panel's Static Web App signs in with its managed identity instead of a secret."
}
JSON
  az ad app federated-credential create --id "$app_id" --parameters "@$workdir/fic.json" --output none
  echo "  + federated credential for $identity_name"
else
  echo "  = federated credential"
fi

# Users may be barred from consenting to apps; consenting once here means nobody sees a prompt.
if az ad app permission admin-consent --id "$app_id" 2>/dev/null; then
  echo "  = admin consent for openid, profile, email"
else
  echo "  ! admin consent not granted (needs an administrator): Entra → App registrations →" \
    "$display_name → API permissions → Grant admin consent" >&2
fi

cat <<EOF

Done. Next (infra/README.md, step 9) — set these on the Static Web App, in the same call as the
database connection string:

  AZURE_CLIENT_ID=$app_id
  OVERRIDE_USE_MI_FIC_ASSERTION_CLIENTID=$web_client_id
  AIGOV_TENANT_ID=$tenant_id

and give people a role: Entra → Enterprise applications → $display_name → Users and groups.
EOF
