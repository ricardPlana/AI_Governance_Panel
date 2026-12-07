-- §5.0 Summary — the landing page, the attention queue, agent lifecycle and data freshness.
--
-- These measures compose views that already exist instead of re-deriving them. The summary must
-- never disagree with the page a reader drills into, and the surest way is to read from it.

-- ---------------------------------------------------------------------------------------------
-- Headline for the month to date, one row for the tenant.
--
-- Two traps shape it:
--   * The comparison with last month uses only surfaces that had spend last month. A surface
--     collected for the first time this month has no prior figure, and counting it would turn
--     "we started measuring" into "spend jumped".
--   * The budget is the sum of budgets for surfaces that have data. Adding the budget of a
--     surface nobody measures would show headroom that does not exist — good news by omission.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_HeadlineMtd AS
WITH b AS (
    SELECT
        DAY(SYSUTCDATETIME()) AS ElapsedDays,
        DAY(EOMONTH(SYSUTCDATETIME())) AS DaysInMonth
),
spend AS (
    SELECT
        SUM(MtdEur) AS MtdEur,
        SUM(CASE WHEN PrevMtdEur > 0 THEN MtdEur END)     AS ComparableMtdEur,
        SUM(CASE WHEN PrevMtdEur > 0 THEN PrevMtdEur END) AS ComparablePrevMtdEur
    FROM panel.vw_Kpi_TotalCostMtd
),
forecast AS (
    SELECT SUM(ForecastEur) AS ForecastEur FROM panel.vw_Kpi_MonthEndForecast
),
budget AS (
    SELECT
        SUM(CASE WHEN HasData = 1 THEN BudgetEur END) AS MeasuredBudgetEur,
        SUM(HasData) AS MeasuredSurfaces,
        COUNT(*)     AS BudgetedSurfaces
    FROM panel.vw_Kpi_BudgetStatus
),
seats AS (
    -- Seats are licence instances, so summing them across surfaces is sound. People are not:
    -- see vw_Kpi_CostPerActiveUser for why that measure stays per surface.
    SELECT SUM(SeatedPrincipals) AS Seats, SUM(ActivePrincipals) AS ActiveSeats
    FROM panel.vw_Kpi_ActiveRatio28d
)
SELECT
    CAST(s.MtdEur AS decimal(18, 2))               AS MtdEur,
    CAST(s.ComparablePrevMtdEur AS decimal(18, 2)) AS PrevMtdEur,
    CAST((s.ComparableMtdEur - s.ComparablePrevMtdEur) * 100.0
         / NULLIF(s.ComparablePrevMtdEur, 0) AS decimal(9, 2)) AS MtdDeltaPct,
    CAST(f.ForecastEur AS decimal(18, 2))          AS ForecastEur,
    CAST(bu.MeasuredBudgetEur AS decimal(18, 2))   AS BudgetEur,
    CAST(s.MtdEur * 100.0 / NULLIF(bu.MeasuredBudgetEur, 0) AS decimal(9, 2)) AS MtdPctOfBudget,
    CAST(f.ForecastEur * 100.0 / NULLIF(bu.MeasuredBudgetEur, 0) AS decimal(9, 2))
                                                   AS ForecastPctOfBudget,
    bu.MeasuredSurfaces,
    bu.BudgetedSurfaces,
    se.Seats,
    se.ActiveSeats,
    CAST(se.ActiveSeats * 100.0 / NULLIF(se.Seats, 0) AS decimal(9, 2)) AS ActiveSeatPct,
    b.ElapsedDays,
    b.DaysInMonth
FROM b
CROSS JOIN spend s
CROSS JOIN forecast f
CROSS JOIN budget bu
CROSS JOIN seats se;
GO

-- ---------------------------------------------------------------------------------------------
-- Cumulative spend through the month, against last month and the budget.
--
-- One row per day of the current month. `ActualCumEur` stops at today; `ForecastCumEur` starts
-- there, as the same linear projection vw_Kpi_MonthEndForecast uses, so the two meet on the chart
-- and the final point equals the forecast tile. Last month is aligned by day of month; a shorter
-- month simply carries its total forward.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_SpendBurnup AS
WITH b AS (
    SELECT
        CAST(SYSUTCDATETIME() AS date) AS Today,
        DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS MonthStart,
        DATEADD(month, -1, DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1))
            AS PrevStart
),
days AS (
    SELECT d.[Date], DAY(d.[Date]) AS DayOfMonth
    FROM panel.DimDate d
    CROSS JOIN b
    WHERE d.[Date] >= b.MonthStart AND d.[Date] <= EOMONTH(b.Today)
),
cur AS (
    SELECT DAY(c.[Date]) AS DayOfMonth, SUM(c.AmountEur) AS Eur
    FROM panel.vw_CostAll c
    CROSS JOIN b
    WHERE c.[Date] >= b.MonthStart AND c.[Date] <= b.Today
    GROUP BY DAY(c.[Date])
),
prev AS (
    SELECT DAY(c.[Date]) AS DayOfMonth, SUM(c.AmountEur) AS Eur
    FROM panel.vw_CostAll c
    CROSS JOIN b
    WHERE c.[Date] >= b.PrevStart AND c.[Date] < b.MonthStart
    GROUP BY DAY(c.[Date])
),
mtd AS (
    SELECT SUM(Eur) AS MtdEur FROM cur
),
budget AS (
    SELECT SUM(CASE WHEN HasData = 1 THEN BudgetEur END) AS BudgetEur
    FROM panel.vw_Kpi_BudgetStatus
)
SELECT
    d.[Date],
    d.DayOfMonth,
    CASE WHEN d.[Date] <= b.Today THEN CAST(
        SUM(COALESCE(c.Eur, 0)) OVER (ORDER BY d.DayOfMonth ROWS UNBOUNDED PRECEDING)
        AS decimal(18, 2)) END AS ActualCumEur,
    CASE WHEN d.[Date] >= b.Today THEN CAST(
        m.MtdEur / DAY(b.Today) * d.DayOfMonth AS decimal(18, 2)) END AS ForecastCumEur,
    CAST(SUM(COALESCE(p.Eur, 0)) OVER (ORDER BY d.DayOfMonth ROWS UNBOUNDED PRECEDING)
         AS decimal(18, 2)) AS PrevMonthCumEur,
    CAST(bu.BudgetEur AS decimal(18, 2)) AS BudgetEur
FROM days d
CROSS JOIN b
CROSS JOIN mtd m
CROSS JOIN budget bu
LEFT JOIN cur c ON c.DayOfMonth = d.DayOfMonth
LEFT JOIN prev p ON p.DayOfMonth = d.DayOfMonth;
GO

-- ---------------------------------------------------------------------------------------------
-- Total spend per month, for the trend line behind the headline.
--
-- `SurfacesWithCost` is there so a step up when a new surface started being collected can be
-- told apart from a real increase.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_SpendMonthly AS
SELECT
    DATEFROMPARTS(YEAR([Date]), MONTH([Date]), 1) AS [Month],
    CAST(SUM(AmountEur) AS decimal(18, 2))       AS CostEur,
    COUNT(DISTINCT SurfaceName)                  AS SurfacesWithCost,
    CASE WHEN YEAR([Date]) = YEAR(SYSUTCDATETIME()) AND MONTH([Date]) = MONTH(SYSUTCDATETIME())
         THEN 1 ELSE 0 END                       AS IsPartial
FROM panel.vw_CostAll
WHERE [Date] >= DATEADD(month, -11, DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1))
GROUP BY
    DATEFROMPARTS(YEAR([Date]), MONTH([Date]), 1),
    CASE WHEN YEAR([Date]) = YEAR(SYSUTCDATETIME()) AND MONTH([Date]) = MONTH(SYSUTCDATETIME())
         THEN 1 ELSE 0 END;
GO

-- ---------------------------------------------------------------------------------------------
-- Cost per active user, per surface, for the last 28 days and the 28 before.
--
-- Deliberately **not** blended across surfaces. Where the tenant conceals user details, a person's
-- GitHub login and their M365 identity cannot be linked, so a tenant-wide "people" count would
-- count them twice — and a smaller cost per person is exactly the wrong number that reads as good
-- news. Copilot Studio has no per-user activity, so its row is null rather than a guess.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CostPerActiveUser AS
WITH b AS (
    SELECT CAST(SYSUTCDATETIME() AS date) AS Today
),
cost AS (
    SELECT
        c.SurfaceName,
        SUM(CASE WHEN c.[Date] > DATEADD(day, -28, b.Today) THEN c.AmountEur END) AS Cost28dEur,
        SUM(CASE WHEN c.[Date] <= DATEADD(day, -28, b.Today) THEN c.AmountEur END) AS PrevCost28dEur
    FROM panel.vw_CostAll c
    CROSS JOIN b
    WHERE c.[Date] > DATEADD(day, -56, b.Today) AND c.[Date] <= b.Today
    GROUP BY c.SurfaceName
),
active AS (
    SELECT
        a.SurfaceKey,
        COUNT(DISTINCT CASE WHEN d.[Date] > DATEADD(day, -28, b.Today) THEN a.PrincipalKey END)
            AS Active28d,
        COUNT(DISTINCT CASE WHEN d.[Date] <= DATEADD(day, -28, b.Today) THEN a.PrincipalKey END)
            AS PrevActive28d
    FROM panel.FactAdoption a
    JOIN panel.DimDate d ON d.DateKey = a.DateKey
    CROSS JOIN b
    WHERE a.Grain = 'principal' AND a.ActiveFlag = 1
      AND d.[Date] > DATEADD(day, -56, b.Today) AND d.[Date] <= b.Today
    GROUP BY a.SurfaceKey
)
SELECT
    s.SurfaceName,
    CAST(c.Cost28dEur AS decimal(18, 2)) AS Cost28dEur,
    a.Active28d                          AS ActiveUsers28d,
    CAST(c.Cost28dEur / NULLIF(a.Active28d, 0) AS decimal(18, 2)) AS CostPerActiveUserEur,
    CAST(c.PrevCost28dEur / NULLIF(a.PrevActive28d, 0) AS decimal(18, 2))
                                         AS PrevCostPerActiveUserEur,
    CAST(((c.Cost28dEur / NULLIF(a.Active28d, 0))
          - (c.PrevCost28dEur / NULLIF(a.PrevActive28d, 0))) * 100.0
         / NULLIF(c.PrevCost28dEur / NULLIF(a.PrevActive28d, 0), 0) AS decimal(9, 2))
                                         AS DeltaPct
FROM panel.DimSurface s
JOIN cost c ON c.SurfaceName = s.SurfaceName
LEFT JOIN active a ON a.SurfaceKey = s.SurfaceKey;
GO

-- ---------------------------------------------------------------------------------------------
-- Adoption funnel per surface: seated → active in 28 days → habitual.
--
-- Habitual means active in at least three of the last four weeks — Viva's "habitual" idea over
-- the window we hold for every user. GitHub reports per user per day, bucketed here into four
-- seven-day weeks; M365 reports weekly snapshots, as in vw_Kpi_M365HabitCohort. Only seated
-- principals count, so the funnel narrows from one population. Surfaces without per-user
-- activity report null, not zero.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_AdoptionFunnel AS
WITH b AS (
    SELECT CAST(SYSUTCDATETIME() AS date) AS Today
),
latest_license AS (
    SELECT SurfaceKey, MAX(DateKey) AS DateKey FROM panel.FactLicense GROUP BY SurfaceKey
),
seated AS (
    SELECT l.SurfaceKey, l.PrincipalKey
    FROM panel.FactLicense l
    JOIN latest_license ll ON ll.SurfaceKey = l.SurfaceKey AND ll.DateKey = l.DateKey
    WHERE l.Assigned = 1
),
github_weeks AS (
    SELECT a.PrincipalKey, COUNT(DISTINCT DATEDIFF(day, d.[Date], b.Today) / 7) AS WeeksActive
    FROM panel.FactAdoption a
    JOIN panel.DimDate d ON d.DateKey = a.DateKey
    CROSS JOIN b
    WHERE a.SurfaceKey = 1 AND a.Grain = 'principal' AND a.ActiveFlag = 1
      AND d.[Date] > DATEADD(day, -28, b.Today) AND d.[Date] <= b.Today
    GROUP BY a.PrincipalKey
),
m365_recent AS (
    SELECT TOP 4 DateKey
    FROM (SELECT DISTINCT DateKey FROM panel.FactAdoption
          WHERE SurfaceKey = 2 AND Grain = 'principal') x
    ORDER BY DateKey DESC
),
m365_weeks AS (
    SELECT a.PrincipalKey, SUM(CASE WHEN a.ActiveFlag = 1 THEN 1 ELSE 0 END) AS WeeksActive
    FROM panel.FactAdoption a
    JOIN m365_recent r ON r.DateKey = a.DateKey
    WHERE a.SurfaceKey = 2 AND a.Grain = 'principal'
    GROUP BY a.PrincipalKey
),
weeks AS (
    SELECT CAST(1 AS tinyint) AS SurfaceKey, PrincipalKey, WeeksActive FROM github_weeks
    UNION ALL
    SELECT CAST(2 AS tinyint), PrincipalKey, WeeksActive FROM m365_weeks
),
habitual AS (
    SELECT se.SurfaceKey, SUM(CASE WHEN w.WeeksActive >= 3 THEN 1 ELSE 0 END) AS Habitual
    FROM seated se
    LEFT JOIN weeks w ON w.SurfaceKey = se.SurfaceKey AND w.PrincipalKey = se.PrincipalKey
    GROUP BY se.SurfaceKey
)
SELECT
    s.SurfaceName,
    r.SeatedPrincipals AS Seated,
    r.ActivePrincipals AS Active28d,
    CASE WHEN s.SurfaceKey IN (1, 2) THEN COALESCE(h.Habitual, 0) END AS Habitual,
    r.ActivePct,
    CASE WHEN s.SurfaceKey IN (1, 2)
         THEN CAST(COALESCE(h.Habitual, 0) * 100.0 / NULLIF(r.SeatedPrincipals, 0) AS decimal(9, 2))
    END AS HabitualPct
FROM panel.DimSurface s
JOIN panel.vw_Kpi_ActiveRatio28d r ON r.SurfaceName = s.SurfaceName
LEFT JOIN habitual h ON h.SurfaceKey = s.SurfaceKey
WHERE r.SeatedPrincipals > 0;
GO

-- ---------------------------------------------------------------------------------------------
-- Lifecycle stage of every agent built in the tenant (Microsoft-installed ones excluded).
--
--   active   sessions in the last 30 days
--   zombie   credits but no sessions — the same rule as vw_Kpi_ZombieAgents
--   idle     neither credits nor sessions
--   unknown  the agent's environment could not be read, so "no sessions" proves nothing
--
-- Draft and disabled stages need `publishedon` and `statecode`, which the inventory does not
-- store yet. Leaving them out is better than inferring them.
--
-- `HasOwner` is null when the agent has no governance snapshot: an owner nobody recorded is
-- unknown, not absent. Names an owner, so this measure is personal.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_AgentLifecycle AS
WITH usage AS (
    SELECT
        c.AgentKey,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.Quantity ELSE 0 END)  AS Credits,
        SUM(CASE WHEN c.Unit = 'session' THEN c.Quantity ELSE 0 END)         AS Sessions,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.AmountEur ELSE 0 END) AS CreditCostEur
    FROM panel.vw_ConsumptionEur c
    WHERE c.SurfaceKey = 3
      AND c.AgentKey IS NOT NULL
      AND c.[Date] >= DATEADD(day, -30, CAST(SYSUTCDATETIME() AS date))
    GROUP BY c.AgentKey
),
latest_gov AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactGovernance
),
-- Conversations from the Purview audit log (vw_StudioAuditActivity). They count whether or not
-- the collector can read the agent's Dataverse, which is what turns most "unknown" agents into
-- known ones.
audit AS (
    SELECT s.AgentKey, SUM(s.Interactions) AS Interactions
    FROM panel.vw_StudioAuditActivity s
    WHERE s.AgentKey IS NOT NULL
      AND s.[Date] >= DATEADD(day, -30, CAST(SYSUTCDATETIME() AS date))
    GROUP BY s.AgentKey
),
agents AS (
    SELECT
        g.AgentKey, g.AgentId, g.Name, g.Owner,
        COALESCE(env.DisplayName, g.Environment) AS Environment,
        env.EnvironmentType,
        env.AccessStatus
    FROM panel.DimAgent g
    -- Agents known only from the PPAC export carry a display name and no id, as in
    -- vw_Kpi_StudioEnvironments. TOP 1 keeps a duplicated display name from duplicating the agent.
    OUTER APPLY (
        SELECT TOP 1 e.DisplayName, e.EnvironmentType, e.AccessStatus
        FROM panel.DimEnvironment e
        WHERE e.EnvironmentId = g.EnvironmentId
           OR (g.EnvironmentId IS NULL AND e.DisplayName = g.Environment)
        ORDER BY CASE WHEN e.EnvironmentId = g.EnvironmentId THEN 0 ELSE 1 END
    ) env
    WHERE g.SurfaceKey = 3 AND COALESCE(g.IsManaged, 0) = 0
),
staged AS (
    SELECT
        a.*,
        u.Credits, u.Sessions, u.CreditCostEur,
        au.Interactions AS AuditInteractions,
        CASE WHEN f.AgentKey IS NULL THEN NULL ELSE f.OwnerPresent END AS HasOwner,
        CASE
            -- Evidence of use beats the absence of evidence: a conversation in the audit log makes
            -- the agent active even where Dataverse cannot be read.
            WHEN COALESCE(u.Sessions, 0) > 0 OR COALESCE(au.Interactions, 0) > 0 THEN 'active'
            WHEN COALESCE(a.AccessStatus, '') <> 'readable' THEN 'unknown'
            WHEN COALESCE(u.Credits, 0) > 0 THEN 'zombie'
            ELSE 'idle'
        END AS Stage
    FROM agents a
    LEFT JOIN usage u ON u.AgentKey = a.AgentKey
    LEFT JOIN audit au ON au.AgentKey = a.AgentKey
    LEFT JOIN latest_gov lg ON 1 = 1
    LEFT JOIN panel.FactGovernance f ON f.AgentKey = a.AgentKey AND f.DateKey = lg.DateKey
)
SELECT
    AgentId,
    Name AS AgentName,
    Environment,
    EnvironmentType,
    AccessStatus AS EnvironmentAccess,
    Owner,
    CAST(HasOwner AS bit) AS HasOwner,
    Stage,
    CAST(COALESCE(Credits, 0) AS decimal(18, 0)) AS Credits30d,
    CASE WHEN COALESCE(AccessStatus, '') = 'readable'
         THEN CAST(COALESCE(Sessions, 0) AS decimal(18, 0)) END AS Sessions30d,
    CAST(COALESCE(AuditInteractions, 0) AS int) AS AuditInteractions30d,
    CAST(COALESCE(CreditCostEur, 0) AS decimal(18, 2)) AS CreditCostEur30d,
    -- Risk first: a zombie spends for nobody; an unowned agent people use has nobody to fix it.
    CASE
        WHEN Stage = 'zombie' THEN 1
        WHEN Stage = 'active' AND HasOwner = 0 THEN 2
        WHEN HasOwner = 0 THEN 3
        WHEN Stage = 'active' THEN 4
        WHEN Stage = 'idle' THEN 5
        ELSE 6
    END AS RiskRank
FROM staged;
GO

-- ---------------------------------------------------------------------------------------------
-- Governance index — one row: how much of the agent estate is owned, used and visible.
--
-- Shares of owned and active agents are taken over agents whose state is known. Dividing by all
-- agents would count every agent in an unreadable environment as unowned and unused, which says
-- more about the collector's access than about the estate.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GovernanceIndex AS
WITH lc AS (
    SELECT
        COUNT(*) AS CustomAgents,
        SUM(CASE WHEN Stage = 'active'  THEN 1 ELSE 0 END) AS ActiveAgents,
        SUM(CASE WHEN Stage = 'idle'    THEN 1 ELSE 0 END) AS IdleAgents,
        SUM(CASE WHEN Stage = 'zombie'  THEN 1 ELSE 0 END) AS ZombieAgents,
        SUM(CASE WHEN Stage = 'unknown' THEN 1 ELSE 0 END) AS UnknownAgents,
        SUM(CASE WHEN HasOwner = 1 THEN 1 ELSE 0 END)      AS OwnedAgents,
        SUM(CASE WHEN HasOwner IS NOT NULL THEN 1 ELSE 0 END) AS AgentsWithKnownOwner
    FROM panel.vw_Kpi_AgentLifecycle
),
env AS (
    SELECT
        SUM(CASE WHEN AccessStatus <> 'no_dataverse' THEN 1 ELSE 0 END)          AS Environments,
        SUM(CASE WHEN AccessStatus = 'readable' THEN 1 ELSE 0 END)               AS ReadableEnvironments,
        SUM(CASE WHEN AccessStatus IN ('forbidden', 'failed') THEN 1 ELSE 0 END) AS UnreadableEnvironments
    FROM panel.DimEnvironment
),
managed AS (
    SELECT COUNT(*) AS MicrosoftAgents
    FROM panel.DimAgent
    WHERE SurfaceKey = 3 AND IsManaged = 1
)
SELECT
    lc.CustomAgents,
    lc.ActiveAgents,
    lc.IdleAgents,
    lc.ZombieAgents,
    lc.UnknownAgents,
    lc.OwnedAgents,
    CAST(lc.OwnedAgents * 100.0 / NULLIF(lc.AgentsWithKnownOwner, 0) AS decimal(9, 2)) AS OwnedPct,
    CAST(lc.ActiveAgents * 100.0 / NULLIF(lc.CustomAgents - lc.UnknownAgents, 0) AS decimal(9, 2))
        AS ActivePct,
    COALESCE(env.Environments, 0)           AS Environments,
    COALESCE(env.ReadableEnvironments, 0)   AS ReadableEnvironments,
    COALESCE(env.UnreadableEnvironments, 0) AS UnreadableEnvironments,
    CAST(env.ReadableEnvironments * 100.0 / NULLIF(env.Environments, 0) AS decimal(9, 2))
        AS ReadablePct,
    m.MicrosoftAgents
FROM lc
CROSS JOIN env
CROSS JOIN managed m;
GO

-- ---------------------------------------------------------------------------------------------
-- The attention queue: what needs doing, counted, with its cost where it has one.
--
-- Every item returns a row even at zero, because "checked, nothing found" and "not checked" must
-- read differently. Where a check cannot run, the count is NULL and the severity `unknown`:
--   * anomalies are detected for Azure AI Foundry only, so with no Foundry data there is no check;
--   * unreadable environments are unknowns by definition, counted as such.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_AttentionQueue AS
WITH items AS (
    SELECT 'idle_seats' AS Item, 1 AS SortOrder, 'warning' AS Severity,
           CAST(COALESCE(SUM(IdleSeats), 0) AS int) AS ItemCount,
           CAST(SUM(ReclaimableEurPerYear) AS decimal(18, 2)) AS ImpactEur,
           'per_year' AS ImpactBasis
    FROM panel.vw_Kpi_IdleSeatCost
    UNION ALL
    SELECT 'zombie_agents', 2, 'critical', COUNT(*),
           CAST(SUM(WastedEur30d) AS decimal(18, 2)), 'last_30_days'
    FROM panel.vw_Kpi_ZombieAgents
    UNION ALL
    SELECT 'unowned_agents', 3, 'warning', COUNT(*), NULL, NULL
    FROM panel.vw_Kpi_AgentsWithoutOwner
    UNION ALL
    SELECT 'cost_anomalies', 4, 'critical',
           CASE WHEN COUNT(*) > 0
                THEN SUM(CASE WHEN IsAnomaly = 1
                               AND [Date] >= DATEADD(day, -7, CAST(SYSUTCDATETIME() AS date))
                              THEN 1 ELSE 0 END) END,
           NULL, NULL
    FROM panel.vw_Kpi_FoundryAnomaly
    UNION ALL
    SELECT 'unreadable_environments', 5, 'unknown', COUNT(*), NULL, NULL
    FROM panel.DimEnvironment
    WHERE AccessStatus IN ('forbidden', 'failed')
    UNION ALL
    SELECT 'unhealthy_collectors', 6, 'warning', COUNT(*), NULL, NULL
    FROM panel.vw_Kpi_CollectorHealth
    WHERE Status <> 'ok'
    UNION ALL
    SELECT 'unpriced_consumption', 7, 'warning', COUNT(*), NULL, NULL
    FROM panel.vw_Kpi_UnpricedConsumption
)
SELECT
    Item,
    SortOrder,
    CASE
        WHEN ItemCount IS NULL THEN 'unknown'
        WHEN ItemCount = 0 THEN 'clear'
        ELSE Severity
    END AS Severity,
    ItemCount,
    ImpactEur,
    ImpactBasis
FROM items;
GO

-- ---------------------------------------------------------------------------------------------
-- Data freshness per surface: how recent the newest fact is, and whether its collectors are well.
--
-- `DataThrough` is the newest day with facts, which is what a reader needs next to a chart —
-- GitHub's sits two or three days back by design. `ManualImportUtc` dates the last manual file
-- (the PPAC credits export, the Cowork export), because a manual source goes stale silently.
-- Coverage is filled for Copilot Studio only: readable environments out of all with Dataverse.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_DataFreshness AS
WITH collectors AS (
    SELECT
        CASE
            WHEN Collector LIKE 'github-%'  THEN 'GitHubCopilot'
            WHEN Collector LIKE 'm365-%'    THEN 'M365Copilot'
            WHEN Collector LIKE 'studio-%'  THEN 'CopilotStudio'
            WHEN Collector LIKE 'foundry-%' THEN 'Foundry'
        END AS SurfaceName,
        Status,
        LastSuccessUtc,
        WatermarkKind
    FROM panel.vw_Kpi_CollectorHealth
),
per_surface AS (
    SELECT
        SurfaceName,
        COUNT(*) AS Collectors,
        SUM(CASE WHEN Status = 'ok' THEN 1 ELSE 0 END) AS HealthyCollectors,
        MAX(CASE WHEN Status = 'failing' THEN 1 ELSE 0 END) AS AnyFailing,
        MAX(CASE WHEN Status IN ('stale', 'never-run') THEN 1 ELSE 0 END) AS AnyStale,
        MAX(LastSuccessUtc) AS LastSuccessUtc,
        MAX(CASE WHEN WatermarkKind = 'fileHash' THEN LastSuccessUtc END) AS ManualImportUtc
    FROM collectors
    WHERE SurfaceName IS NOT NULL
    GROUP BY SurfaceName
),
newest AS (
    SELECT SurfaceKey, MAX(DateKey) AS DateKey
    FROM (
        SELECT SurfaceKey, MAX(DateKey) AS DateKey FROM panel.FactConsumption GROUP BY SurfaceKey
        UNION ALL
        SELECT SurfaceKey, MAX(DateKey) FROM panel.FactAdoption GROUP BY SurfaceKey
    ) x
    GROUP BY SurfaceKey
),
coverage AS (
    SELECT
        SUM(CASE WHEN AccessStatus = 'readable' THEN 1 ELSE 0 END) AS Covered,
        SUM(CASE WHEN AccessStatus <> 'no_dataverse' THEN 1 ELSE 0 END) AS Total
    FROM panel.DimEnvironment
)
SELECT
    s.SurfaceName,
    d.[Date] AS DataThrough,
    DATEDIFF(day, d.[Date], CAST(SYSUTCDATETIME() AS date)) AS DaysBehind,
    p.LastSuccessUtc,
    p.ManualImportUtc,
    DATEDIFF(day, p.ManualImportUtc, SYSUTCDATETIME()) AS DaysSinceManualImport,
    COALESCE(p.Collectors, 0)        AS Collectors,
    COALESCE(p.HealthyCollectors, 0) AS HealthyCollectors,
    CASE WHEN s.SurfaceName = 'CopilotStudio' THEN cv.Covered END AS CoveredUnits,
    CASE WHEN s.SurfaceName = 'CopilotStudio' THEN cv.Total END   AS TotalUnits,
    CASE
        WHEN p.Collectors IS NULL AND d.[Date] IS NULL THEN 'not-collected'
        WHEN p.AnyFailing = 1 THEN 'failing'
        WHEN p.AnyStale = 1 THEN 'stale'
        ELSE 'ok'
    END AS Status
FROM panel.DimSurface s
LEFT JOIN per_surface p ON p.SurfaceName = s.SurfaceName
LEFT JOIN newest n ON n.SurfaceKey = s.SurfaceKey
LEFT JOIN panel.DimDate d ON d.DateKey = n.DateKey
CROSS JOIN coverage cv;
GO

-- ---------------------------------------------------------------------------------------------
-- One row per product: what it cost this month, how much of its own unit it consumed, and how
-- many people use it. The landing table, and the way into each product's page.
--
-- Composed from the views each product page reads, so the summary cannot disagree with the page
-- a reader drills into.
--
-- Each product keeps its own unit, because the units do not convert into one another:
--   GitHub Copilot  AI credits billed to the organization this month (tenant grain only; the
--                   per-person credits are modelled and would double-count)
--   M365 Copilot    licences — the product has no metered unit
--   Copilot Studio  Copilot Credits month to date, from the licensing API. That total arrives
--                   without a daily breakdown, so it has no euro figure yet: `MtdEur` stays null
--                   rather than 0 — "not priced" must not read as "free".
--   AI Foundry      tokens in and out this month
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_ProductSummary AS
WITH b AS (
    SELECT DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS MonthStart
),
metered AS (
    SELECT
        c.SurfaceName,
        SUM(CASE WHEN c.SurfaceKey = 1 AND c.Unit = 'copilot_credit' AND c.Grain = 'tenant'
                 THEN c.Quantity END) AS GitHubCredits,
        SUM(CASE WHEN c.SurfaceKey = 4 AND c.Unit IN ('token_in', 'token_out')
                 THEN c.Quantity END) AS FoundryTokens
    FROM panel.vw_ConsumptionEur c
    CROSS JOIN b
    WHERE c.[Date] >= b.MonthStart
    GROUP BY c.SurfaceName
),
studio AS (
    SELECT TOP 1 ConsumedMtd, Entitled FROM panel.vw_Kpi_StudioCreditCapacity
)
SELECT
    s.SurfaceName,
    CAST(m.MtdEur AS decimal(18, 2))     AS MtdEur,
    CAST(m.PrevMtdEur AS decimal(18, 2)) AS PrevMtdEur,
    m.DeltaPct,
    bs.BudgetEur,
    bs.PctOfBudget,
    bs.Rag,
    CASE s.SurfaceKey
        WHEN 1 THEN 'copilot_credit'
        WHEN 2 THEN 'license'
        WHEN 3 THEN 'copilot_credit'
        WHEN 4 THEN 'token'
    END AS UsageUnit,
    CAST(CASE s.SurfaceKey
        WHEN 1 THEN mt.GitHubCredits
        WHEN 2 THEN f.Seated
        WHEN 3 THEN st.ConsumedMtd
        WHEN 4 THEN mt.FoundryTokens
    END AS decimal(18, 0)) AS UsageMtd,
    CASE WHEN s.SurfaceKey = 3 THEN st.Entitled END AS UsageEntitled,
    f.Seated,
    f.Active28d,
    f.ActivePct,
    fr.DataThrough,
    fr.Status AS DataStatus
FROM panel.DimSurface s
LEFT JOIN panel.vw_Kpi_TotalCostMtd m ON m.SurfaceName = s.SurfaceName
LEFT JOIN panel.vw_Kpi_BudgetStatus bs ON bs.SurfaceName = s.SurfaceName
LEFT JOIN panel.vw_Kpi_AdoptionFunnel f ON f.SurfaceName = s.SurfaceName
LEFT JOIN panel.vw_Kpi_DataFreshness fr ON fr.SurfaceName = s.SurfaceName
LEFT JOIN metered mt ON mt.SurfaceName = s.SurfaceName
LEFT JOIN studio st ON 1 = 1;
GO
