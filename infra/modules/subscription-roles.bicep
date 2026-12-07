// Subscription-scope grants for the collectors' identity: Azure AI Foundry cost and token metrics
// are read across the subscription. Reader roles only — nothing here can change a resource.

targetScope = 'subscription'

@description('Principal id of the collectors\' user-assigned managed identity.')
param principalId string

var roles = [
  '43d0d8ad-25c7-4714-9337-8ba259a9fe05' // Monitoring Reader — Azure Monitor token metrics
  '72fafb9e-0641-4937-9268-a91bfd8191a3' // Cost Management Reader — billed cost
]

resource grants 'Microsoft.Authorization/roleAssignments@2022-04-01' = [
  for role in roles: {
    name: guid(subscription().id, principalId, role)
    properties: {
      roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
      principalId: principalId
      principalType: 'ServicePrincipal'
    }
  }
]
