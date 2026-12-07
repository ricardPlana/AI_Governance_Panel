-- §5.7 Governance & inventory, §5.8 Ops & data quality.

-- ---------------------------------------------------------------------------------------------
-- Agent inventory, from the most recent governance snapshot.
--
-- Counts are reported **per source**. Since migration 0003, "agent" spans Copilot Studio agents
-- and Azure model deployments — both are non-human actors the organization is accountable for,
-- but a single blended count would answer no useful question.
--
-- Microsoft-installed Studio agents (`IsManaged`, migration 0013) are left out: the large
-- majority of bot rows on a real tenant, none of which the organization can own or retire.
-- vw_Kpi_StudioEnvironments counts them separately.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_AgentInventory AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactGovernance
)
SELECT
    g.Source,
    s.SurfaceName,
    COUNT(*) AS Agents,
    -- An agent with no governance snapshot has no recorded owner, which is exactly the state the
    -- page exists to surface. Counting only agents that have a snapshot would hide every Azure
    -- deployment, because the Foundry collector writes no governance rows — and those are the
    -- largest consumers in the estate.
    SUM(CASE WHEN f.OwnerPresent = 1 THEN 0 ELSE 1 END) AS AgentsWithoutOwner,
    SUM(CASE WHEN f.EnvClass IS NULL THEN 1 ELSE 0 END) AS AgentsWithoutEnvClass,
    SUM(CASE WHEN f.AgentKey IS NULL THEN 1 ELSE 0 END) AS AgentsWithoutSnapshot
FROM panel.DimAgent g
JOIN panel.DimSurface s ON s.SurfaceKey = g.SurfaceKey
LEFT JOIN latest ON 1 = 1
LEFT JOIN panel.FactGovernance f
       ON f.AgentKey = g.AgentKey AND f.DateKey = latest.DateKey
WHERE COALESCE(g.IsManaged, 0) = 0
GROUP BY g.Source, s.SurfaceName;
GO

-- Agents with no owner, and how long they have been that way.
--
-- The duration is the point. A newly created agent without an owner is a paperwork gap; one that
-- has been unowned for two months is a governance failure, and only the dated snapshot history
-- distinguishes them.
CREATE OR ALTER VIEW panel.vw_Kpi_AgentsWithoutOwner AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactGovernance
),
unowned_since AS (
    SELECT f.AgentKey, MIN(d.[Date]) AS UnownedSince
    FROM panel.FactGovernance f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    WHERE f.OwnerPresent = 0
    GROUP BY f.AgentKey
)
SELECT
    g.AgentId,
    g.Name AS AgentName,
    g.Environment,
    g.Source,
    s.SurfaceName,
    u.UnownedSince,
    DATEDIFF(day, u.UnownedSince, CAST(SYSUTCDATETIME() AS date)) AS DaysUnowned
FROM panel.FactGovernance f
JOIN latest ON latest.DateKey = f.DateKey
JOIN panel.DimAgent g ON g.AgentKey = f.AgentKey
JOIN panel.DimSurface s ON s.SurfaceKey = g.SurfaceKey
LEFT JOIN unowned_since u ON u.AgentKey = f.AgentKey
WHERE f.OwnerPresent = 0;
GO

-- ---------------------------------------------------------------------------------------------
-- Zombie agents: consuming, but nobody is talking to them.
--
-- Defined over 30 days as credits or tokens above zero with zero sessions. Sessions are only
-- available for Copilot Studio, so a Foundry deployment can never qualify — it has no session
-- concept at all, and flagging one would be an artefact of the query rather than a finding.
--
-- "Zero sessions" is only evidence where the collector could read the agent's environment. In an
-- environment that refused it — or one never matched to the agent — zero means unknown, and the
-- agent is not accused. Microsoft-installed agents are excluded: nobody here can retire them.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_ZombieAgents AS
WITH usage AS (
    SELECT
        c.AgentKey,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.Quantity ELSE 0 END) AS Credits,
        SUM(CASE WHEN c.Unit = 'session' THEN c.Quantity ELSE 0 END)        AS Sessions,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.AmountEur ELSE 0 END) AS WastedEur
    FROM panel.vw_ConsumptionEur c
    WHERE c.SurfaceKey = 3
      AND c.AgentKey IS NOT NULL
      AND c.[Date] >= DATEADD(day, -30, CAST(SYSUTCDATETIME() AS date))
    GROUP BY c.AgentKey
)
SELECT
    g.AgentId,
    g.Name AS AgentName,
    g.Environment,
    g.Owner,
    CAST(u.Credits AS decimal(18, 0))   AS Credits30d,
    CAST(u.WastedEur AS decimal(18, 2)) AS WastedEur30d
FROM usage u
JOIN panel.DimAgent g ON g.AgentKey = u.AgentKey
JOIN panel.DimEnvironment e ON e.EnvironmentId = g.EnvironmentId
WHERE u.Credits > 0 AND u.Sessions = 0
  AND e.AccessStatus = 'readable'
  AND COALESCE(g.IsManaged, 0) = 0;
GO

-- ---------------------------------------------------------------------------------------------
-- §5.7 coverage / §5.8 ops — is the data any good today?
--
-- GitHub gets a 72-hour freshness allowance because its metrics genuinely lag 2-3 UTC days.
-- Holding it to the same 24-hour bar as the others would show a permanent false alarm, and a
-- permanently red indicator is one nobody reads.
-- ---------------------------------------------------------------------------------------------
--
-- `Status` accounts for holes as well as failures. A collector that walks a day at a time can run
-- successfully every night over a history missing a day it gave up on: LastError is null,
-- ConsecutiveFailures is 0, and the only tell is a trend line one day short. That reads 'ok', and
-- a green that would be good news if it were true is the exact shape of defect this panel keeps
-- finding — so an unretryable gap makes it 'incomplete' instead. See migration 0016.
CREATE OR ALTER VIEW panel.vw_Kpi_CollectorHealth AS
WITH gaps AS (
    SELECT
        Collector,
        SUM(CASE WHEN Attempts <  5 THEN 1 ELSE 0 END) AS OutstandingGaps,
        SUM(CASE WHEN Attempts >= 5 THEN 1 ELSE 0 END) AS ExhaustedGaps
    FROM panel.CollectorGap
    WHERE ResolvedUtc IS NULL
    GROUP BY Collector
)
SELECT
    s.Collector,
    s.WatermarkKind,
    s.WatermarkValue,
    s.LastRunUtc,
    s.LastSuccessUtc,
    s.LastRowsWritten,
    s.LastError,
    s.ConsecutiveFailures,
    -- Days the next run will re-request, and days it has stopped re-requesting.
    COALESCE(g.OutstandingGaps, 0) AS OutstandingGaps,
    COALESCE(g.ExhaustedGaps, 0)   AS ExhaustedGaps,
    DATEDIFF(hour, s.LastSuccessUtc, SYSUTCDATETIME()) AS HoursSinceSuccess,
    CASE WHEN s.Collector LIKE 'github-%' THEN 72 ELSE 24 END AS SlaHours,
    CASE
        WHEN s.LastSuccessUtc IS NULL THEN 'never-run'
        WHEN s.ConsecutiveFailures > 0 THEN 'failing'
        WHEN DATEDIFF(hour, s.LastSuccessUtc, SYSUTCDATETIME())
             > CASE WHEN s.Collector LIKE 'github-%' THEN 72 ELSE 24 END THEN 'stale'
        -- Running fine, over an incomplete history. Deliberately not 'ok'.
        WHEN COALESCE(g.ExhaustedGaps, 0) > 0 THEN 'incomplete'
        ELSE 'ok'
    END AS Status
FROM panel.CollectorState s
LEFT JOIN gaps g ON g.Collector = s.Collector;
GO

-- ---------------------------------------------------------------------------------------------
-- Every unit a collector could not load, and what has been done about it.
--
-- The GitHub report host refuses individual day files occasionally — one partition while its
-- neighbours download fine. The collector records the gap and moves on, because throwing stalls it
-- permanently, and the next run re-requests what is recorded here.
--
-- Resolved rows are kept. A day that failed four times and then loaded is a fact about the host,
-- and a row that vanished on success could not show the history of a flaky partition.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CollectionGaps AS
SELECT
    g.Collector,
    g.GapKey,
    g.GapDate,
    g.Attempts,
    g.FirstSeenUtc,
    g.LastAttemptUtc,
    g.LastError,
    g.ResolvedUtc,
    DATEDIFF(day, g.FirstSeenUtc, SYSUTCDATETIME()) AS DaysOpen,
    CASE
        WHEN g.ResolvedUtc IS NOT NULL THEN 'resolved'
        WHEN g.Attempts >= 5           THEN 'exhausted'
        ELSE 'retrying'
    END AS GapStatus
FROM panel.CollectorGap g;
GO

-- Per-surface coverage, for the §5.7 page.
CREATE OR ALTER VIEW panel.vw_Kpi_DataCoverage AS
WITH mapped AS (
    SELECT
        h.*,
        CASE
            WHEN h.Collector LIKE 'github-%'  THEN 'GitHubCopilot'
            WHEN h.Collector LIKE 'm365-%'    THEN 'M365Copilot'
            WHEN h.Collector LIKE 'studio-%'  THEN 'CopilotStudio'
            WHEN h.Collector LIKE 'foundry-%' THEN 'Foundry'
        END AS SurfaceName
    FROM panel.vw_Kpi_CollectorHealth h
)
SELECT
    s.SurfaceName,
    COUNT(m.Collector) AS Collectors,
    SUM(CASE WHEN m.Status = 'ok' THEN 1 ELSE 0 END) AS Healthy,
    CAST(SUM(CASE WHEN m.Status = 'ok' THEN 1 ELSE 0 END) * 100.0
         / NULLIF(COUNT(m.Collector), 0) AS decimal(9, 2)) AS HealthyPct,
    MAX(m.HoursSinceSuccess) AS WorstHoursSinceSuccess,
    CASE WHEN SUM(CASE WHEN m.Status <> 'ok' THEN 1 ELSE 0 END) > 0 THEN 0 ELSE 1 END AS IsFresh
FROM panel.DimSurface s
LEFT JOIN mapped m ON m.SurfaceName = s.SurfaceName
GROUP BY s.SurfaceName;
GO

-- Row volume by fact table and day, so an ingest that silently halves is visible.
CREATE OR ALTER VIEW panel.vw_Kpi_IngestVolume AS
SELECT [Date], 'FactConsumption' AS FactTable, COUNT(*) AS Rows
FROM panel.FactConsumption f JOIN panel.DimDate d ON d.DateKey = f.DateKey
GROUP BY [Date]
UNION ALL
SELECT [Date], 'FactAdoption', COUNT(*)
FROM panel.FactAdoption f JOIN panel.DimDate d ON d.DateKey = f.DateKey
GROUP BY [Date]
UNION ALL
SELECT [Date], 'FactLicense', COUNT(*)
FROM panel.FactLicense f JOIN panel.DimDate d ON d.DateKey = f.DateKey
GROUP BY [Date]
UNION ALL
SELECT [Date], 'FactGovernance', COUNT(*)
FROM panel.FactGovernance f JOIN panel.DimDate d ON d.DateKey = f.DateKey
GROUP BY [Date];
GO

-- ---------------------------------------------------------------------------------------------
-- Consumption the euro totals cannot price.
--
-- The base view has existed since M7, but nothing selected from it, so the gap it was built to
-- expose stayed invisible. That is not academic: a missing USD rate left every GitHub billed row
-- unconverted, spend read as nothing, and the only visible symptom was a budget tile that said
-- "not measured" — correct, but silent about why.
--
-- Distinguishes the two causes, because the fixes differ. A missing FX rate means the money is
-- known but not comparable; a missing unit rate means the quantity was never priced at all.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_UnpricedConsumption AS
SELECT
    c.SurfaceName,
    c.Unit,
    COUNT(*)                                   AS RowCountUnpriced,
    CAST(SUM(c.Quantity) AS decimal(18, 2))    AS QuantityUnpriced,
    MIN(c.[Date])                              AS FirstDate,
    MAX(c.[Date])                              AS LastDate,
    --Decided per row rather than per surface: the same unit can arrive both billed and metered, so
    -- asking whether *any* row of this unit has a currency misattributes an unpriced metered row
    -- to a missing FX rate when the real gap is a missing unit rate.
    CASE
        WHEN MAX(CASE WHEN c.Currency IS NOT NULL THEN 1 ELSE 0 END) = 1
            THEN 'missing FX rate for ' + MAX(c.Currency)
        ELSE 'missing unit rate in rates.json'
    END AS LikelyCause
FROM panel.vw_ConsumptionEur c
WHERE c.AmountSource = 'unpriced'
GROUP BY c.SurfaceName, c.Unit, CASE WHEN c.Currency IS NULL THEN 0 ELSE 1 END;
GO
