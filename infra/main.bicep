// AI Governance Panel — everything the panel runs on, in one resource group.
//
// Authored here, run by a human (infra/README.md → "Deploying to Azure"). Nothing in this
// repository executes it.
//
//   az deployment group create -g <resource group> -f infra/main.bicep -p infra/main.bicepparam
//
// What it creates, and why each piece is shaped the way it is:
//
//   * Static Web App (Standard)      the web front end and the HTTP API as managed functions.
//                                    Standard for one reason: sign-in through this tenant's own
//                                    Entra registration, with roles assigned in Entra
//                                    (README → "Hosting shape").
//   * A second managed identity      the Static Web App's, used only to sign it in to its Entra
//                                    registration through a federated credential — so the login
//                                    holds no client secret to store or rotate.
//   * Azure SQL Basic (5 DTU, 2 GB)  the database, about 5 USD a month. Always on, so the first
//                                    page of the day does not wait for a paused database to wake.
//                                    The data is about 50 MB a half-year; S0 is one parameter away.
//   * Function App (Flex Consumption) the nightly collectors (apps/collector-host).
//   * User-assigned managed identity the collectors' only credential: Graph, Power Platform,
//                                    Dataverse, ARM, Key Vault, SQL and storage all accept it.
//                                    User-assigned rather than system-assigned so its client id
//                                    exists before the Function App does, and survives rebuilding
//                                    it — the Graph and Dataverse grants are made against it.
//   * Key Vault                      the two GitHub tokens, the only secrets the collectors hold.
//   * Storage                        the Functions host's own storage and the deployment package,
//                                    accessed by identity — shared keys are disabled.
//   * Log Analytics + App Insights   collector logs, and the alert on a night without a run.

targetScope = 'resourceGroup'

@description('Region for every resource. West Europe carries all of them, Static Web Apps included.')
param location string = 'westeurope'

@description('Region for the SQL server and database. Empty means the same as location. Popular regions periodically stop accepting new SQL servers (RegionDoesNotAllowProvisioning); the rest of the panel can stay where it is, a nightly collector and a handful of readers do not notice the distance.')
param sqlLocation string = ''

@description('Short prefix for resource names.')
@maxLength(8)
param prefix string = 'aigov'

@description('Entra user who administers the SQL server: their UPN.')
param sqlEntraAdminLogin string

@description('Object id of that Entra user.')
param sqlEntraAdminObjectId string

@description('SQL-authentication admin password. Required because the API signs in with a SQL user (managed functions hold no managed identity). Generate it, pass it at deploy time, never commit it.')
@secure()
param sqlAdminPassword string

@description('Database size. Basic is 5 DTU and 2 GB, ample for this data; S0 (10 DTU) if pages turn slow. Changing it is an online scale, no migration.')
@allowed(['Basic', 'S0', 'S1'])
param sqlSku string = 'Basic'

@description('Public IP allowed through the SQL firewall, for running migrations from a workstation. Empty for none.')
param operatorIpAddress string = ''

@description('Object id of the person who loads the GitHub tokens into Key Vault. Empty to grant it by hand.')
param vaultOperatorObjectId string = ''

@description('GitHub organization(s) holding Copilot seats, comma-separated.')
param githubOrg string

@description('GitHub API base URL. A data-residency enterprise has its own, e.g. https://api.<slug>.ghe.com.')
param githubApiUrl string = 'https://api.github.com'

@description('Collect Azure AI Foundry costs and metrics. Off while Foundry is deferred (docs/operations.md).')
param collectFoundry bool = false

@description('Foundry resource ids for token metrics, comma-separated. Only read when collectFoundry is on.')
param foundryResourceIds string = ''

@description('When the nightly collection runs. NCRONTAB, six fields, UTC.')
param collectSchedule string = '0 30 3 * * *'

@description('Email told when the collectors have not completed a run for over a day. Empty for no alert.')
param alertEmail string = ''

@description('Client id of an app registration that already holds the Graph permissions and trusts the collector identity through a federated credential. Empty: the identity holds the Graph permissions itself (infra/scripts/grant-graph-roles.sh).')
param graphAppClientId string = ''

var suffix = take(uniqueString(resourceGroup().id), 6)
var sqlRegion = empty(sqlLocation) ? location : sqlLocation
var names = {
  identity: 'id-${prefix}-collector'
  webIdentity: 'id-${prefix}-web'
  logs: 'log-${prefix}'
  insights: 'appi-${prefix}'
  vault: 'kv-${prefix}-${suffix}'
  storage: 'st${prefix}${suffix}'
  // A server moved to another region gets its own name: Resource Manager keeps a failed attempt's
  // name tied to its original region for a while, and refuses to reuse it elsewhere.
  sqlServer: sqlRegion == location ? 'sql-${prefix}-${suffix}' : 'sql-${prefix}-${take(uniqueString(resourceGroup().id, sqlRegion), 6)}'
  database: 'aigov'
  plan: 'plan-${prefix}-collector'
  functionApp: 'func-${prefix}-collector-${suffix}'
  staticWebApp: 'swa-${prefix}-${suffix}'
}

// Built-in role definition ids.
var roles = {
  keyVaultSecretsUser: '4633458b-17de-408a-b874-0445c86b69e6'
  keyVaultSecretsOfficer: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
  storageBlobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  storageQueueDataContributor: '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
  storageTableDataContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
  monitoringMetricsPublisher: '3913510d-42f4-4e42-8a64-420c390055eb'
}

// ---------------------------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------------------------

resource collectorIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.identity
  location: location
}

// ---------------------------------------------------------------------------------------------
// Monitoring
// ---------------------------------------------------------------------------------------------

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: names.logs
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: names.insights
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    // Telemetry only from Entra-authenticated senders: the instrumentation key alone cannot write.
    DisableLocalAuth: true
  }
}

resource insightsPublisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: insights
  name: guid(insights.id, collectorIdentity.id, roles.monitoringMetricsPublisher)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.monitoringMetricsPublisher)
    principalId: collectorIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// ---------------------------------------------------------------------------------------------
// Key Vault — the GitHub tokens
// ---------------------------------------------------------------------------------------------

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: names.vault
  location: location
  properties: {
    tenantId: tenant().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 90
    enablePurgeProtection: true
  }
}

resource vaultReader 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, collectorIdentity.id, roles.keyVaultSecretsUser)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsUser)
    principalId: collectorIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource vaultOfficer 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(vaultOperatorObjectId)) {
  scope: vault
  name: guid(vault.id, vaultOperatorObjectId, roles.keyVaultSecretsOfficer)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.keyVaultSecretsOfficer)
    principalId: vaultOperatorObjectId
    principalType: 'User'
  }
}

// ---------------------------------------------------------------------------------------------
// Storage — host storage and the deployment package, by identity only
// ---------------------------------------------------------------------------------------------

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: names.storage
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
}

resource deploymentContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'deployments'
}

// Blob for the package and the timer's singleton lock; queue and table for the host's own
// bookkeeping. All three scoped to this one account.
resource storageRoles 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for role in [roles.storageBlobDataOwner, roles.storageQueueDataContributor, roles.storageTableDataContributor]: {
    scope: storage
    name: guid(storage.id, collectorIdentity.id, role)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
      principalId: collectorIdentity.properties.principalId
      principalType: 'ServicePrincipal'
    }
  }
]

// ---------------------------------------------------------------------------------------------
// Azure SQL
// ---------------------------------------------------------------------------------------------

resource sqlServer 'Microsoft.Sql/servers@2023-08-01-preview' = {
  name: names.sqlServer
  location: sqlRegion
  properties: {
    administratorLogin: 'aigovadmin'
    administratorLoginPassword: sqlAdminPassword
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Enabled'
    administrators: {
      administratorType: 'ActiveDirectory'
      principalType: 'User'
      login: sqlEntraAdminLogin
      sid: sqlEntraAdminObjectId
      tenantId: tenant().tenantId
      // Off on purpose: the API's read-only `aigov_api` user is a SQL user (README → Database).
      azureADOnlyAuthentication: false
    }
  }
}

// Static Web Apps managed functions and Flex Consumption have no fixed outbound addresses, so the
// firewall admits Azure services. Authentication, not the network, is the control here.
resource sqlAllowAzure 'Microsoft.Sql/servers/firewallRules@2023-08-01-preview' = {
  parent: sqlServer
  name: 'AllowAllWindowsAzureIps'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource sqlAllowOperator 'Microsoft.Sql/servers/firewallRules@2023-08-01-preview' = if (!empty(operatorIpAddress)) {
  parent: sqlServer
  name: 'operator'
  properties: {
    startIpAddress: operatorIpAddress
    endIpAddress: operatorIpAddress
  }
}

resource database 'Microsoft.Sql/servers/databases@2023-08-01-preview' = {
  parent: sqlServer
  name: names.database
  location: sqlRegion
  // Basic rather than the serverless free offer: the free offer was refused in this subscription
  // (ProvisioningDisabled), and a paused serverless database makes the first page of the day wait
  // about a minute. Basic is always on for about 5 USD a month.
  sku: {
    name: sqlSku
    tier: sqlSku == 'Basic' ? 'Basic' : 'Standard'
  }
  properties: {
    maxSizeBytes: 2147483648 // 2 GB, Basic's ceiling; about 50 MB holds half a year today
    requestedBackupStorageRedundancy: 'Local'
  }
}

// ---------------------------------------------------------------------------------------------
// The collectors — Flex Consumption Function App
// ---------------------------------------------------------------------------------------------

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: names.plan
  location: location
  kind: 'functionapp'
  sku: {
    tier: 'FlexConsumption'
    name: 'FC1'
  }
  properties: {
    reserved: true
  }
}

var identityClientId = collectorIdentity.properties.clientId

resource functionApp 'Microsoft.Web/sites@2024-04-01' = {
  name: names.functionApp
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${collectorIdentity.id}': {} }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${deploymentContainer.name}'
          authentication: {
            type: 'UserAssignedIdentity'
            userAssignedIdentityResourceId: collectorIdentity.id
          }
        }
      }
      scaleAndConcurrency: {
        // A timer runs on one instance; 40 is the plan's floor for this setting, not a target.
        maximumInstanceCount: 40
        instanceMemoryMB: 2048
      }
      runtime: {
        name: 'node'
        version: '22'
      }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      appSettings: [
        // Host storage by identity.
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
        { name: 'AzureWebJobsStorage__credential', value: 'managedidentity' }
        { name: 'AzureWebJobsStorage__clientId', value: identityClientId }
        { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
        { name: 'APPLICATIONINSIGHTS_AUTHENTICATION_STRING', value: 'ClientId=${identityClientId};Authorization=AAD' }

        // Every Azure SDK credential in the collectors resolves to this identity.
        { name: 'AZURE_CLIENT_ID', value: identityClientId }
        { name: 'AIGOV_TENANT_ID', value: tenant().tenantId }
        // Graph by managed identity: a client id with neither certificate nor secret selects it.
        // With graphAppClientId, Graph goes through that app instead, the identity standing in for
        // its secret (packages/core/src/auth/entra.ts, connectGraph).
        { name: 'AIGOV_GRAPH_CLIENT_ID', value: empty(graphAppClientId) ? identityClientId : graphAppClientId }
        { name: 'AIGOV_GRAPH_FEDERATED_IDENTITY_CLIENT_ID', value: empty(graphAppClientId) ? '' : identityClientId }
        { name: 'AIGOV_KEYVAULT_NAME', value: vault.name }
        {
          name: 'AIGOV_SQL_CONNECTION'
          value: 'Server=tcp:${sqlServer.properties.fullyQualifiedDomainName},1433;Database=${names.database};Authentication=Active Directory Integrated;Encrypt=true;TrustServerCertificate=false'
        }

        { name: 'AIGOV_GITHUB_ORG', value: githubOrg }
        { name: 'AIGOV_GITHUB_API_URL', value: githubApiUrl }
        // Blank switches the surface off: the collectors treat an empty setting as absent.
        { name: 'AIGOV_AZURE_SUBSCRIPTION_ID', value: collectFoundry ? subscription().subscriptionId : '' }
        { name: 'AIGOV_AZURE_FOUNDRY_RESOURCE_IDS', value: collectFoundry ? foundryResourceIds : '' }

        { name: 'AIGOV_COLLECT_SCHEDULE', value: collectSchedule }
        { name: 'AIGOV_LOG_LEVEL', value: 'info' }
      ]
    }
  }
  dependsOn: [
    storageRoles
    vaultReader
    insightsPublisher
  ]
}

// Foundry reads cost and metrics across the subscription, so its grants live at that scope.
module foundryRoles 'modules/subscription-roles.bicep' = if (collectFoundry) {
  name: 'aigov-foundry-roles'
  scope: subscription()
  params: {
    principalId: collectorIdentity.properties.principalId
  }
}

// ---------------------------------------------------------------------------------------------
// The web app and API — Static Web Apps Standard
// ---------------------------------------------------------------------------------------------

// The Static Web App's own identity, and nothing else's. Its only job is the federated credential
// on the sign-in app registration (infra/scripts/create-login-app.sh): Entra trusts a token from
// this identity in place of a client secret. Microsoft's guidance is to give it to this one static
// web app only — any other resource holding it could sign in as the panel's registration.
resource webIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.webIdentity
  location: location
}

resource staticWebApp 'Microsoft.Web/staticSites@2023-12-01' = {
  name: names.staticWebApp
  location: location
  sku: {
    name: 'Standard'
    tier: 'Standard'
  }
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${webIdentity.id}': {}
    }
  }
  properties: {
    // Deployed by .github/workflows/deploy-swa.yml with the deployment token, not linked to a repo.
    allowConfigFileUpdates: true
  }
}

// ---------------------------------------------------------------------------------------------
// Alert: no completed collection for over a day
// ---------------------------------------------------------------------------------------------

resource actionGroup 'Microsoft.Insights/actionGroups@2023-01-01' = if (!empty(alertEmail)) {
  name: 'ag-${prefix}-collector'
  location: 'global'
  properties: {
    groupShortName: 'aigov'
    enabled: true
    emailReceivers: [
      {
        name: 'operator'
        emailAddress: alertEmail
        useCommonAlertSchema: true
      }
    ]
  }
}

// One rule for both failure modes: a run that failed and a run that never started (the app is
// stopped, the schedule broke, the deployment is empty). Either way there is no successful
// execution in the last 26 hours — a night plus slack for a slow run.
resource staleAlert 'Microsoft.Insights/scheduledQueryRules@2023-03-15-preview' = if (!empty(alertEmail)) {
  name: 'alert-${prefix}-collector-stale'
  location: location
  properties: {
    displayName: 'AI Governance Panel: no successful collection in 26 hours'
    severity: 2
    enabled: true
    scopes: [ insights.id ]
    evaluationFrequency: 'PT6H'
    windowSize: 'P2D'
    criteria: {
      allOf: [
        {
          query: 'let ok = toscalar(requests | where timestamp > ago(26h) and name == "collectNightly" and success == true | count); print Stale = ok | where Stale == 0'
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          failingPeriods: {
            numberOfEvaluationPeriods: 1
            minFailingPeriodsToAlert: 1
          }
        }
      ]
    }
    actions: {
      actionGroups: [ actionGroup.id ]
    }
  }
}

// ---------------------------------------------------------------------------------------------
// What the remaining manual steps need
// ---------------------------------------------------------------------------------------------

output staticWebAppName string = staticWebApp.name
output staticWebAppHostname string = staticWebApp.properties.defaultHostname
output webIdentityName string = webIdentity.name
output webIdentityClientId string = webIdentity.properties.clientId
output functionAppName string = functionApp.name
output keyVaultName string = vault.name
output sqlServerFqdn string = sqlServer.properties.fullyQualifiedDomainName
output databaseName string = names.database
output collectorIdentityName string = collectorIdentity.name
output collectorIdentityClientId string = identityClientId
output collectorIdentityPrincipalId string = collectorIdentity.properties.principalId
