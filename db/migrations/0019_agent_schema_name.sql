-- 0019_agent_schema_name — the Dataverse schema name of each Copilot Studio agent.
--
-- The Purview audit log names a Studio agent as `Copilot.Studio.<environment id>-<schema name>`,
-- never by its bot id. The inventory has always read `schemaname` but kept it only as a fallback
-- display name, so audit activity could be matched to an environment but not to an agent. Stored
-- here, it joins the two: usage from the audit log — including environments whose Dataverse the
-- collector cannot read — lands on the agent the inventory knows.

IF COL_LENGTH('panel.DimAgent', 'SchemaName') IS NULL
ALTER TABLE panel.DimAgent ADD SchemaName nvarchar(200) NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_DimAgent_Schema')
CREATE INDEX IX_DimAgent_Schema ON panel.DimAgent (EnvironmentId, SchemaName) WHERE SchemaName IS NOT NULL;
GO
