#!/usr/bin/env bash
# Grant Microsoft Graph application permissions to the collectors' managed identity.
#
#   infra/scripts/grant-graph-roles.sh <identity name>
#
# Run by a human who can grant admin consent (Global Administrator or Privileged Role
# Administrator), signed in with `az login`. A managed identity has no "API permissions" page in
# the portal: its Graph permissions are app-role assignments, which only Graph itself can make.
# That is what this script does, one POST per permission, skipping any already granted.
#
# What it grants — the same application permissions the local app registration holds
# (docs/permissions-matrix.md), and nothing more:
#
#   Reports.Read.All                        Microsoft 365 Copilot usage reports
#   AuditLogsQuery.Read.All                 Copilot interactions from the Purview audit log
#   CopilotCostManagement.Read.All          Copilot Credits per person, balance, spending policies
#   CopilotCostManagement-Reports.Read.All  Copilot Credits per service and funding class
#   User.Read.All                           the Cost Management API's user ids, as UPNs
#
# A trailing --cost-management, from when the last three were optional, is accepted and ignored.
set -euo pipefail

identity="${1:-}"
if [[ -z "$identity" ]]; then
  echo "Usage: $0 <identity name, e.g. id-aigov-collector>" >&2
  exit 2
fi

permissions=(
  Reports.Read.All
  AuditLogsQuery.Read.All
  CopilotCostManagement.Read.All
  CopilotCostManagement-Reports.Read.All
  User.Read.All
)

graph_app_id="00000003-0000-0000-c000-000000000000"

principal_id=$(az ad sp list --display-name "$identity" --query "[0].id" -o tsv)
if [[ -z "$principal_id" ]]; then
  echo "No service principal named '$identity'. Deploy infra/main.bicep first." >&2
  exit 1
fi
graph_sp_id=$(az ad sp show --id "$graph_app_id" --query id -o tsv)

existing=$(az rest --method GET \
  --uri "https://graph.microsoft.com/v1.0/servicePrincipals/$principal_id/appRoleAssignments" \
  --query "value[].appRoleId" -o tsv)

for permission in "${permissions[@]}"; do
  role_id=$(az ad sp show --id "$graph_app_id" \
    --query "appRoles[?value=='$permission' && contains(allowedMemberTypes, 'Application')].id | [0]" -o tsv)
  if [[ -z "$role_id" ]]; then
    echo "  ! $permission does not exist as an application permission in this tenant — skipped" >&2
    continue
  fi
  if grep -qx "$role_id" <<<"$existing"; then
    echo "  = $permission (already granted)"
    continue
  fi
  az rest --method POST \
    --uri "https://graph.microsoft.com/v1.0/servicePrincipals/$principal_id/appRoleAssignments" \
    --headers "Content-Type=application/json" \
    --body "{\"principalId\":\"$principal_id\",\"resourceId\":\"$graph_sp_id\",\"appRoleId\":\"$role_id\"}" \
    --output none
  echo "  + $permission"
done

echo "Done. Tokens already issued to the identity keep their old permissions for up to 24 hours."
