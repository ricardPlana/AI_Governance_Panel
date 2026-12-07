-- §5.1 Overview and §5.2 License efficiency.

-- ---------------------------------------------------------------------------------------------
-- vw_LicenseCostDaily — the per-seat spend that FactConsumption does not carry.
--
-- Licences are the largest line in the estate and are not "consumption": no collector emits a
-- usage row for them, because nobody consumes a licence — they hold one. Without this view the
-- Overview reports EUR 0 for M365 Copilot, which is both the most expensive surface and the one
-- most obviously wrong to a reader.
--
-- The monthly fee is divided across the days of its own month so that a daily trend and a
-- month-to-date total are both correct. Charging the whole fee on day one would make the first of
-- every month look like a spike.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_LicenseCostDaily AS
WITH seats AS (
    SELECT SurfaceKey, DateKey, COUNT(*) AS AssignedSeats
    FROM panel.FactLicense
    WHERE Assigned = 1
    GROUP BY SurfaceKey, DateKey
),
first_seen AS (
    SELECT SurfaceKey, MIN(DateKey) AS FirstDateKey FROM seats GROUP BY SurfaceKey
),
calendar AS (
    SELECT f.SurfaceKey, d.DateKey, d.[Date]
    FROM first_seen f
    JOIN panel.DimDate d
      ON d.DateKey >= f.FirstDateKey
     AND d.[Date] <= CAST(SYSUTCDATETIME() AS date)
)
SELECT
    c.[Date],
    c.DateKey,
    c.SurfaceKey,
    s.SurfaceName,
    held.AssignedSeats,
    CAST(held.AssignedSeats * r.RatePerUnit * fx.EurPer1 / DAY(EOMONTH(c.[Date])) AS decimal(18, 6))
        AS AmountEur
FROM calendar c
JOIN panel.DimSurface s ON s.SurfaceKey = c.SurfaceKey
-- Carry the most recent snapshot forward rather than pricing only the days that happen to have
-- one. A licence is held continuously; a collector that misses a night does not make that day
-- free. Pricing snapshot-days alone silently understated the month in proportion to how often the
-- collector ran, which is the kind of error that looks like a real drop in spend.
OUTER APPLY (
    SELECT TOP 1 x.AssignedSeats
    FROM seats x
    WHERE x.SurfaceKey = c.SurfaceKey AND x.DateKey <= c.DateKey
    ORDER BY x.DateKey DESC
) held
OUTER APPLY (
    SELECT TOP 1 ur.RatePerUnit, ur.Currency
    FROM panel.DimUnitRate ur
    WHERE ur.SurfaceKey = c.SurfaceKey AND ur.Unit = 'license' AND ur.ValidFrom <= c.[Date]
    ORDER BY ur.ValidFrom DESC
) r
OUTER APPLY (
    SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
    WHERE x.Currency = r.Currency AND x.ValidFrom <= c.[Date]
    ORDER BY x.ValidFrom DESC
) fx
WHERE held.AssignedSeats IS NOT NULL;
GO

-- Everything that counts as euros spent: metered consumption plus per-seat licences.
CREATE OR ALTER VIEW panel.vw_CostAll AS
SELECT [Date], DateKey, SurfaceKey, SurfaceName, Unit, AmountEur, AmountSource
FROM panel.vw_CostAttributed
UNION ALL
SELECT [Date], DateKey, SurfaceKey, SurfaceName, 'license' AS Unit, AmountEur, 'computed' AS AmountSource
FROM panel.vw_LicenseCostDaily
WHERE AmountEur IS NOT NULL;
GO

-- Total AI cost per surface per day. The stacked-area series on the Overview page.
CREATE OR ALTER VIEW panel.vw_Kpi_TotalCostDaily AS
SELECT
    [Date],
    DateKey,
    SurfaceName,
    CAST(SUM(AmountEur) AS decimal(18, 2)) AS CostEur
FROM panel.vw_CostAll
GROUP BY [Date], DateKey, SurfaceName;
GO

-- Month-to-date spend per surface, with the prior month for the MoM comparison.
CREATE OR ALTER VIEW panel.vw_Kpi_TotalCostMtd AS
WITH bounds AS (
    SELECT
        CAST(DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS date) AS MonthStart,
        CAST(DATEADD(month, -1, DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1)) AS date) AS PrevStart,
        CAST(SYSUTCDATETIME() AS date) AS Today
)
SELECT
    c.SurfaceName,
    CAST(SUM(CASE WHEN c.[Date] >= b.MonthStart THEN c.AmountEur ELSE 0 END) AS decimal(18, 2)) AS MtdEur,
    -- Same elapsed days last month, so a comparison on the 3rd is not measuring a full month
    -- against three days.
    CAST(SUM(CASE
        WHEN c.[Date] >= b.PrevStart AND c.[Date] < b.MonthStart
         AND DAY(c.[Date]) <= DAY(b.Today)
        THEN c.AmountEur ELSE 0 END) AS decimal(18, 2)) AS PrevMtdEur,
    -- Null when last month had no spend on this surface: a first month of collection is not a
    -- rise from zero.
    CAST((SUM(CASE WHEN c.[Date] >= b.MonthStart THEN c.AmountEur ELSE 0 END)
          - SUM(CASE WHEN c.[Date] >= b.PrevStart AND c.[Date] < b.MonthStart
                      AND DAY(c.[Date]) <= DAY(b.Today) THEN c.AmountEur ELSE 0 END)) * 100.0
         / NULLIF(SUM(CASE WHEN c.[Date] >= b.PrevStart AND c.[Date] < b.MonthStart
                            AND DAY(c.[Date]) <= DAY(b.Today) THEN c.AmountEur ELSE 0 END), 0)
         AS decimal(9, 2)) AS DeltaPct
FROM panel.vw_CostAll c
CROSS JOIN bounds b
WHERE c.[Date] >= b.PrevStart
GROUP BY c.SurfaceName;
GO

-- Linear month-end forecast: MTD spend / elapsed days x days in month.
--
-- Labelled linear because it is: it assumes the rest of the month looks like the part observed,
-- which is wrong across a month boundary and wrong for a surface still ramping up. It is honest
-- about being a projection rather than dressed up as a model.
CREATE OR ALTER VIEW panel.vw_Kpi_MonthEndForecast AS
WITH bounds AS (
    SELECT
        CAST(DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS date) AS MonthStart,
        CAST(SYSUTCDATETIME() AS date) AS Today,
        DAY(EOMONTH(SYSUTCDATETIME())) AS DaysInMonth
)
SELECT
    c.SurfaceName,
    CAST(SUM(c.AmountEur) AS decimal(18, 2)) AS MtdEur,
    DAY(b.Today) AS ElapsedDays,
    b.DaysInMonth,
    CAST(SUM(c.AmountEur) / NULLIF(DAY(b.Today), 0) * b.DaysInMonth AS decimal(18, 2)) AS ForecastEur
FROM panel.vw_CostAll c
CROSS JOIN bounds b
WHERE c.[Date] >= b.MonthStart
GROUP BY c.SurfaceName, b.Today, b.DaysInMonth;
GO

-- Budget RAG status.
--
-- A surface with **no cost rows at all** reports `unknown`, not `green`. The distinction is the
-- whole point: a LEFT JOIN plus COALESCE(...,0) turns "never collected" into "spent nothing",
-- which renders as comfortably-under-budget for a surface nobody has ever measured. That is the
-- most dangerous shape of wrong number this panel can produce — it looks like good news.
--
-- It matters beyond deferred surfaces: a collector that has been failing for a week produces the
-- same empty result, and would otherwise show green while the spend it was meant to watch
-- continues unobserved.
--
-- NULL and 0 are genuinely different here: a surface with rows summing to zero yields 0, while a
-- surface with no rows at all yields NULL from the join.
CREATE OR ALTER VIEW panel.vw_Kpi_BudgetStatus AS
SELECT
    s.SurfaceName,
    b.BudgetEur,
    b.WarnAtPct,
    CAST(f.MtdEur AS decimal(18, 2)) AS MtdEur,
    CAST(f.MtdEur / b.BudgetEur * 100 AS decimal(9, 2)) AS PctOfBudget,
    CASE WHEN f.MtdEur IS NULL THEN 0 ELSE 1 END AS HasData,
    CASE
        WHEN f.MtdEur IS NULL THEN 'unknown'
        WHEN f.MtdEur >= b.BudgetEur THEN 'red'
        WHEN f.MtdEur >= b.BudgetEur * b.WarnAtPct / 100.0 THEN 'amber'
        ELSE 'green'
    END AS Rag
FROM panel.DimBudget b
JOIN panel.DimSurface s ON s.SurfaceKey = b.SurfaceKey
LEFT JOIN (
    SELECT SurfaceName, SUM(AmountEur) AS MtdEur
    FROM panel.vw_CostAll
    WHERE [Date] >= DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1)
    GROUP BY SurfaceName
) f ON f.SurfaceName = s.SurfaceName;
GO

-- ---------------------------------------------------------------------------------------------
-- AI-active ratio (28d): active principals over **licensed-or-seated** principals, per surface.
--
-- The denominator is drawn from the current licence snapshot, not from DimPrincipal. DimPrincipal
-- accumulates every identity any collector has ever mentioned, and on GitHub that is two identity
-- spaces for the same people: the seats endpoint keys on account id, the premium-request export
-- keys on login, and nothing bridges them. Counting all of them roughly halves the ratio while
-- looking entirely reasonable.
--
-- Counted per surface and never blended, for the same reason: one human with a GitHub login and
-- an Entra object id would be counted twice. Resolving that is what DimPrincipal.PersonKey is
-- reserved for.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_ActiveRatio28d AS
WITH window_bounds AS (
    SELECT CAST(DATEADD(day, -28, SYSUTCDATETIME()) AS date) AS FromDate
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
active AS (
    SELECT DISTINCT a.SurfaceKey, a.PrincipalKey
    FROM panel.FactAdoption a
    JOIN panel.DimDate d ON d.DateKey = a.DateKey
    CROSS JOIN window_bounds w
    WHERE a.Grain = 'principal' AND a.ActiveFlag = 1 AND d.[Date] >= w.FromDate
)
SELECT
    s.SurfaceName,
    COUNT(seated.PrincipalKey) AS SeatedPrincipals,
    SUM(CASE WHEN active.PrincipalKey IS NOT NULL THEN 1 ELSE 0 END) AS ActivePrincipals,
    CAST(SUM(CASE WHEN active.PrincipalKey IS NOT NULL THEN 1 ELSE 0 END) * 100.0
         / NULLIF(COUNT(seated.PrincipalKey), 0) AS decimal(9, 2)) AS ActivePct
FROM panel.DimSurface s
LEFT JOIN seated ON seated.SurfaceKey = s.SurfaceKey
LEFT JOIN active ON active.SurfaceKey = seated.SurfaceKey
                AND active.PrincipalKey = seated.PrincipalKey
GROUP BY s.SurfaceName;
GO

-- ---------------------------------------------------------------------------------------------
-- §5.2 — idle seats and licences.
--
-- "Idle" is derived from the most recent snapshot only. FactLicense accumulates a dated snapshot
-- per run, so summing across days would count the same seat once per day it was observed.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_IdleSeats AS
WITH latest AS (
    SELECT SurfaceKey, MAX(DateKey) AS DateKey
    FROM panel.FactLicense
    GROUP BY SurfaceKey
)
SELECT
    s.SurfaceName,
    p.PrincipalId,
    p.DisplayName,
    p.Upn,
    p.ClaimedEmail,
    p.IsPseudonymized,
    l.LastActivityDate,
    DATEDIFF(day, l.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) AS DaysSinceActivity,
    CASE
        WHEN l.LastActivityDate IS NULL THEN 1
        WHEN l.LastActivityDate < DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date)) THEN 1
        ELSE 0
    END AS IsIdle
FROM panel.FactLicense l
JOIN latest ON latest.SurfaceKey = l.SurfaceKey AND latest.DateKey = l.DateKey
JOIN panel.DimSurface s ON s.SurfaceKey = l.SurfaceKey
JOIN panel.DimPrincipal p ON p.PrincipalKey = l.PrincipalKey
WHERE l.Assigned = 1;
GO

-- Idle seat count and the monthly euro cost of leaving them assigned.
CREATE OR ALTER VIEW panel.vw_Kpi_IdleSeatCost AS
SELECT
    i.SurfaceName,
    COUNT(*)                                          AS AssignedSeats,
    SUM(i.IsIdle)                                     AS IdleSeats,
    CAST(SUM(i.IsIdle) * 100.0 / NULLIF(COUNT(*), 0) AS decimal(9, 2)) AS IdlePct,
    CAST(SUM(i.IsIdle) * COALESCE(r.RatePerUnit * fx.EurPer1, 0) AS decimal(18, 2)) AS IdleCostEurPerMonth,
    -- Licences are bought by the year, so that is the figure a renewal decision weighs.
    CAST(SUM(i.IsIdle) * COALESCE(r.RatePerUnit * fx.EurPer1, 0) * 12 AS decimal(18, 2))
        AS ReclaimableEurPerYear
FROM panel.vw_Kpi_IdleSeats i
JOIN panel.DimSurface s ON s.SurfaceName = i.SurfaceName
OUTER APPLY (
    SELECT TOP 1 ur.RatePerUnit, ur.Currency
    FROM panel.DimUnitRate ur
    WHERE ur.SurfaceKey = s.SurfaceKey AND ur.Unit = 'license'
      AND ur.ValidFrom <= CAST(SYSUTCDATETIME() AS date)
    ORDER BY ur.ValidFrom DESC
) r
OUTER APPLY (
    SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
    WHERE x.Currency = r.Currency AND x.ValidFrom <= CAST(SYSUTCDATETIME() AS date)
    ORDER BY x.ValidFrom DESC
) fx
GROUP BY i.SurfaceName, r.RatePerUnit, fx.EurPer1;
GO

-- Reclaim candidates — named individuals. Panel.Admin only; the API enforces that, not this view.
CREATE OR ALTER VIEW panel.vw_Kpi_ReclaimCandidates AS
SELECT
    SurfaceName,
    PrincipalId,
    DisplayName,
    Upn,
    ClaimedEmail,
    IsPseudonymized,
    LastActivityDate,
    DaysSinceActivity
FROM panel.vw_Kpi_IdleSeats
WHERE IsIdle = 1;
GO
