-- 0004_config_tables — make configuration queryable.
--
-- The KPI layer's governing rule is that every §5 measure is defined once, as a SQL view. Several
-- measures need configuration to be meaningful: a budget RAG status needs the budget, a prepaid
-- runway needs the prepaid balance, and a premium-request allowance needs the allowance.
--
-- A view cannot read a JSON file. So the JSON files stay the human-editable source of truth and
-- `npm run config:sync` loads them into these tables. The alternative — computing budget status in
-- the API layer — would put half of one KPI in SQL and half in TypeScript, which is exactly the
-- drift the single-definition rule exists to prevent.

IF OBJECT_ID('panel.DimBudget') IS NULL
CREATE TABLE panel.DimBudget (
    SurfaceKey tinyint       NOT NULL PRIMARY KEY REFERENCES panel.DimSurface(SurfaceKey),
    BudgetEur  decimal(18,2) NOT NULL,
    WarnAtPct  tinyint       NOT NULL CONSTRAINT DF_DimBudget_Warn DEFAULT 80,
    UpdatedUtc datetime2(0)  NOT NULL CONSTRAINT DF_DimBudget_Updated DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_DimBudget_Warn CHECK (WarnAtPct BETWEEN 1 AND 100),
    CONSTRAINT CK_DimBudget_Budget CHECK (BudgetEur > 0)
);
GO

-- Purchased or allowed quantities, effective-dated for the same reason rates are: restating a
-- capacity change must not silently move last quarter's runway.
IF OBJECT_ID('panel.DimCapacity') IS NULL
CREATE TABLE panel.DimCapacity (
    SurfaceKey   tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    CapacityKind varchar(40)   NOT NULL,
    Quantity     decimal(18,2) NOT NULL,
    ValidFrom    date          NOT NULL,
    CONSTRAINT PK_DimCapacity PRIMARY KEY (SurfaceKey, CapacityKind, ValidFrom),
    CONSTRAINT CK_DimCapacity_Kind CHECK (
        CapacityKind IN ('prepaid_credits', 'premium_request_allowance_per_user')
    )
);
GO

-- Indexes for the two dominant KPI access patterns: a 90-day scan by surface, and a per-agent
-- drill-down. FactConsumption already has these; the dimension side benefits from covering the
-- agent lookup that every §5.5 and §5.7 measure performs.
IF INDEXPROPERTY(OBJECT_ID('panel.DimAgent'), 'IX_DimAgent_Surface', 'IndexID') IS NULL
CREATE INDEX IX_DimAgent_Surface ON panel.DimAgent (SurfaceKey) INCLUDE (AgentId, Name, Owner, Source);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.DimPrincipal'), 'IX_DimPrincipal_Surface', 'IndexID') IS NULL
CREATE INDEX IX_DimPrincipal_Surface
    ON panel.DimPrincipal (SurfaceKey) INCLUDE (PrincipalId, Upn, DisplayName, IsPseudonymized);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactGovernance'), 'IX_FactGovernance_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactGovernance_Scan
    ON panel.FactGovernance (DateKey) INCLUDE (AgentKey, OwnerPresent, EnvClass);
GO
