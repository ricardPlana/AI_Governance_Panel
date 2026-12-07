-- 0005_scope — make room for more than one GitHub organization.
--
-- The estate is GitHub Enterprise Cloud with several organizations, each holding Copilot
-- **Business** seats. Business has no enterprise-level Copilot endpoints, so metrics and seats are
-- still collected per organization — there is simply more than one of them now.
--
-- That breaks the row keys. A tenant-grain metrics row keyed on
-- ('FactConsumption', 'GitHubCopilot', DateKey, 'tenant', Unit) is identical for every
-- organization, so the second org's MERGE **overwrites** the first. The failure is silent and
-- inverted from the usual one: not a double count, but a quiet loss — the panel would report one
-- organization's numbers as though they were the whole estate, with no error anywhere.
--
-- A person holding a seat in two organizations has the same problem, and there it costs money:
-- two billable seats collapsing into one licence row understates spend.
--
-- `Scope` names the sub-boundary a row belongs to within its surface — a GitHub organization
-- today, and the natural home for a Copilot Studio or Foundry environment if those ever need to
-- be distinguished at tenant grain. It is nullable because most rows do not have one: an
-- agent-grain row is already identified by its agent, and a principal-grain row by its principal.

IF COL_LENGTH('panel.FactConsumption', 'Scope') IS NULL
    ALTER TABLE panel.FactConsumption ADD Scope nvarchar(200) NULL;
GO

IF COL_LENGTH('panel.FactAdoption', 'Scope') IS NULL
    ALTER TABLE panel.FactAdoption ADD Scope nvarchar(200) NULL;
GO

IF COL_LENGTH('panel.FactLicense', 'Scope') IS NULL
    ALTER TABLE panel.FactLicense ADD Scope nvarchar(200) NULL;
GO

-- The scan indexes carry Scope so a per-organization breakdown does not become a key lookup per
-- row. Dropped and recreated rather than altered — INCLUDE lists cannot be extended in place.
IF INDEXPROPERTY(OBJECT_ID('panel.FactConsumption'), 'IX_FactConsumption_Scan', 'IndexID') IS NOT NULL
    DROP INDEX IX_FactConsumption_Scan ON panel.FactConsumption;
GO

CREATE INDEX IX_FactConsumption_Scan
    ON panel.FactConsumption (DateKey, SurfaceKey, Grain)
    INCLUDE (Unit, Quantity, CostEur, CostSource, Scope);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactAdoption'), 'IX_FactAdoption_Scan', 'IndexID') IS NOT NULL
    DROP INDEX IX_FactAdoption_Scan ON panel.FactAdoption;
GO

CREATE INDEX IX_FactAdoption_Scan
    ON panel.FactAdoption (DateKey, SurfaceKey, Grain)
    INCLUDE (PrincipalKey, ActiveFlag, Scope);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactLicense'), 'IX_FactLicense_Scan', 'IndexID') IS NOT NULL
    DROP INDEX IX_FactLicense_Scan ON panel.FactLicense;
GO

CREATE INDEX IX_FactLicense_Scan
    ON panel.FactLicense (DateKey, SurfaceKey)
    INCLUDE (PrincipalKey, Assigned, LastActivityDate, Scope);
GO
