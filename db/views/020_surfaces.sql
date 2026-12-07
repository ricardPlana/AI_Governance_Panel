-- §5.3 GitHub Copilot, §5.4 M365 Copilot, §5.5 Copilot Studio, §5.6 Azure AI Foundry.

-- ---------------------------------------------------------------------------------------------
-- §5.3 GitHub
-- ---------------------------------------------------------------------------------------------

-- Daily engagement, read from the tenant-grain rows only.
--
-- FactAdoption holds both tenant and principal grain for the same days — `organization-1-day`
-- reports the org, `users-1-day` reports individuals. Counting both would roughly double every
-- engagement figure, which is what the Grain column exists to prevent.
--
-- The column names follow the API rather than the old one. GitHub retired the active/engaged
-- distinction in favour of daily/weekly/monthly active users; keeping a column called
-- `EngagedUsers` fed by a different measure would have been a quiet mislabel of exactly the kind
-- this panel exists to avoid.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubEngagementDaily AS
SELECT
    d.[Date],
    a.DateKey,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.dailyActiveUsers') AS int)   AS ActiveUsersDaily,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.weeklyActiveUsers') AS int)  AS ActiveUsersWeekly,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.monthlyActiveUsers') AS int) AS ActiveUsersMonthly,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.interactions') AS int)       AS Interactions,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.generations') AS int)        AS Generations,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.acceptances') AS int)        AS Acceptances,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.locSuggested') AS int)       AS LocSuggested,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.locAccepted') AS int)        AS LocAccepted,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.pullRequests') AS int)       AS PullRequests,
    CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.acceptanceRate') AS decimal(9, 4)) AS AcceptanceRate
FROM panel.FactAdoption a
JOIN panel.DimDate d ON d.DateKey = a.DateKey
WHERE a.SurfaceKey = 1 AND a.Grain = 'tenant';
GO

-- 28-day rolling acceptance rate.
--
-- Computed as total acceptances over total generations across the window, not as the mean of the
-- daily rates. Averaging ratios weights a quiet Sunday the same as a busy Tuesday, which
-- systematically distorts the figure.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubAcceptanceRate28d AS
SELECT
    SUM(Generations) AS Generations,
    SUM(Acceptances) AS Acceptances,
    CAST(SUM(Acceptances) * 1.0 / NULLIF(SUM(Generations), 0) AS decimal(9, 4)) AS AcceptanceRate,
    CAST(SUM(Interactions) * 1.0 / NULLIF(SUM(ActiveUsersDaily), 0) AS decimal(9, 2))
        AS InteractionsPerActiveUser
FROM panel.vw_Kpi_GitHubEngagementDaily
WHERE [Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date));
GO

-- Activity by language, IDE and model over 28 days.
--
-- Reads `FactUsageDetail`, where each row already knows which breakdown produced it. The filter on
-- `Dimensions` is not optional: the arrays are five views of the same interactions, so a query
-- spanning two of them counts the same acceptance twice. One dimension per SELECT, unioned.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubBreakdown28d AS
WITH windowed AS (
    SELECT u.*
    FROM panel.FactUsageDetail u
    JOIN panel.DimDate d ON d.DateKey = u.DateKey
    WHERE u.SurfaceKey = 1
      AND d.[Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
)
SELECT 'language' AS Dimension, Language AS Name,
       COUNT(DISTINCT PrincipalKey) AS Users,
       SUM(Generations) AS Generations, SUM(Acceptances) AS Acceptances
FROM windowed WHERE Dimensions = 'language_model' AND Language IS NOT NULL GROUP BY Language
UNION ALL
SELECT 'model', Model, COUNT(DISTINCT PrincipalKey), SUM(Generations), SUM(Acceptances)
FROM windowed WHERE Dimensions = 'model_feature' AND Model IS NOT NULL GROUP BY Model
UNION ALL
SELECT 'ide', Ide, COUNT(DISTINCT PrincipalKey), SUM(Generations), SUM(Acceptances)
FROM windowed WHERE Dimensions = 'ide' AND Ide IS NOT NULL GROUP BY Ide
UNION ALL
SELECT 'feature', Feature, COUNT(DISTINCT PrincipalKey), SUM(Interactions), SUM(Acceptances)
FROM windowed WHERE Dimensions = 'feature' AND Feature IS NOT NULL GROUP BY Feature;
GO

-- Model mix with an acceptance rate per model — which models earn their keep.
--
-- `model_feature` rather than `language_model`: both carry the same totals, but only the former
-- covers activity with no language attached, such as chat.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubModelMix28d AS
SELECT
    u.Model,
    COUNT(DISTINCT u.PrincipalKey) AS Users,
    SUM(u.Interactions)            AS Interactions,
    SUM(u.Generations)             AS Generations,
    SUM(u.Acceptances)             AS Acceptances,
    CAST(SUM(u.Acceptances) * 1.0 / NULLIF(SUM(u.Generations), 0) AS decimal(9, 4))
        AS AcceptanceRate,
    SUM(u.LocAccepted)             AS LocAccepted
FROM panel.FactUsageDetail u
JOIN panel.DimDate d ON d.DateKey = u.DateKey
WHERE u.SurfaceKey = 1
  AND u.Dimensions = 'model_feature'
  AND u.Model IS NOT NULL
  AND d.[Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
GROUP BY u.Model;
GO

-- Copilot plugin versions in use, per person.
--
-- A governance measure rather than a usage one: an outdated plugin is an unpatched client. The
-- latest version observed anywhere in the estate is the comparison point, because GitHub does not
-- publish a "current" version through the API.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubIdeCompliance AS
WITH latest AS (
    SELECT
        u.PrincipalKey,
        u.Ide,
        u.PluginVersion,
        u.IdeVersion,
        ROW_NUMBER() OVER (PARTITION BY u.PrincipalKey, u.Ide ORDER BY u.DateKey DESC) AS rn
    FROM panel.FactUsageDetail u
    WHERE u.SurfaceKey = 1 AND u.Dimensions = 'ide' AND u.PluginVersion IS NOT NULL
),
newest AS (SELECT MAX(PluginVersion) AS NewestSeen FROM latest WHERE rn = 1)
SELECT
    p.PrincipalId,
    p.Upn,
    p.ClaimedEmail,
    p.DisplayName,
    l.Ide,
    l.PluginVersion,
    l.IdeVersion,
    n.NewestSeen,
    CASE WHEN l.PluginVersion = n.NewestSeen THEN 0 ELSE 1 END AS IsOutdated
FROM latest l
CROSS JOIN newest n
JOIN panel.DimPrincipal p ON p.PrincipalKey = l.PrincipalKey
WHERE l.rn = 1;
GO

-- GitHub's own adoption cohort, per person, most recent classification.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubAdoptionPhase AS
WITH latest AS (
    SELECT
        a.PrincipalKey,
        a.AdoptionPhase,
        a.AdoptionPhaseNumber,
        ROW_NUMBER() OVER (PARTITION BY a.PrincipalKey ORDER BY a.DateKey DESC) AS rn
    FROM panel.FactAdoption a
    WHERE a.SurfaceKey = 1 AND a.Grain = 'principal' AND a.AdoptionPhase IS NOT NULL
)
SELECT
    l.AdoptionPhase,
    l.AdoptionPhaseNumber,
    COUNT(*) AS Principals
FROM latest l
WHERE l.rn = 1
GROUP BY l.AdoptionPhase, l.AdoptionPhaseNumber;
GO

-- Credit burn per person over 28 days, and what it would cost at the rate card.
--
-- Credits currently bill at zero while consumption sits inside the included allowance, so the
-- quantity is the only early signal. A panel watching euros alone would show nothing until the
-- month it suddenly showed a lot.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubCreditBurn AS
SELECT
    p.PrincipalId,
    p.Upn,
    p.ClaimedEmail,
    p.DisplayName,
    CAST(SUM(c.Quantity) AS decimal(18, 2)) AS Credits28d,
    CAST(SUM(c.AmountEur) AS decimal(18, 2)) AS CostEur28d
FROM panel.vw_ConsumptionEur c
JOIN panel.DimPrincipal p ON p.PrincipalKey = c.PrincipalKey
WHERE c.SurfaceKey = 1
  AND c.Unit = 'copilot_credit'
  AND c.Grain = 'principal'
  AND c.[Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
GROUP BY p.PrincipalId, p.Upn, p.ClaimedEmail, p.DisplayName;
GO

-- Premium-request consumption per user against the configured monthly allowance.
--
-- Users at or above 80% of allowance are what alert rule 3 (§5.10) fires on.
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubPremiumUsage AS
WITH allowance AS (
    SELECT TOP 1 Quantity
    FROM panel.DimCapacity
    WHERE SurfaceKey = 1 AND CapacityKind = 'premium_request_allowance_per_user'
      AND ValidFrom <= CAST(SYSUTCDATETIME() AS date)
    ORDER BY ValidFrom DESC
),
mtd AS (
    SELECT
        c.PrincipalKey,
        SUM(c.Quantity)  AS Requests,
        SUM(c.AmountEur) AS CostEur
    FROM panel.vw_ConsumptionEur c
    WHERE c.SurfaceKey = 1 AND c.Unit = 'premium_request' AND c.Grain = 'principal'
      AND c.[Date] >= DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1)
    GROUP BY c.PrincipalKey
)
SELECT
    p.PrincipalId,
    p.DisplayName,
    p.IsPseudonymized,
    CAST(mtd.Requests AS decimal(18, 0)) AS RequestsMtd,
    CAST(mtd.CostEur AS decimal(18, 2))  AS CostEurMtd,
    CAST(a.Quantity AS decimal(18, 0))   AS MonthlyAllowance,
    CAST(mtd.Requests * 100.0 / NULLIF(a.Quantity, 0) AS decimal(9, 2)) AS PctOfAllowance,
    CASE WHEN mtd.Requests >= a.Quantity * 0.8 THEN 1 ELSE 0 END AS NearAllowance,
    -- Only requests beyond the allowance are chargeable overage.
    CAST(CASE WHEN mtd.Requests > a.Quantity THEN mtd.Requests - a.Quantity ELSE 0 END
         AS decimal(18, 0)) AS OverageRequests
FROM mtd
JOIN panel.DimPrincipal p ON p.PrincipalKey = mtd.PrincipalKey
CROSS JOIN allowance a;
GO

-- ---------------------------------------------------------------------------------------------
-- §5.4 M365 Copilot
-- ---------------------------------------------------------------------------------------------

-- Active users per app, from the most recent report only.
--
-- The report is a rolling 28-day aggregate republished daily, so every stored snapshot describes
-- an overlapping window. Summing across snapshots would count the same activity many times over.
CREATE OR ALTER VIEW panel.vw_Kpi_M365ActiveByApp AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactAdoption WHERE SurfaceKey = 2
)
SELECT
    apps.[key] AS App,
    COUNT(*)   AS ActiveUsers
FROM panel.FactAdoption a
JOIN latest ON latest.DateKey = a.DateKey
CROSS APPLY OPENJSON(a.FeatureBreakdownJson, '$.apps') apps
WHERE a.SurfaceKey = 2 AND a.Grain = 'principal' AND apps.[value] IS NOT NULL
GROUP BY apps.[key];
GO

-- Prompts per active user, from the most recent report.
CREATE OR ALTER VIEW panel.vw_Kpi_M365PromptVolume AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactAdoption WHERE SurfaceKey = 2
)
SELECT
    d.[Date] AS ReportDate,
    COUNT(*) AS LicensedUsers,
    SUM(CASE WHEN a.ActiveFlag = 1 THEN 1 ELSE 0 END) AS ActiveUsers,
    SUM(CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.totalPrompts') AS int)) AS TotalPrompts,
    CAST(SUM(CAST(JSON_VALUE(a.FeatureBreakdownJson, '$.totalPrompts') AS int)) * 1.0
         / NULLIF(SUM(CASE WHEN a.ActiveFlag = 1 THEN 1 ELSE 0 END), 0) AS decimal(9, 2))
        AS PromptsPerActiveUser,
    -- Pseudonymized rows still count; only the ability to name them is lost.
    SUM(CASE WHEN p.IsPseudonymized = 1 THEN 1 ELSE 0 END) AS PseudonymizedUsers
FROM panel.FactAdoption a
JOIN latest ON latest.DateKey = a.DateKey
JOIN panel.DimDate d ON d.DateKey = a.DateKey
JOIN panel.DimPrincipal p ON p.PrincipalKey = a.PrincipalKey
WHERE a.SurfaceKey = 2 AND a.Grain = 'principal'
GROUP BY d.[Date];
GO

-- Habit cohort: how many of the last four weekly snapshots each user was active in.
CREATE OR ALTER VIEW panel.vw_Kpi_M365HabitCohort AS
WITH recent AS (
    SELECT TOP 4 DateKey
    FROM (SELECT DISTINCT DateKey FROM panel.FactAdoption WHERE SurfaceKey = 2) x
    ORDER BY DateKey DESC
),
per_user AS (
    SELECT a.PrincipalKey, SUM(CASE WHEN a.ActiveFlag = 1 THEN 1 ELSE 0 END) AS WeeksActive
    FROM panel.FactAdoption a
    JOIN recent r ON r.DateKey = a.DateKey
    WHERE a.SurfaceKey = 2 AND a.Grain = 'principal'
    GROUP BY a.PrincipalKey
)
SELECT WeeksActive, COUNT(*) AS Users
FROM per_user
GROUP BY WeeksActive;
GO

-- ---------------------------------------------------------------------------------------------
-- §5.5 Copilot Studio
-- ---------------------------------------------------------------------------------------------

-- Credits and sessions per agent over 30 days, with the credits-per-session ratio.
--
-- `Sessions30d` is null — unknown — unless the agent's environment was readable on the last run.
-- Credits arrive from the PPAC export whether or not the collector can see an environment's
-- Dataverse, so without this an agent in a refused environment would show credits and zero
-- sessions: the exact signature of a zombie, for an agent that may be busy.
CREATE OR ALTER VIEW panel.vw_Kpi_StudioAgentUsage30d AS
WITH usage AS (
    SELECT
        c.AgentKey,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.Quantity ELSE 0 END) AS Credits,
        SUM(CASE WHEN c.Unit = 'session' THEN c.Quantity ELSE 0 END)        AS Sessions,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.AmountEur ELSE 0 END) AS CreditCostEur
    FROM panel.vw_ConsumptionEur c
    WHERE c.SurfaceKey = 3
      AND c.[Date] >= DATEADD(day, -30, CAST(SYSUTCDATETIME() AS date))
    GROUP BY c.AgentKey
)
SELECT
    g.AgentId,
    g.Name AS AgentName,
    g.Environment,
    g.Owner,
    -- Installed by Microsoft (Dynamics 365 and the like) rather than built in the tenant.
    CAST(COALESCE(g.IsManaged, 0) AS bit)  AS IsMicrosoftAgent,
    e.AccessStatus                          AS EnvironmentAccess,
    CAST(u.Credits AS decimal(18, 0))       AS Credits30d,
    CASE WHEN e.AccessStatus = 'readable' OR u.Sessions > 0
         THEN CAST(u.Sessions AS decimal(18, 0)) END AS Sessions30d,
    CAST(u.CreditCostEur AS decimal(18, 2)) AS CreditCostEur30d,
    -- NULL rather than zero when there are no sessions: dividing by nothing is not "zero credits
    -- per session", and a zombie agent is precisely the case where this must not read as healthy.
    CAST(u.Credits / NULLIF(u.Sessions, 0) AS decimal(18, 2)) AS CreditsPerSession
FROM usage u
JOIN panel.DimAgent g ON g.AgentKey = u.AgentKey
LEFT JOIN panel.DimEnvironment e ON e.EnvironmentId = g.EnvironmentId;
GO

-- ---------------------------------------------------------------------------------------------
-- Every Power Platform environment, what the collector could see in it, and what it found.
--
-- The list comes from the Power Platform API, so an environment nobody remembered to configure
-- still appears. Agent and session counts are null — unknown — wherever the collector could not
-- read Dataverse: an environment that refused the identity is not an environment with no agents,
-- and rendering it as zero would be the comfortable wrong number this panel exists to avoid.
--
-- Credits are the exception: they come from the PPAC export, which covers environments the
-- collector cannot read. They attach through the agent's environment id, or — for agents only
-- the export has seen — its environment name.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_StudioEnvironments AS
WITH agents AS (
    SELECT
        e.EnvironmentId,
        g.AgentKey,
        COALESCE(g.IsManaged, 0) AS IsManaged
    FROM panel.DimEnvironment e
    JOIN panel.DimAgent g
      ON g.SurfaceKey = 3
     AND (g.EnvironmentId = e.EnvironmentId
          OR (g.EnvironmentId IS NULL AND g.Environment = e.DisplayName))
),
usage AS (
    SELECT
        a.EnvironmentId,
        -- No ELSE 0: per-environment credits arrive only with a PPAC export, and an environment
        -- with sessions but no export must read as unknown, not as zero credits.
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.Quantity END)  AS Credits,
        SUM(CASE WHEN c.Unit = 'session' AND a.IsManaged = 0 THEN c.Quantity ELSE 0 END)
            AS CustomSessions,
        SUM(CASE WHEN c.Unit = 'copilot_credit' THEN c.AmountEur END) AS CreditCostEur
    FROM agents a
    JOIN panel.vw_ConsumptionEur c ON c.AgentKey = a.AgentKey
    WHERE c.SurfaceKey = 3
      AND c.[Date] >= DATEADD(day, -30, CAST(SYSUTCDATETIME() AS date))
    GROUP BY a.EnvironmentId
),
counts AS (
    SELECT
        EnvironmentId,
        SUM(CASE WHEN IsManaged = 0 THEN 1 ELSE 0 END) AS CustomAgents,
        SUM(CASE WHEN IsManaged = 1 THEN 1 ELSE 0 END) AS MicrosoftAgents
    FROM agents
    GROUP BY EnvironmentId
)
SELECT
    e.EnvironmentId,
    e.DisplayName,
    e.EnvironmentType,
    e.AccessStatus,
    e.AccessCheckedUtc,
    CASE WHEN e.AccessStatus = 'readable' THEN COALESCE(n.CustomAgents, 0) END    AS CustomAgents,
    CASE WHEN e.AccessStatus = 'readable' THEN COALESCE(n.MicrosoftAgents, 0) END AS MicrosoftAgents,
    CASE WHEN e.AccessStatus = 'readable'
         THEN CAST(COALESCE(u.CustomSessions, 0) AS decimal(18, 0)) END           AS CustomSessions30d,
    CAST(u.Credits AS decimal(18, 0))       AS Credits30d,
    CAST(u.CreditCostEur AS decimal(18, 2)) AS CreditCostEur30d,
    -- Sorts the environments worth looking at first: readable ones holding custom agents.
    CASE
        WHEN e.AccessStatus = 'readable' AND COALESCE(n.CustomAgents, 0) > 0 THEN 1
        WHEN e.AccessStatus IN ('forbidden', 'failed') THEN 2
        WHEN e.AccessStatus = 'readable' THEN 3
        ELSE 4
    END AS SortGroup
FROM panel.DimEnvironment e
LEFT JOIN counts n ON n.EnvironmentId = e.EnvironmentId
LEFT JOIN usage u ON u.EnvironmentId = e.EnvironmentId;
GO

-- ---------------------------------------------------------------------------------------------
-- The tenant's Copilot Credit capacity this month, from the Power Platform licensing API.
--
-- Entitlement is a monthly allowance and consumption is month to date, so the question is whether
-- this month's pace fits inside it. The projection extrapolates linearly from the day the source
-- last refreshed — not from today, because the API lags a day or two and dividing a two-day-old
-- total by today's date would understate the pace.
--
-- Nothing here is per agent: the API's per-agent route answers 403 (PLAN.md §2.3).
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_StudioCreditCapacity AS
WITH latest AS (
    SELECT TOP 1 *
    FROM panel.FactCreditCapacity
    ORDER BY DateKey DESC
),
paced AS (
    SELECT
        l.*,
        d.[Date] AS SnapshotDate,
        DAY(l.ConsumedAsOf)                AS DaysElapsed,
        DAY(EOMONTH(l.ConsumedAsOf))       AS DaysInMonth
    FROM latest l
    JOIN panel.DimDate d ON d.DateKey = l.DateKey
)
SELECT
    SnapshotDate,
    ConsumedAsOf,
    CAST(Entitled AS decimal(18, 0))    AS Entitled,
    CAST(ConsumedMtd AS decimal(18, 2)) AS ConsumedMtd,
    CAST(Available AS decimal(18, 2))   AS Available,
    CAST(Allocated AS decimal(18, 2))   AS AllocatedToEnvironments,
    CAST(PayGoConsumedMtd AS decimal(18, 2)) AS PayGoConsumedMtd,
    CapacityStatus,
    CAST(ConsumedMtd * 100.0 / NULLIF(Entitled, 0) AS decimal(9, 2)) AS PctUsed,
    CAST(ConsumedMtd * DaysInMonth / NULLIF(DaysElapsed, 0) AS decimal(18, 0)) AS ProjectedMonthEnd,
    CAST(ConsumedMtd * DaysInMonth / NULLIF(DaysElapsed, 0) * 100.0 / NULLIF(Entitled, 0)
         AS decimal(9, 2)) AS ProjectedPctUsed,
    CASE
        WHEN Entitled IS NULL OR ConsumedMtd IS NULL OR DaysElapsed IS NULL THEN 'unknown'
        WHEN ConsumedMtd * DaysInMonth / NULLIF(DaysElapsed, 0) > Entitled THEN 'red'
        WHEN ConsumedMtd * DaysInMonth / NULLIF(DaysElapsed, 0) > Entitled * 0.8 THEN 'amber'
        ELSE 'green'
    END AS Rag
FROM paced;
GO

-- Prepaid runway: remaining credits divided by the 28-day average daily burn.
CREATE OR ALTER VIEW panel.vw_Kpi_StudioPrepaidRunway AS
WITH prepaid AS (
    SELECT TOP 1 Quantity
    FROM panel.DimCapacity
    WHERE SurfaceKey = 3 AND CapacityKind = 'prepaid_credits'
      AND ValidFrom <= CAST(SYSUTCDATETIME() AS date)
    ORDER BY ValidFrom DESC
),
burn AS (
    SELECT
        SUM(Quantity) AS Credits28d,
        COUNT(DISTINCT DateKey) AS ObservedDays
    FROM panel.vw_ConsumptionEur
    WHERE SurfaceKey = 3 AND Unit = 'copilot_credit'
      AND [Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
)
SELECT
    CAST(p.Quantity AS decimal(18, 0)) AS PrepaidCredits,
    CAST(b.Credits28d / NULLIF(b.ObservedDays, 0) AS decimal(18, 2)) AS AvgDailyBurn,
    CAST(p.Quantity / NULLIF(b.Credits28d / NULLIF(b.ObservedDays, 0), 0) AS decimal(9, 1)) AS RunwayDays,
    DATEADD(
        day,
        CAST(p.Quantity / NULLIF(b.Credits28d / NULLIF(b.ObservedDays, 0), 0) AS int),
        CAST(SYSUTCDATETIME() AS date)
    ) AS ProjectedExhaustionDate,
    CASE
        WHEN p.Quantity / NULLIF(b.Credits28d / NULLIF(b.ObservedDays, 0), 0) < 30 THEN 'red'
        WHEN p.Quantity / NULLIF(b.Credits28d / NULLIF(b.ObservedDays, 0), 0) < 60 THEN 'amber'
        ELSE 'green'
    END AS Rag
FROM prepaid p CROSS JOIN burn b;
GO

-- ---------------------------------------------------------------------------------------------
-- §5.6 Azure AI Foundry
-- ---------------------------------------------------------------------------------------------

-- Tokens and billed cost per deployment per day.
CREATE OR ALTER VIEW panel.vw_Kpi_FoundryDeploymentDaily AS
SELECT
    c.[Date],
    c.DateKey,
    g.AgentId AS Deployment,
    SUM(CASE WHEN c.Unit = 'token_in' THEN c.Quantity ELSE 0 END)  AS TokensIn,
    SUM(CASE WHEN c.Unit = 'token_out' THEN c.Quantity ELSE 0 END) AS TokensOut,
    CAST(SUM(CASE WHEN c.Unit = 'billed_cost' THEN c.AmountEur ELSE 0 END) AS decimal(18, 2)) AS CostEur
FROM panel.vw_ConsumptionEur c
JOIN panel.DimAgent g ON g.AgentKey = c.AgentKey
WHERE c.SurfaceKey = 4
GROUP BY c.[Date], c.DateKey, g.AgentId;
GO

-- Cost per million tokens, per deployment. The efficiency measure §5.6 asks for.
CREATE OR ALTER VIEW panel.vw_Kpi_FoundryCostPerMillionTokens AS
SELECT
    Deployment,
    SUM(TokensIn + TokensOut) AS Tokens30d,
    CAST(SUM(CostEur) AS decimal(18, 2)) AS CostEur30d,
    CAST(SUM(CostEur) / NULLIF(SUM(TokensIn + TokensOut) / 1000000.0, 0) AS decimal(18, 2))
        AS EurPerMillionTokens
FROM panel.vw_Kpi_FoundryDeploymentDaily
WHERE [Date] >= DATEADD(day, -30, CAST(SYSUTCDATETIME() AS date))
GROUP BY Deployment;
GO

-- Daily anomaly: a day more than three standard deviations above the 28-day mean.
--
-- Deliberately excludes the day under test from its own baseline, and requires at least 14
-- observed days: with a handful of points the standard deviation is meaningless and every second
-- day looks anomalous.
CREATE OR ALTER VIEW panel.vw_Kpi_FoundryAnomaly AS
WITH daily AS (
    SELECT [Date], DateKey, Deployment, TokensIn + TokensOut AS Tokens
    FROM panel.vw_Kpi_FoundryDeploymentDaily
    WHERE [Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
),
stats AS (
    SELECT
        d.[Date], d.DateKey, d.Deployment, d.Tokens,
        b.MeanTokens, b.StdevTokens, b.ObservedDays
    FROM daily d
    CROSS APPLY (
        SELECT AVG(o.Tokens * 1.0) AS MeanTokens,
               STDEV(o.Tokens * 1.0) AS StdevTokens,
               COUNT(*) AS ObservedDays
        FROM daily o
        WHERE o.Deployment = d.Deployment AND o.DateKey <> d.DateKey
    ) b
)
SELECT
    [Date], Deployment,
    CAST(Tokens AS decimal(18, 0))      AS Tokens,
    CAST(MeanTokens AS decimal(18, 0))  AS MeanTokens,
    CAST(StdevTokens AS decimal(18, 0)) AS StdevTokens,
    CASE
        WHEN ObservedDays >= 14 AND StdevTokens > 0 AND Tokens > MeanTokens + 3 * StdevTokens
        THEN 1 ELSE 0
    END AS IsAnomaly
FROM stats;
GO
