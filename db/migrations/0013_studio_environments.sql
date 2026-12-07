-- 0013_studio_environments — find every Copilot Studio environment instead of being told.
--
-- The Studio collector read only the Dataverse URLs someone typed into
-- AIGOV_DATAVERSE_ENVIRONMENT_URLS. On a real tenant that is dozens of Dataverse environments,
-- agents in a fraction of them, and a list nobody would keep current. The Power Platform API lists them
-- all, so the collector now discovers them and records what it found — including the ones it could
-- not read, because "we could not look" and "there was nothing there" must never render the same.

-- ---------------------------------------------------------------------------------------------
-- Every environment the Power Platform API reports, and whether the collector could read it.
--
-- AccessStatus:  readable      the Dataverse bot tables answered
--                forbidden     401/403 — the collector's identity has no access there. Its agents
--                              and sessions are unknown, not zero.
--                no_dataverse  the environment has no Dataverse database, so no Studio agents
--                failed        any other error; the collector run reports it
--                skipped       outside AIGOV_DATAVERSE_ENVIRONMENT_URLS when that override is set
-- ---------------------------------------------------------------------------------------------
IF OBJECT_ID('panel.DimEnvironment') IS NULL
CREATE TABLE panel.DimEnvironment (
    EnvironmentId    nvarchar(64)  NOT NULL PRIMARY KEY,
    DisplayName      nvarchar(200) NULL,
    EnvironmentType  nvarchar(40)  NULL,
    State            nvarchar(40)  NULL,
    Region           nvarchar(60)  NULL,
    DataverseUrl     nvarchar(400) NULL,
    AccessStatus     varchar(16)   NOT NULL,
    AccessCheckedUtc datetime2(0)  NOT NULL,
    FirstSeenUtc     datetime2(0)  NOT NULL,
    LastSeenUtc      datetime2(0)  NOT NULL,
    CONSTRAINT CK_DimEnvironment_Access CHECK (
        AccessStatus IN ('readable', 'forbidden', 'no_dataverse', 'failed', 'skipped')
    )
);
GO

-- Agents carry the environment that holds them, so per-environment measures do not depend on
-- `DimAgent.Environment`, a display string that the inventory and the PPAC export each write.
IF COL_LENGTH('panel.DimAgent', 'EnvironmentId') IS NULL
ALTER TABLE panel.DimAgent ADD EnvironmentId nvarchar(64) NULL;
GO

-- Microsoft installs agents into tenant environments (Dynamics 365 Sales, Customer Service and the
-- like) — the large majority of bot rows on a real tenant. They are Microsoft's to govern, not
-- the organization's, and counting them would bury the agents people actually built under
-- a wall of "unowned" and "zombie" findings nobody can act on. Null means not yet known.
IF COL_LENGTH('panel.DimAgent', 'IsManaged') IS NULL
ALTER TABLE panel.DimAgent ADD IsManaged bit NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_DimAgent_Environment')
CREATE INDEX IX_DimAgent_Environment ON panel.DimAgent (EnvironmentId) INCLUDE (IsManaged);
GO

-- ---------------------------------------------------------------------------------------------
-- The tenant's Copilot Credit capacity, one snapshot per day.
--
-- From the Power Platform licensing API (`/licensing/entitlements/MCSMessages`). Consumption there
-- is **month to date**, a running total — so this is a snapshot table and not FactConsumption,
-- where summing daily rows would count the first of the month thirty times.
--
-- Tenant grain only. The per-agent route of the same API answers 403 (PLAN.md §2.3); agent-level
-- credits still come from the PPAC export.
-- ---------------------------------------------------------------------------------------------
IF OBJECT_ID('panel.FactCreditCapacity') IS NULL
CREATE TABLE panel.FactCreditCapacity (
    RowKey             char(64)      NOT NULL PRIMARY KEY,
    DateKey            int           NOT NULL REFERENCES panel.DimDate(DateKey),
    Grain              varchar(12)   NOT NULL CONSTRAINT CK_FactCreditCapacity_Grain CHECK (Grain = 'tenant'),
    Entitled           decimal(18,2) NULL,
    ConsumedMtd        decimal(18,2) NULL,
    ConsumedAsOf       date          NULL,
    Allocated          decimal(18,2) NULL,
    Available          decimal(18,2) NULL,
    CapacityStatus     nvarchar(40)  NULL,
    PayGoConsumedMtd   decimal(18,2) NULL,
    Collector          varchar(40)   NOT NULL,
    LoadedUtc          datetime2(0)  NOT NULL
);
GO

-- ---------------------------------------------------------------------------------------------
-- One watermark per environment.
--
-- Transcripts are incremental on `createdon`, and every environment has its own. A single
-- `studio-transcripts` watermark shared across environments made the second environment start
-- reading where the first had stopped, silently skipping its own earlier sessions. State names now
-- carry the environment id (`studio-transcripts:<guid>`), which needs more than 40 characters.
-- ---------------------------------------------------------------------------------------------
IF COL_LENGTH('panel.CollectorState', 'Collector') = 40
BEGIN
    DECLARE @pk sysname = (
        SELECT name FROM sys.key_constraints
        WHERE parent_object_id = OBJECT_ID('panel.CollectorState') AND type = 'PK');
    DECLARE @drop nvarchar(400) =
        N'ALTER TABLE panel.CollectorState DROP CONSTRAINT ' + QUOTENAME(@pk) + N';';
    EXEC sys.sp_executesql @drop;
    ALTER TABLE panel.CollectorState ALTER COLUMN Collector varchar(100) NOT NULL;
    ALTER TABLE panel.CollectorState ADD CONSTRAINT PK_CollectorState PRIMARY KEY (Collector);
END
GO

-- The shared rows are superseded by the per-environment ones. Left behind, they would show as a
-- permanently stale collector. Re-reading from scratch is safe: transcripts are kept for about 30
-- days, the backfill is 30 days, and every write is a RowKey MERGE.
DELETE FROM panel.CollectorState WHERE Collector IN ('studio-transcripts', 'studio-inventory');
GO
