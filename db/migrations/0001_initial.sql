-- 0001_initial — the unified data model (PLAN.md §4).
--
-- Every statement is idempotent. The migration runner applies batches sequentially and cannot
-- wrap DDL spanning GO separators in one transaction, so re-running a partially applied
-- migration must be safe.

IF SCHEMA_ID('panel') IS NULL EXEC('CREATE SCHEMA panel');
GO

IF OBJECT_ID('panel.SchemaVersion') IS NULL
CREATE TABLE panel.SchemaVersion (
    Version     int           NOT NULL PRIMARY KEY,
    AppliedUtc  datetime2(0)  NOT NULL CONSTRAINT DF_SchemaVersion_Applied DEFAULT SYSUTCDATETIME(),
    Description nvarchar(400) NOT NULL
);
GO

-- ---------------------------------------------------------------------------------------------
-- Dimensions
-- ---------------------------------------------------------------------------------------------

IF OBJECT_ID('panel.DimSurface') IS NULL
CREATE TABLE panel.DimSurface (
    SurfaceKey  tinyint      NOT NULL PRIMARY KEY,
    SurfaceName nvarchar(40) NOT NULL UNIQUE
);
GO

MERGE panel.DimSurface AS t
USING (VALUES (1,'GitHubCopilot'),(2,'M365Copilot'),(3,'CopilotStudio'),(4,'Foundry'))
      AS s(SurfaceKey, SurfaceName)
ON t.SurfaceKey = s.SurfaceKey
WHEN NOT MATCHED THEN INSERT (SurfaceKey, SurfaceName) VALUES (s.SurfaceKey, s.SurfaceName);
GO

IF OBJECT_ID('panel.DimDate') IS NULL
CREATE TABLE panel.DimDate (
    DateKey   int          NOT NULL PRIMARY KEY,   -- yyyymmdd
    [Date]    date         NOT NULL UNIQUE,
    [Year]    smallint     NOT NULL,
    [Month]   tinyint      NOT NULL,
    MonthName nvarchar(20) NOT NULL,
    [Quarter] tinyint      NOT NULL,
    DayOfWeek tinyint      NOT NULL,
    IsWeekend bit          NOT NULL
);
GO

-- Populate 2024-01-01 .. 2030-12-31 once.
IF NOT EXISTS (SELECT 1 FROM panel.DimDate)
BEGIN
    ;WITH n AS (
        SELECT 0 AS i
        UNION ALL SELECT i + 1 FROM n WHERE i < 2556
    )
    INSERT INTO panel.DimDate (DateKey, [Date], [Year], [Month], MonthName, [Quarter], DayOfWeek, IsWeekend)
    SELECT
        CONVERT(int, FORMAT(d, 'yyyyMMdd')),
        d,
        DATEPART(year, d),
        DATEPART(month, d),
        DATENAME(month, d),
        DATEPART(quarter, d),
        DATEPART(weekday, d),
        CASE WHEN DATEDIFF(day, '1900-01-01', d) % 7 IN (5, 6) THEN 1 ELSE 0 END
    FROM (SELECT DATEADD(day, i, '2024-01-01') AS d FROM n) x
    OPTION (MAXRECURSION 32767);
END
GO

-- Principals live in PER-SURFACE identity namespaces: a GitHub login and an Entra object id are
-- not the same key space, and nothing in the source data bridges them. PersonKey is reserved for
-- cross-surface identity resolution; until it is populated, any "blended distinct users" measure
-- counts one human once PER SURFACE. See docs/kpi-definitions.md.
IF OBJECT_ID('panel.DimPrincipal') IS NULL
CREATE TABLE panel.DimPrincipal (
    PrincipalKey    int           NOT NULL IDENTITY(1,1) PRIMARY KEY,
    SurfaceKey      tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalId     nvarchar(200) NOT NULL,
    Upn             nvarchar(320) NULL,
    DisplayName     nvarchar(200) NULL,
    IsPseudonymized bit           NOT NULL CONSTRAINT DF_DimPrincipal_Pseudo DEFAULT 0,
    PersonKey       int           NULL,
    Dept            nvarchar(100) NULL,   -- reserved; out of v1 scope (PLAN.md §12.4)
    DeptSource      nvarchar(40)  NULL,
    FirstSeenUtc    datetime2(0)  NOT NULL,
    LastSeenUtc     datetime2(0)  NOT NULL,
    CONSTRAINT UQ_DimPrincipal UNIQUE (SurfaceKey, PrincipalId)
);
GO

IF OBJECT_ID('panel.DimAgent') IS NULL
CREATE TABLE panel.DimAgent (
    AgentKey     int           NOT NULL IDENTITY(1,1) PRIMARY KEY,
    SurfaceKey   tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    AgentId      nvarchar(200) NOT NULL,
    Name         nvarchar(300) NULL,
    Environment  nvarchar(200) NULL,
    EnvClass     nvarchar(40)  NULL,
    Owner        nvarchar(320) NULL,
    Source       varchar(20)   NOT NULL CONSTRAINT CK_DimAgent_Source CHECK (Source IN ('A365','Dataverse')),
    FirstSeenUtc datetime2(0)  NOT NULL,
    LastSeenUtc  datetime2(0)  NOT NULL,
    CONSTRAINT UQ_DimAgent UNIQUE (SurfaceKey, AgentId)
);
GO

IF OBJECT_ID('panel.DimUnitRate') IS NULL
CREATE TABLE panel.DimUnitRate (
    SurfaceKey  tinyint        NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    Unit        varchar(20)    NOT NULL,
    Currency    char(3)        NOT NULL,
    RatePerUnit decimal(18,6)  NOT NULL,
    ValidFrom   date           NOT NULL,
    ValidTo     date           NULL,
    CONSTRAINT PK_DimUnitRate PRIMARY KEY (SurfaceKey, Unit, ValidFrom)
);
GO

-- Amendment A2. GitHub bills USD while Azure and M365 bill EUR, and "billed € beats computed €"
-- guarantees mixed-currency billed data arrives. Converting at config-authoring time would make
-- the number unauditable; a dated rate table makes "why does this say €4,200 when the invoice
-- said $4,500" answerable from a row.
IF OBJECT_ID('panel.DimFxRate') IS NULL
CREATE TABLE panel.DimFxRate (
    Currency  char(3)        NOT NULL,
    ValidFrom date           NOT NULL,
    EurPer1   decimal(18,8)  NOT NULL,
    CONSTRAINT PK_DimFxRate PRIMARY KEY (Currency, ValidFrom)
);
GO

MERGE panel.DimFxRate AS t
USING (VALUES ('EUR', CAST('2024-01-01' AS date), CAST(1.0 AS decimal(18,8)))) AS s(Currency, ValidFrom, EurPer1)
ON t.Currency = s.Currency AND t.ValidFrom = s.ValidFrom
WHEN NOT MATCHED THEN INSERT (Currency, ValidFrom, EurPer1) VALUES (s.Currency, s.ValidFrom, s.EurPer1);
GO

-- ---------------------------------------------------------------------------------------------
-- Facts
-- ---------------------------------------------------------------------------------------------

-- Amendment A1. Grain is explicit and the CHECK constraint below makes an inconsistent row
-- *impossible to insert* rather than merely discouraged. This is the defect most likely to
-- produce a plausible-looking wrong number: mixing tenant-level and per-user rows in one SUM
-- still returns a value, it is just double-counted.
IF OBJECT_ID('panel.FactConsumption') IS NULL
CREATE TABLE panel.FactConsumption (
    RowKey       char(64)      NOT NULL PRIMARY KEY,
    DateKey      int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey   tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey int           NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    AgentKey     int           NULL REFERENCES panel.DimAgent(AgentKey),
    Grain        varchar(12)   NOT NULL,
    Unit         varchar(20)   NOT NULL,
    Quantity     decimal(18,4) NOT NULL,
    Cost         decimal(18,6) NULL,
    Currency     char(3)       NULL,
    CostEur      decimal(18,6) NULL,
    CostSource   varchar(10)   NOT NULL,
    Collector    varchar(40)   NOT NULL,
    LoadedUtc    datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactConsumption_Grain_Values CHECK (Grain IN ('tenant','environment','agent','principal')),
    CONSTRAINT CK_FactConsumption_Unit CHECK (Unit IN ('premium_request','copilot_credit','token_in','token_out','prompt','license','session')),
    CONSTRAINT CK_FactConsumption_CostSource CHECK (CostSource IN ('computed','billed')),
    CONSTRAINT CK_FactConsumption_Grain_Keys CHECK (
        (Grain = 'principal'   AND PrincipalKey IS NOT NULL)
     OR (Grain = 'agent'       AND AgentKey     IS NOT NULL)
     OR (Grain IN ('tenant','environment') AND PrincipalKey IS NULL AND AgentKey IS NULL)
    ),
    CONSTRAINT CK_FactConsumption_Currency CHECK ((Cost IS NULL AND Currency IS NULL) OR (Cost IS NOT NULL AND Currency IS NOT NULL))
);
GO

IF OBJECT_ID('panel.FactAdoption') IS NULL
CREATE TABLE panel.FactAdoption (
    RowKey               char(64)     NOT NULL PRIMARY KEY,
    DateKey              int          NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey           tinyint      NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey         int          NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    ActiveFlag           bit          NOT NULL,
    FeatureBreakdownJson nvarchar(max) NULL,
    Collector            varchar(40)  NOT NULL,
    LoadedUtc            datetime2(0) NOT NULL
);
GO

IF OBJECT_ID('panel.FactLicense') IS NULL
CREATE TABLE panel.FactLicense (
    RowKey           char(64)     NOT NULL PRIMARY KEY,
    DateKey          int          NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey       tinyint      NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey     int          NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Assigned         bit          NOT NULL,
    LastActivityDate date         NULL,
    Collector        varchar(40)  NOT NULL,
    LoadedUtc        datetime2(0) NOT NULL
);
GO

IF OBJECT_ID('panel.FactGovernance') IS NULL
CREATE TABLE panel.FactGovernance (
    RowKey       char(64)     NOT NULL PRIMARY KEY,
    DateKey      int          NOT NULL REFERENCES panel.DimDate(DateKey),
    AgentKey     int          NOT NULL REFERENCES panel.DimAgent(AgentKey),
    OwnerPresent bit          NOT NULL,
    EnvClass     nvarchar(40) NULL,
    RiskScore    decimal(5,2) NULL,
    Collector    varchar(40)  NOT NULL,
    LoadedUtc    datetime2(0) NOT NULL
);
GO

-- ---------------------------------------------------------------------------------------------
-- Operational (amendment A3)
-- ---------------------------------------------------------------------------------------------

-- WatermarkValue is the high-water mark of DATA loaded, never of run time. See
-- packages/core/src/collector/incremental.ts for why that distinction matters.
IF OBJECT_ID('panel.CollectorState') IS NULL
CREATE TABLE panel.CollectorState (
    Collector           varchar(40)    NOT NULL PRIMARY KEY,
    WatermarkKind       varchar(12)    NOT NULL,
    WatermarkValue      nvarchar(100)  NULL,
    LastRunUtc          datetime2(0)   NULL,
    LastSuccessUtc      datetime2(0)   NULL,
    LastRowsWritten     int            NOT NULL CONSTRAINT DF_CollectorState_Rows DEFAULT 0,
    LastError           nvarchar(2000) NULL,
    ConsecutiveFailures int            NOT NULL CONSTRAINT DF_CollectorState_Fails DEFAULT 0,
    CONSTRAINT CK_CollectorState_Kind CHECK (WatermarkKind IN ('timestamp','date','reportDate','fileHash','snapshot'))
);
GO

-- ---------------------------------------------------------------------------------------------
-- Indexes. Shaped for the two dominant access patterns: the 90-day Overview scan and the
-- per-person drill-down that is the panel's primary purpose.
-- ---------------------------------------------------------------------------------------------

IF INDEXPROPERTY(OBJECT_ID('panel.FactConsumption'), 'IX_FactConsumption_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactConsumption_Scan
    ON panel.FactConsumption (DateKey, SurfaceKey, Grain)
    INCLUDE (Unit, Quantity, CostEur, CostSource);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactConsumption'), 'IX_FactConsumption_Principal', 'IndexID') IS NULL
CREATE INDEX IX_FactConsumption_Principal
    ON panel.FactConsumption (PrincipalKey, DateKey) WHERE PrincipalKey IS NOT NULL;
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactConsumption'), 'IX_FactConsumption_Agent', 'IndexID') IS NULL
CREATE INDEX IX_FactConsumption_Agent
    ON panel.FactConsumption (AgentKey, DateKey) WHERE AgentKey IS NOT NULL;
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactAdoption'), 'IX_FactAdoption_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactAdoption_Scan ON panel.FactAdoption (DateKey, SurfaceKey) INCLUDE (PrincipalKey, ActiveFlag);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactLicense'), 'IX_FactLicense_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactLicense_Scan ON panel.FactLicense (DateKey, SurfaceKey) INCLUDE (PrincipalKey, Assigned, LastActivityDate);
GO
