-- Copilot Credits: what Cowork and the other usage-billed Copilot services consume, what it costs,
-- and how close the tenant is to the limits that stop people working.
--
-- Two sources, one answer per month:
--
--   panel.FactCopilotCreditDay  the Copilot Cost Management API, per person and per service per
--                               day (migration 0021). Collected nightly; history from 2026-06-30.
--   panel.FactCopilotCredit     the admin centre export, per person per month (migration 0018).
--                               Loaded by hand; used only for a month the API has nothing for.
--
-- The API's two grains describe the same credits — a day's people and the same day's services
-- each add up to the day's total — so a view reads one grain or the other, never both.
--
-- Credits become euros through `panel.DimUnitRate` (surface M365Copilot): `copilot_credit` prices
-- prepaid credits and `copilot_credit_payg` prices what is billed on top of them (overage and
-- pay-as-you-go), falling back to `copilot_credit`. With no rate configured, euros are NULL and
-- flagged `unpriced` — never zero.

-- ---------------------------------------------------------------------------------------------
-- Per person per month, from whichever source has the month. Not a KPI: the base the two
-- per-month views below share, so they cannot disagree about which source won.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_CopilotCreditPersonMonth AS
WITH api_day AS (
    SELECT
        c.PrincipalKey, d.[Date], c.Credits, c.Sessions,
        DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1) AS [Month]
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    WHERE c.Grain = 'principal'
),
api_month AS (
    SELECT [Month], MAX([Date]) AS AsOfDate FROM api_day GROUP BY [Month]
),
api AS (
    SELECT
        a.[Month], a.PrincipalKey,
        SUM(a.Credits)                                   AS Credits,
        SUM(a.Sessions)                                  AS Sessions,
        MAX(CASE WHEN a.Credits > 0 THEN a.[Date] END)   AS LastActivityDate
    FROM api_day a
    GROUP BY a.[Month], a.PrincipalKey
)
SELECT
    api.[Month],
    api.PrincipalKey,
    api.Credits,
    api.Sessions,
    CAST(NULL AS decimal(18, 2))                         AS ExportCreditLimit,
    api.LastActivityDate,
    CASE WHEN api.[Month] = DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1)
         THEN 'mtd' ELSE 'month' END                     AS PeriodKind,
    m.AsOfDate,
    'api'                                                AS Source
FROM api
JOIN api_month m ON m.[Month] = api.[Month]
UNION ALL
SELECT
    d.[Date], c.PrincipalKey, c.Credits, c.Sessions, c.CreditLimit, c.LastActivityDate,
    c.PeriodKind, c.AsOfDate, 'export'
FROM panel.FactCopilotCredit c
JOIN panel.DimDate d ON d.DateKey = c.DateKey
WHERE c.Service = 'all'
  AND NOT EXISTS (SELECT 1 FROM api_month m WHERE m.[Month] = d.[Date]);
GO

-- ---------------------------------------------------------------------------------------------
-- The spending-policy limit that applied to each month. Not a KPI.
--
-- The API returns policies as they are now, so the panel snapshots them daily. A snapshot
-- vouches for a month when it was taken during the month, or after it with the policy unchanged
-- since before the month began; otherwise the month's limit is unknown (NULL), not today's.
-- Policies are scoped to groups the panel cannot list (403), so the limit is compared with the
-- whole tenant's credits — on this tenant the same people, but an approximation in general.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_CopilotPolicyMonth AS
WITH snap AS (
    SELECT p.*, d.[Date] AS SnapDate
    FROM panel.FactCopilotSpendingPolicy p
    JOIN panel.DimDate d ON d.DateKey = p.DateKey
),
months AS (
    SELECT d.[Date] AS [Month]
    FROM panel.DimDate d
    WHERE DAY(d.[Date]) = 1
      AND d.[Date] <= CAST(SYSUTCDATETIME() AS date)
      AND d.[Date] >= (SELECT DATEADD(month, -24, MIN(SnapDate)) FROM snap)
),
pick AS (
    SELECT
        m.[Month], s.PolicyId, s.PolicyStatus, s.PeriodLimit, s.PerUserLimit,
        ROW_NUMBER() OVER (
            PARTITION BY m.[Month], s.PolicyId
            ORDER BY CASE WHEN s.SnapDate <= EOMONTH(m.[Month]) THEN 0 ELSE 1 END,
                     -- Within the month the latest snapshot; after it, the earliest.
                     CASE WHEN s.SnapDate <= EOMONTH(m.[Month]) THEN -DATEDIFF(day, m.[Month], s.SnapDate)
                          ELSE DATEDIFF(day, m.[Month], s.SnapDate) END
        ) AS rn
    FROM months m
    JOIN snap s
      ON s.SnapDate BETWEEN m.[Month] AND EOMONTH(m.[Month])
      OR (s.SnapDate > EOMONTH(m.[Month]) AND s.PolicyModifiedUtc < m.[Month])
)
SELECT
    [Month],
    SUM(CASE WHEN PolicyStatus = 'enabled' THEN 1 ELSE 0 END)                          AS EnabledPolicies,
    SUM(CASE WHEN PolicyStatus = 'enabled' THEN PeriodLimit END)                        AS PeriodLimit,
    CAST(MAX(CASE WHEN PolicyStatus = 'enabled' AND PeriodLimit IS NULL THEN 1 ELSE 0 END) AS bit)
                                                                                        AS HasUnlimitedPolicy,
    MIN(CASE WHEN PolicyStatus = 'enabled' THEN PerUserLimit END)                       AS PerUserLimit
FROM pick
WHERE rn = 1
GROUP BY [Month];
GO

-- ---------------------------------------------------------------------------------------------
-- Copilot Credits per month: people, credits, sessions and the share of the monthly limit used.
-- The running month is flagged `mtd`. `Source` says whether the month came from the API or the
-- export. For an export month the limit is the export's own "Monthly credit limit".
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditsMonthly AS
SELECT
    pm.[Month],
    MAX(pm.PeriodKind)                                AS PeriodKind,
    MAX(pm.AsOfDate)                                  AS AsOfDate,
    SUM(CASE WHEN pm.Credits > 0 THEN 1 ELSE 0 END)   AS PeopleWithCredits,
    COUNT(*)                                          AS PeopleListed,
    CAST(SUM(pm.Credits) AS decimal(18, 0))           AS Credits,
    SUM(pm.Sessions)                                  AS Sessions,
    CAST(SUM(pm.Credits) / NULLIF(SUM(pm.Sessions), 0) AS decimal(18, 0)) AS CreditsPerSession,
    CAST(SUM(pm.Credits) / NULLIF(SUM(CASE WHEN pm.Credits > 0 THEN 1 ELSE 0 END), 0)
         AS decimal(18, 0))                           AS CreditsPerActivePerson,
    CAST(COALESCE(MAX(pol.PeriodLimit), MAX(pm.ExportCreditLimit)) AS decimal(18, 0)) AS PeriodLimit,
    -- How close the month came to the limit at which the policy stops people using credits.
    CAST(SUM(pm.Credits) * 100.0
         / NULLIF(COALESCE(MAX(pol.PeriodLimit), MAX(pm.ExportCreditLimit)), 0) AS decimal(9, 2))
                                                      AS PctOfLimits,
    MAX(pm.Source)                                    AS Source
FROM panel.vw_CopilotCreditPersonMonth pm
LEFT JOIN panel.vw_CopilotPolicyMonth pol ON pol.[Month] = pm.[Month]
GROUP BY pm.[Month];
GO

-- Per person: the newest month against the one before, the last 30 days, and the per-person limit
-- the policy sets (NULL when it sets none). Names people, so personal.
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditsPeople AS
WITH months AS (
    SELECT [Month], ROW_NUMBER() OVER (ORDER BY [Month] DESC) AS Recency
    FROM (SELECT DISTINCT [Month] FROM panel.vw_CopilotCreditPersonMonth) m
),
cur AS (
    SELECT pm.* FROM panel.vw_CopilotCreditPersonMonth pm
    JOIN months m ON m.[Month] = pm.[Month] AND m.Recency = 1
),
prev AS (
    SELECT pm.PrincipalKey, pm.Credits FROM panel.vw_CopilotCreditPersonMonth pm
    JOIN months m ON m.[Month] = pm.[Month] AND m.Recency = 2
),
edge AS (
    SELECT MAX(d.[Date]) AS LastDay
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    WHERE c.Grain = 'principal'
),
last30 AS (
    SELECT c.PrincipalKey, SUM(c.Credits) AS Credits30d, SUM(c.Sessions) AS Sessions30d
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    CROSS JOIN edge e
    WHERE c.Grain = 'principal' AND d.[Date] > DATEADD(day, -30, e.LastDay)
    GROUP BY c.PrincipalKey
),
people AS (
    SELECT PrincipalKey FROM cur
    UNION
    SELECT PrincipalKey FROM last30
)
SELECT
    p.PrincipalId,
    COALESCE(NULLIF(p.DisplayName, ''), p.Upn, p.PrincipalId) AS PersonName,
    (SELECT [Month] FROM months WHERE Recency = 1)   AS [Month],
    cur.PeriodKind,
    cur.AsOfDate,
    CAST(COALESCE(cur.Credits, 0) AS decimal(18, 0)) AS Credits,
    CAST(pv.Credits AS decimal(18, 0))               AS PrevMonthCredits,
    cur.Sessions,
    CAST(cur.Credits / NULLIF(cur.Sessions, 0) AS decimal(18, 0)) AS CreditsPerSession,
    CAST(COALESCE(pol.PerUserLimit, cur.ExportCreditLimit) AS decimal(18, 0)) AS CreditLimit,
    CAST(cur.Credits * 100.0 / NULLIF(COALESCE(pol.PerUserLimit, cur.ExportCreditLimit), 0)
         AS decimal(9, 2))                           AS PctOfLimit,
    cur.LastActivityDate,
    CAST(l.Credits30d AS decimal(18, 0))             AS Credits30d,
    l.Sessions30d
FROM people pk
JOIN panel.DimPrincipal p ON p.PrincipalKey = pk.PrincipalKey
LEFT JOIN cur ON cur.PrincipalKey = pk.PrincipalKey
LEFT JOIN prev pv ON pv.PrincipalKey = pk.PrincipalKey
LEFT JOIN last30 l ON l.PrincipalKey = pk.PrincipalKey
LEFT JOIN panel.vw_CopilotPolicyMonth pol ON pol.[Month] = (SELECT [Month] FROM months WHERE Recency = 1);
GO

-- ---------------------------------------------------------------------------------------------
-- The running month against its limit and the prepaid balance, one row. The control view: will
-- the policy's limit stop people before the month ends, and when does the prepaid credit run out.
--
-- The pace is the average of the last 14 days loaded, weekends included, so a quiet weekend does
-- not read as a slowdown. "Loaded" ends where the collector's watermark does, not at today: a
-- collector that stopped must not look like spending that stopped.
--
-- Two month-to-date figures, on purpose. CreditsMtd is the funding report, refreshed within hours
-- and so the freshest: it decides whether the limit is already reached. The projection starts
-- instead from the completed days loaded (ProjectedFrom, CreditsThroughLoaded), the same point
-- vw_Kpi_CopilotCreditBurnup draws from, so the chart ends on the tile's number.
--
-- Status: `critical` when the limit is reached or projected to be (people would be blocked);
-- `warning` from 75 % used, 90 % projected, or under 30 days of prepaid credit left (past it,
-- usage is billed on top rather than blocked, if the policy allows pay-as-you-go).
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditBudget AS
WITH cur AS (
    SELECT DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS [Month]
),
fund AS (
    SELECT
        COALESCE(SUM(CASE WHEN f.FundingClass = 'prepaid' THEN f.Credits END), 0)       AS PrepaidMtd,
        COALESCE(SUM(CASE WHEN f.FundingClass NOT IN ('prepaid', 'nonBillable')
                          THEN f.Credits END), 0)                                       AS BilledOnTopMtd,
        COALESCE(SUM(CASE WHEN f.FundingClass = 'nonBillable' THEN f.Credits END), 0)   AS NonBillableMtd,
        MAX(f.LatestSourceUtc)                                                          AS DataThroughUtc
    FROM panel.FactCopilotFunding f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    CROSS JOIN cur
    WHERE d.[Date] = cur.[Month]
),
loaded AS (
    -- The watermark is the midnight after the last completed day loaded.
    SELECT DATEADD(day, -1, CAST(TRY_CAST(s.WatermarkValue AS datetime2) AS date)) AS LoadedThrough
    FROM panel.CollectorState s
    WHERE s.Collector = 'm365-copilot-credits'
),
mtd_loaded AS (
    SELECT COALESCE(SUM(c.Credits), 0) AS CreditsThroughLoaded
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    CROSS JOIN cur
    CROSS JOIN loaded l
    WHERE c.Grain = 'principal' AND d.[Date] >= cur.[Month] AND d.[Date] <= l.LoadedThrough
),
pace AS (
    SELECT CAST(SUM(c.Credits) / 14.0 AS decimal(18, 2)) AS DailyPace14d
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    CROSS JOIN loaded l
    WHERE c.Grain = 'principal'
      AND d.[Date] > DATEADD(day, -14, l.LoadedThrough) AND d.[Date] <= l.LoadedThrough
),
bal AS (
    SELECT TOP 1 b.Purchased, b.Remaining, d.[Date] AS BalanceDate
    FROM panel.FactCopilotCreditBalance b
    JOIN panel.DimDate d ON d.DateKey = b.DateKey
    WHERE b.BillingMethod = 'prepaidCredits'
    ORDER BY b.DateKey DESC
),
rate AS (
    SELECT
        (SELECT TOP 1 ur.RatePerUnit * fx.EurPer1
         FROM panel.DimUnitRate ur
         CROSS APPLY (SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
                      WHERE x.Currency = ur.Currency AND x.ValidFrom <= cur.[Month]
                      ORDER BY x.ValidFrom DESC) fx
         WHERE ur.SurfaceKey = 2 AND ur.Unit = 'copilot_credit' AND ur.ValidFrom <= cur.[Month]
         ORDER BY ur.ValidFrom DESC) AS PrepaidEurPerCredit,
        (SELECT TOP 1 ur.RatePerUnit * fx.EurPer1
         FROM panel.DimUnitRate ur
         CROSS APPLY (SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
                      WHERE x.Currency = ur.Currency AND x.ValidFrom <= cur.[Month]
                      ORDER BY x.ValidFrom DESC) fx
         WHERE ur.SurfaceKey = 2 AND ur.Unit IN ('copilot_credit_payg', 'copilot_credit')
           AND ur.ValidFrom <= cur.[Month]
         ORDER BY CASE WHEN ur.Unit = 'copilot_credit_payg' THEN 0 ELSE 1 END, ur.ValidFrom DESC)
                                                                        AS OnTopEurPerCredit
    FROM cur
),
calc AS (
    SELECT
        cur.[Month],
        COALESCE(CAST(f.DataThroughUtc AS date), l.LoadedThrough, cur.[Month])          AS DataThrough,
        f.PrepaidMtd + f.BilledOnTopMtd                                                 AS CreditsMtd,
        f.PrepaidMtd, f.BilledOnTopMtd, f.NonBillableMtd,
        pol.PeriodLimit, pol.PerUserLimit, pol.EnabledPolicies, pol.HasUnlimitedPolicy,
        p.DailyPace14d,
        l.LoadedThrough,
        ml.CreditsThroughLoaded,
        -- The last completed day the projection builds on; the eve of the month before any.
        CASE WHEN l.LoadedThrough >= cur.[Month] THEN l.LoadedThrough
             ELSE DATEADD(day, -1, cur.[Month]) END                                     AS ProjectedFrom,
        b.Purchased AS PrepaidPurchased, b.Remaining AS PrepaidRemaining, b.BalanceDate,
        r.PrepaidEurPerCredit, r.OnTopEurPerCredit
    FROM cur
    CROSS JOIN fund f
    CROSS JOIN pace p
    CROSS JOIN rate r
    CROSS JOIN mtd_loaded ml
    LEFT JOIN loaded l ON 1 = 1
    LEFT JOIN bal b ON 1 = 1
    LEFT JOIN panel.vw_CopilotPolicyMonth pol ON pol.[Month] = cur.[Month]
),
proj AS (
    SELECT
        c.*,
        DATEDIFF(day, c.ProjectedFrom, EOMONTH(c.[Month]))                              AS DaysLeftInMonth,
        CAST(c.CreditsThroughLoaded + COALESCE(c.DailyPace14d, 0)
             * DATEDIFF(day, c.ProjectedFrom, EOMONTH(c.[Month])) AS decimal(18, 0))    AS ProjectedMonthEnd
    FROM calc c
)
SELECT
    [Month],
    DataThrough,
    LoadedThrough,
    CAST(CreditsMtd AS decimal(18, 0))                                                  AS CreditsMtd,
    CAST(PrepaidMtd AS decimal(18, 0))                                                  AS PrepaidMtd,
    CAST(BilledOnTopMtd AS decimal(18, 0))                                              AS BilledOnTopMtd,
    CAST(NonBillableMtd AS decimal(18, 0))                                              AS NonBillableMtd,
    EnabledPolicies,
    CAST(PeriodLimit AS decimal(18, 0))                                                 AS PeriodLimit,
    HasUnlimitedPolicy,
    CAST(PerUserLimit AS decimal(18, 0))                                                AS PerUserLimit,
    CAST(CreditsMtd * 100.0 / NULLIF(PeriodLimit, 0) AS decimal(9, 1))                  AS PctOfLimit,
    CAST(DailyPace14d AS decimal(18, 0))                                                AS DailyPace14d,
    ProjectedFrom,
    CAST(CreditsThroughLoaded AS decimal(18, 0))                                        AS CreditsThroughLoaded,
    DaysLeftInMonth,
    ProjectedMonthEnd,
    CAST(ProjectedMonthEnd * 100.0 / NULLIF(PeriodLimit, 0) AS decimal(9, 1))           AS ProjectedPctOfLimit,
    -- The day the limit is reached at the current pace, if that falls within the month.
    CASE
        WHEN PeriodLimit IS NULL OR DailyPace14d IS NULL OR DailyPace14d <= 0 THEN NULL
        WHEN CreditsMtd >= PeriodLimit THEN DataThrough
        WHEN DATEADD(day, CEILING((PeriodLimit - CreditsThroughLoaded) / DailyPace14d), ProjectedFrom)
             <= EOMONTH([Month])
            THEN DATEADD(day, CEILING((PeriodLimit - CreditsThroughLoaded) / DailyPace14d), ProjectedFrom)
    END                                                                                 AS LimitReachedOn,
    CAST(PrepaidPurchased AS decimal(18, 0))                                            AS PrepaidPurchased,
    CAST(PrepaidRemaining AS decimal(18, 0))                                            AS PrepaidRemaining,
    BalanceDate,
    CAST(PrepaidRemaining / NULLIF(DailyPace14d, 0) AS decimal(9, 0))                   AS PrepaidDaysLeft,
    CASE WHEN DailyPace14d > 0 AND PrepaidRemaining IS NOT NULL
         THEN DATEADD(day, FLOOR(PrepaidRemaining / DailyPace14d), BalanceDate) END     AS PrepaidRunsOutOn,
    CAST(PrepaidMtd * PrepaidEurPerCredit + BilledOnTopMtd * OnTopEurPerCredit AS decimal(18, 2))
                                                                                        AS CostEurMtd,
    CAST(BilledOnTopMtd * OnTopEurPerCredit AS decimal(18, 2))                          AS BilledOnTopEurMtd,
    CASE WHEN PrepaidEurPerCredit IS NULL OR OnTopEurPerCredit IS NULL
         THEN 'unpriced' ELSE 'computed' END                                            AS AmountSource,
    CASE
        WHEN PeriodLimit IS NOT NULL AND CreditsMtd >= PeriodLimit                       THEN 'critical'
        WHEN PeriodLimit IS NOT NULL AND ProjectedMonthEnd >= PeriodLimit                THEN 'critical'
        WHEN PeriodLimit IS NOT NULL AND CreditsMtd * 100.0 / PeriodLimit >= 75          THEN 'warning'
        WHEN PeriodLimit IS NOT NULL AND ProjectedMonthEnd * 100.0 / PeriodLimit >= 90   THEN 'warning'
        WHEN PrepaidRemaining / NULLIF(DailyPace14d, 0) < 30                             THEN 'warning'
        ELSE 'ok'
    END                                                                                 AS Status,
    CASE
        WHEN PeriodLimit IS NOT NULL AND CreditsMtd >= PeriodLimit                       THEN 'limitReached'
        WHEN PeriodLimit IS NOT NULL AND ProjectedMonthEnd >= PeriodLimit                THEN 'limitProjected'
        WHEN PeriodLimit IS NOT NULL AND CreditsMtd * 100.0 / PeriodLimit >= 75          THEN 'limitNear'
        WHEN PeriodLimit IS NOT NULL AND ProjectedMonthEnd * 100.0 / PeriodLimit >= 90   THEN 'limitProjectedNear'
        WHEN PrepaidRemaining / NULLIF(DailyPace14d, 0) < 30                             THEN 'prepaidLow'
    END                                                                                 AS StatusReason
FROM proj;
GO

-- ---------------------------------------------------------------------------------------------
-- The running month day by day: credits so far, the projection at the 14-day pace, last month for
-- comparison, and the policy's limit. One row per day of the month. ActualCum stops at the last
-- completed day loaded; ForecastCum starts there, with the budget view's pace, so its last point is
-- that view's ProjectedMonthEnd. Last month is aligned by day of month.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditBurnup AS
WITH b AS (
    SELECT
        DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS MonthStart,
        DATEADD(month, -1, DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1))
            AS PrevStart
),
bud AS (
    SELECT ProjectedFrom, CreditsThroughLoaded, ProjectedMonthEnd, DaysLeftInMonth, DailyPace14d,
           PeriodLimit
    FROM panel.vw_Kpi_CopilotCreditBudget
),
days AS (
    SELECT d.[Date], DAY(d.[Date]) AS DayOfMonth
    FROM panel.DimDate d
    CROSS JOIN b
    WHERE d.[Date] >= b.MonthStart AND d.[Date] <= EOMONTH(b.MonthStart)
),
cur AS (
    SELECT DAY(d.[Date]) AS DayOfMonth, SUM(c.Credits) AS Credits
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    CROSS JOIN b
    WHERE c.Grain = 'principal' AND d.[Date] >= b.MonthStart
    GROUP BY DAY(d.[Date])
),
prev AS (
    SELECT DAY(d.[Date]) AS DayOfMonth, SUM(c.Credits) AS Credits
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    CROSS JOIN b
    WHERE c.Grain = 'principal' AND d.[Date] >= b.PrevStart AND d.[Date] < b.MonthStart
    GROUP BY DAY(d.[Date])
)
SELECT
    d.[Date],
    d.DayOfMonth,
    CASE WHEN d.[Date] <= bud.ProjectedFrom THEN CAST(
        SUM(COALESCE(c.Credits, 0)) OVER (ORDER BY d.DayOfMonth ROWS UNBOUNDED PRECEDING)
        AS decimal(18, 0)) END                                              AS ActualCum,
    CASE WHEN d.[Date] >= bud.ProjectedFrom AND bud.DailyPace14d IS NOT NULL THEN CAST(
        bud.CreditsThroughLoaded
        + (bud.ProjectedMonthEnd - bud.CreditsThroughLoaded) * 1.0
          * DATEDIFF(day, bud.ProjectedFrom, d.[Date]) / NULLIF(bud.DaysLeftInMonth, 0)
        AS decimal(18, 0)) END                                              AS ForecastCum,
    CAST(SUM(COALESCE(p.Credits, 0)) OVER (ORDER BY d.DayOfMonth ROWS UNBOUNDED PRECEDING)
         AS decimal(18, 0))                                                 AS PrevMonthCum,
    CAST(bud.PeriodLimit AS decimal(18, 0))                                 AS PeriodLimit
FROM days d
CROSS JOIN bud
LEFT JOIN cur c ON c.DayOfMonth = d.DayOfMonth
LEFT JOIN prev p ON p.DayOfMonth = d.DayOfMonth;
GO

-- ---------------------------------------------------------------------------------------------
-- Credits per day across everyone: the pace behind the budget. Principal grain only.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditsDaily AS
SELECT
    d.[Date],
    CAST(SUM(c.Credits) AS decimal(18, 0))   AS Credits,
    COUNT(DISTINCT c.PrincipalKey)           AS People,
    SUM(c.Sessions)                          AS Sessions
FROM panel.FactCopilotCreditDay c
JOIN panel.DimDate d ON d.DateKey = c.DateKey
WHERE c.Grain = 'principal'
GROUP BY d.[Date];
GO

-- ---------------------------------------------------------------------------------------------
-- Credits per month per service (Cowork, and whatever else Microsoft bills in credits). Tenant
-- grain only — the per-person rows are the same credits and are not added.
--
-- Overage is not attributed to a service: in a month with overage the services add up to the
-- prepaid credits alone, short of the per-person totals by the overage. Read this for the
-- mix, and the monthly or funding views for the total.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditsByService AS
SELECT
    DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1)   AS [Month],
    c.Service,
    CAST(SUM(c.Credits) AS decimal(18, 0))              AS Credits,
    CASE WHEN YEAR(d.[Date]) = YEAR(SYSUTCDATETIME())
          AND MONTH(d.[Date]) = MONTH(SYSUTCDATETIME()) THEN 1 ELSE 0 END AS IsPartial
FROM panel.FactCopilotCreditDay c
JOIN panel.DimDate d ON d.DateKey = c.DateKey
WHERE c.Grain = 'tenant'
GROUP BY
    DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1),
    c.Service,
    CASE WHEN YEAR(d.[Date]) = YEAR(SYSUTCDATETIME())
          AND MONTH(d.[Date]) = MONTH(SYSUTCDATETIME()) THEN 1 ELSE 0 END;
GO

-- ---------------------------------------------------------------------------------------------
-- Credits per month by funding class, in euros where a rate is configured. Prepaid credits were
-- paid for up front; overage and pay-as-you-go are billed on top, and are the money to watch.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditFunding AS
SELECT
    d.[Date]                                            AS [Month],
    f.FundingClass,
    CAST(f.Credits AS decimal(18, 0))                   AS Credits,
    CAST(CASE WHEN f.FundingClass IN ('prepaid', 'nonBillable') THEN 0 ELSE 1 END AS bit)
                                                        AS IsBilledOnTop,
    CAST(f.Credits * r.EurPerCredit AS decimal(18, 2))  AS AmountEur,
    CASE
        WHEN f.FundingClass = 'nonBillable' THEN 'free'
        WHEN r.EurPerCredit IS NULL THEN 'unpriced'
        ELSE 'computed'
    END                                                 AS AmountSource,
    f.LatestSourceUtc,
    CASE WHEN d.[Date] = DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1)
         THEN 1 ELSE 0 END                              AS IsPartial
FROM panel.FactCopilotFunding f
JOIN panel.DimDate d ON d.DateKey = f.DateKey
OUTER APPLY (
    SELECT TOP 1 CASE WHEN f.FundingClass = 'nonBillable' THEN 0 ELSE ur.RatePerUnit * fx.EurPer1 END
                 AS EurPerCredit
    FROM panel.DimUnitRate ur
    CROSS APPLY (SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
                 WHERE x.Currency = ur.Currency AND x.ValidFrom <= d.[Date]
                 ORDER BY x.ValidFrom DESC) fx
    WHERE ur.SurfaceKey = 2
      AND ur.ValidFrom <= d.[Date]
      AND ur.Unit IN ('copilot_credit', 'copilot_credit_payg')
      AND (f.FundingClass = 'prepaid' AND ur.Unit = 'copilot_credit'
           OR f.FundingClass <> 'prepaid')
    -- Billed-on-top classes prefer the pay-as-you-go rate and fall back to the prepaid one.
    ORDER BY CASE WHEN ur.Unit = 'copilot_credit_payg' THEN 0 ELSE 1 END, ur.ValidFrom DESC
) r
WHERE f.Credits > 0;
GO

-- ---------------------------------------------------------------------------------------------
-- People whose spending jumped in the last seven days loaded: a day of 2,000 credits or more
-- that is at least five times their average day over
-- the 28 before it, zero days included. A first day of use has no baseline and is listed as such.
-- Cowork is used in bursts, so a lower floor listed most of the heavy users every week at 500
-- credits. Names people, so personal.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCreditSpikes AS
WITH edge AS (
    SELECT MAX(d.[Date]) AS LastDay
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    WHERE c.Grain = 'principal'
),
daily AS (
    SELECT c.PrincipalKey, d.[Date], c.Credits
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    WHERE c.Grain = 'principal'
),
recent AS (
    SELECT dl.*
    FROM daily dl CROSS JOIN edge e
    WHERE dl.[Date] > DATEADD(day, -7, e.LastDay) AND dl.Credits >= 2000
),
scored AS (
    SELECT
        r.PrincipalKey, r.[Date], r.Credits,
        CAST(COALESCE((SELECT SUM(b.Credits) FROM daily b
                       WHERE b.PrincipalKey = r.PrincipalKey
                         AND b.[Date] >= DATEADD(day, -28, r.[Date]) AND b.[Date] < r.[Date]), 0)
             / 28.0 AS decimal(18, 2)) AS BaselineDailyAvg
    FROM recent r
)
SELECT
    p.PrincipalId,
    COALESCE(NULLIF(p.DisplayName, ''), p.Upn, p.PrincipalId) AS PersonName,
    s.[Date],
    CAST(s.Credits AS decimal(18, 0))                         AS Credits,
    s.BaselineDailyAvg,
    CAST(s.Credits / NULLIF(s.BaselineDailyAvg, 0) AS decimal(9, 1)) AS TimesBaseline,
    CAST(CASE WHEN s.BaselineDailyAvg = 0 THEN 1 ELSE 0 END AS bit)  AS IsFirstUse
FROM scored s
JOIN panel.DimPrincipal p ON p.PrincipalKey = s.PrincipalKey
WHERE s.BaselineDailyAvg = 0 OR s.Credits >= 5 * s.BaselineDailyAvg;
GO
