-- §5.4 Microsoft 365 Copilot.
--
-- Graph exposes no per-user consumption for this surface — no prompt counts, no tokens, no
-- credits, on v1.0 or beta. What it does expose is *breadth*: who holds a licence for each
-- application and who used it, daily. So that is what these measure, and they say so plainly
-- rather than implying a depth the API does not have.

-- ---------------------------------------------------------------------------------------------
-- Daily adoption per application, from getMicrosoft365CopilotUserCountTrend.
--
-- The user-detail report is a snapshot and can only answer "who is active now". This is the
-- history, and the gap between Enabled and Active is the licence-efficiency question asked one
-- application at a time: fifty people licensed for Word Copilot and none using it is a different
-- problem from fifty licensed for Chat and six using it.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_M365AdoptionDaily AS
SELECT
    d.[Date],
    j.[key]                                          AS App,
    CAST(JSON_VALUE(j.[value], '$.enabled') AS int)  AS EnabledUsers,
    CAST(JSON_VALUE(j.[value], '$.active') AS int)   AS ActiveUsers,
    CAST(
        CASE WHEN CAST(JSON_VALUE(j.[value], '$.enabled') AS int) = 0 THEN NULL
             ELSE CAST(JSON_VALUE(j.[value], '$.active') AS int) * 100.0
                  / CAST(JSON_VALUE(j.[value], '$.enabled') AS int) END
        AS decimal(9, 2))                            AS ActivePct
FROM panel.FactAdoption a
JOIN panel.DimDate d ON d.DateKey = a.DateKey
CROSS APPLY OPENJSON(a.FeatureBreakdownJson, '$.apps') j
WHERE a.SurfaceKey = 2 AND a.Grain = 'tenant' AND a.Collector = 'm365-trend';
GO

-- ---------------------------------------------------------------------------------------------
-- Adoption per application, on two bases that must never share the word "active".
--
--   * **UsersInWindow** — people who used the application at least once in the report window,
--     counted from the per-user snapshot. This is the reclaim signal: nobody should lose Word
--     Copilot because they did not open it on one particular Monday.
--   * **PeakDailyActive** and **LatestDayActive** — from the daily trend, and answering "how many
--     on a given day", which is a different and much smaller number.
--
-- The two differ enormously and both are correct. Word Copilot was used at least once by 34 of 50
-- licensed users over the window and by one of them on the latest day. Presenting either as
-- "active users" without saying which basis is how a dashboard ends up with two contradictory
-- numbers for the same thing on the same page.
--
-- Enabled counts come from the trend, which is the only source that reports entitlement rather
-- than usage.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_M365AppAdoption AS
WITH latestDay AS (SELECT MAX([Date]) AS [Date] FROM panel.vw_Kpi_M365AdoptionDaily),
daily AS (
    SELECT
        t.App,
        MAX(CASE WHEN t.[Date] = l.[Date] THEN t.EnabledUsers END) AS EnabledUsers,
        MAX(CASE WHEN t.[Date] = l.[Date] THEN t.ActiveUsers END)  AS LatestDayActive,
        MAX(t.ActiveUsers)                                         AS PeakDailyActive,
        MAX(l.[Date])                                              AS ReportDate
    FROM panel.vw_Kpi_M365AdoptionDaily t
    CROSS JOIN latestDay l
    GROUP BY t.App
)
SELECT
    d.App,
    d.EnabledUsers,
    COALESCE(w.ActiveUsers, 0)                       AS UsersInWindow,
    d.EnabledUsers - COALESCE(w.ActiveUsers, 0)      AS NeverUsedInWindow,
    CAST(
        CASE WHEN d.EnabledUsers = 0 THEN NULL
             ELSE COALESCE(w.ActiveUsers, 0) * 100.0 / d.EnabledUsers END
        AS decimal(9, 2))                            AS WindowAdoptionPct,
    d.PeakDailyActive,
    d.LatestDayActive,
    d.ReportDate
FROM daily d
LEFT JOIN panel.vw_Kpi_M365ActiveByApp w ON w.App = d.App
-- 'anyApp' is the roll-up the trend reports alongside the applications, not an application. It
-- has no per-user column in the snapshot, so a window count cannot be computed for it and joining
-- it here produced a confident 0 of 50 — a wrong number dressed as a measured one.
WHERE d.App <> 'anyApp';
GO

-- ---------------------------------------------------------------------------------------------
-- Which applications each person actually uses, and how recently.
--
-- This is as close to "usage by user" as Microsoft 365 gets: the report carries a last-activity
-- date per application per person and no volume of any kind. A person who has touched Chat this
-- week and nothing else is visible here, which is the practical question behind a licence review.
--
-- An application the person has never used yields no row rather than a row dated null, so the
-- grid shows what someone uses instead of a wall of blanks. `AppsUsed` counts them, which is the
-- one-glance figure: a Copilot licence covering eight applications and used in one is not the
-- same purchase as one used in six.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_M365UserApps AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactAdoption WHERE SurfaceKey = 2 AND Grain = 'principal'
),
used AS (
    SELECT
        p.PrincipalId,
        p.DisplayName,
        p.Upn,
        p.IsPseudonymized,
        j.[key]                    AS App,
        TRY_CAST(j.[value] AS date) AS LastActivityDate
    FROM panel.FactAdoption a
    JOIN latest ON latest.DateKey = a.DateKey
    JOIN panel.DimPrincipal p ON p.PrincipalKey = a.PrincipalKey
    CROSS APPLY OPENJSON(a.FeatureBreakdownJson, '$.apps') j
    WHERE a.SurfaceKey = 2 AND a.Grain = 'principal' AND j.[value] IS NOT NULL
)
SELECT
    u.PrincipalId,
    u.DisplayName,
    u.Upn,
    u.IsPseudonymized,
    u.App,
    u.LastActivityDate,
    DATEDIFF(day, u.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) AS DaysSinceActivity,
    CASE
        WHEN u.LastActivityDate IS NULL THEN 'unknown'
        WHEN DATEDIFF(day, u.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) <= 7 THEN 'green'
        WHEN DATEDIFF(day, u.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) <= 28 THEN 'amber'
        ELSE 'red'
    END AS ActivityBand,
    COUNT(*) OVER (PARTITION BY u.PrincipalId) AS AppsUsed
FROM used u
WHERE u.LastActivityDate IS NOT NULL;
GO

-- ---------------------------------------------------------------------------------------------
-- Copilot coverage across the tenant — the half of the licence question the Copilot reports
-- cannot answer.
--
-- Those reports only return rows for licensed users, so they can say who uses Copilot and never
-- who has none. This joins the whole tenant's entitlement against it: three hundred active people,
-- fifty-one Copilot licences, and the gap made countable.
--
-- `HoldsCopilot` is read from the product names rather than inferred from usage. Someone licensed
-- and idle still holds a licence, and treating silence as absence would put them in the wrong
-- column entirely.
-- ---------------------------------------------------------------------------------------------
--
-- The snapshot is the latest date *carrying entitlement*, not the latest date in the table.
-- FactTenantProduct is also written by m365-teams-activity on its own refresh date, and a plain
-- MAX(DateKey) landed on a day holding only teams:* rows — reporting nobody holding any
-- Copilot, and an inflated count active without one. See migration 0014.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CopilotCoverage AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactTenantProduct WHERE Kind = 'entitlement'
),
people AS (
    SELECT
        t.Upn,
        MAX(t.DisplayName)     AS DisplayName,
        MAX(t.LastActivityDate) AS LastActivityDate,
        COUNT(*)               AS ProductsHeld,
        MAX(CASE WHEN t.Product LIKE '%COPILOT%' THEN 1 ELSE 0 END)         AS HoldsAnyCopilot,
        MAX(CASE WHEN t.Product LIKE '%MICROSOFT 365 COPILOT%' THEN 1 ELSE 0 END)
            AS HoldsM365Copilot,
        MAX(CASE WHEN t.Product LIKE '%COPILOT STUDIO%' THEN 1 ELSE 0 END)  AS HoldsStudio,
        MAX(CASE WHEN t.Product LIKE '%DYNAMICS 365%' THEN 1 ELSE 0 END)    AS HoldsDynamics
    FROM panel.FactTenantProduct t
    JOIN latest ON latest.DateKey = t.DateKey
    WHERE t.IsDeleted = 0 AND t.Kind = 'entitlement'
    GROUP BY t.Upn
)
SELECT
    p.Upn,
    p.DisplayName,
    p.LastActivityDate,
    DATEDIFF(day, p.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) AS DaysSinceActivity,
    CASE
        WHEN p.LastActivityDate IS NULL THEN 'unknown'
        WHEN DATEDIFF(day, p.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) <= 7 THEN 'green'
        WHEN DATEDIFF(day, p.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) <= 28 THEN 'amber'
        ELSE 'red'
    END AS ActivityBand,
    p.ProductsHeld,
    p.HoldsAnyCopilot,
    p.HoldsM365Copilot,
    p.HoldsStudio,
    p.HoldsDynamics,
    -- Active in Microsoft 365, no Copilot of any kind. The candidates for a licence, as against
    -- the reclaim list which is the same question from the other end.
    CASE
        WHEN p.HoldsAnyCopilot = 0
         AND p.LastActivityDate >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
        THEN 1 ELSE 0
    END AS ActiveWithoutCopilot,
    -- What kind of account this is. See migration 0015: the tenant's active-user list mixes ten
    -- meeting rooms, a printer, a scanner and a dozen shared mailboxes in with the staff, and no
    -- Microsoft report labels any of them.
    --
    -- Order matters. An external guest that also matches a local naming rule is still a guest —
    -- that is the fact that decides whether a licence can be bought — so it is tested first.
    COALESCE(x.AccountClass, 'person') AS AccountClass,
    x.ClassReason,
    -- Active, no Copilot, and a person this tenant could actually licence.
    --
    -- Kept alongside ActiveWithoutCopilot rather than replacing it, on purpose. A list that
    -- silently shrank by a third would be the same shape of defect this panel keeps finding:
    -- a better number with no visible account of where the difference went. Both are published,
    -- and every excluded account keeps its row, its class and the reason it was classified.
    CASE
        WHEN p.HoldsAnyCopilot = 0
         AND p.LastActivityDate >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
         AND x.AccountClass IS NULL
        THEN 1 ELSE 0
    END AS LicenceCandidate
FROM people p
OUTER APPLY (
    SELECT TOP 1 c.AccountClass, c.Reason AS ClassReason
    FROM (
        -- B2B guests are detected structurally, not from config. '#EXT#' in the UPN is a Microsoft
        -- convention rather than a local naming habit, and a hand-maintained list would go stale
        -- the next time a partner is invited. Guests are a large share of a tenant's accounts and none
        -- of them holds Copilot, which is not an adoption gap: this tenant cannot licence them.
        SELECT 0 AS Rank_, 'external_guest' AS AccountClass,
               CAST('External B2B guest from another tenant; not licensable here.' AS nvarchar(300)) AS Reason
        WHERE p.Upn LIKE '%#EXT#%'
        UNION ALL
        SELECT 1, r.AccountClass, r.Reason
        FROM panel.DimAccountClass r
        WHERE (r.MatchOn = 'upn' AND p.Upn LIKE r.Pattern)
           OR (r.MatchOn = 'displayName' AND p.DisplayName LIKE r.Pattern)
    ) c
    ORDER BY c.Rank_, c.AccountClass
) x;
GO

-- ---------------------------------------------------------------------------------------------
-- Every product and how many people hold it.
--
-- Exists because a governance panel that reports only on what it was pointed at will never find
-- what nobody mentioned. Twenty-eight Copilot Studio viral trials is the kind of thing that shows
-- up here and nowhere else — nobody bought them and nothing else in the estate reports them.
-- ---------------------------------------------------------------------------------------------
--
-- Entitlement only, and dated by the entitlement snapshot: see the note on vw_Kpi_CopilotCoverage.
-- Without the Kind filter this view returned three teams:* rows and no products at all, taking the
-- 28 unpurchased Copilot Studio trials with it.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_TenantProducts AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactTenantProduct WHERE Kind = 'entitlement'
)
SELECT
    t.Product,
    COUNT(DISTINCT t.Upn) AS Holders,
    CASE WHEN t.Product LIKE '%COPILOT%' THEN 1 ELSE 0 END AS IsCopilot,
    CASE WHEN t.Product LIKE '%TRIAL%' OR t.Product LIKE '%VIRAL%' THEN 1 ELSE 0 END AS IsTrial
FROM panel.FactTenantProduct t
JOIN latest ON latest.DateKey = t.DateKey
WHERE t.IsDeleted = 0 AND t.Kind = 'entitlement' AND t.Product <> '(none)'
GROUP BY t.Product;
GO

-- ---------------------------------------------------------------------------------------------
-- Office application footprint against Copilot entitlement — "does the person holding this licence
-- open the applications it is sold to improve?"
--
-- The two halves come from different reports with different refresh dates, so each is sliced at
-- its own latest snapshot rather than a shared one. See migration 0014 for what a single
-- MAX(DateKey) across this table did.
--
-- `AppsMeasured` is the point of the view rather than a diagnostic. getM365AppUserDetail returns
-- rows for people with Office activity, not for the whole tenant: about three in five accounts.
-- A licence holder missing from it has *no measurement*, which is not the same fact as opening
-- nothing, and only the second is a reclaim candidate. Collapsing them would put every unmeasured
-- person on a list headed "holds Copilot, opens nothing" — the reassuring-looking number here is
-- a large, confident reclaim list that is partly made of people nobody has looked at.
--
-- `Yes`/`No` in the source is a boolean over the report period, so `OpensNothing` means "opened
-- none of these apps in the last 30 days", never "never opens them".
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_M365AppFootprint AS
WITH entitlement_day AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactTenantProduct WHERE Kind = 'entitlement'
),
activity_day AS (
    SELECT MAX(DateKey) AS DateKey
    FROM panel.FactTenantProduct
    WHERE Kind = 'activity' AND Collector = 'm365-app-detail'
),
holders AS (
    SELECT
        t.Upn,
        MAX(t.DisplayName) AS DisplayName,
        MAX(CASE WHEN t.Product LIKE '%COPILOT%' THEN 1 ELSE 0 END) AS HoldsAnyCopilot,
        MAX(CASE WHEN t.Product LIKE '%MICROSOFT 365 COPILOT%' THEN 1 ELSE 0 END) AS HoldsM365Copilot
    FROM panel.FactTenantProduct t
    JOIN entitlement_day ON entitlement_day.DateKey = t.DateKey
    WHERE t.IsDeleted = 0 AND t.Kind = 'entitlement'
    GROUP BY t.Upn
),
apps AS (
    SELECT
        t.Upn,
        COUNT(*)                                              AS AppsMeasured,
        SUM(CASE WHEN t.Quantity > 0 THEN 1 ELSE 0 END)       AS AppsOpened,
        MAX(CASE WHEN t.Product = 'app:word'       AND t.Quantity > 0 THEN 1 ELSE 0 END) AS OpensWord,
        MAX(CASE WHEN t.Product = 'app:excel'      AND t.Quantity > 0 THEN 1 ELSE 0 END) AS OpensExcel,
        MAX(CASE WHEN t.Product = 'app:powerpoint' AND t.Quantity > 0 THEN 1 ELSE 0 END) AS OpensPowerPoint,
        MAX(CASE WHEN t.Product = 'app:outlook'    AND t.Quantity > 0 THEN 1 ELSE 0 END) AS OpensOutlook,
        MAX(CASE WHEN t.Product = 'app:onenote'    AND t.Quantity > 0 THEN 1 ELSE 0 END) AS OpensOneNote,
        MAX(CASE WHEN t.Product = 'app:teams'      AND t.Quantity > 0 THEN 1 ELSE 0 END) AS OpensTeams,
        MAX(t.LastActivityDate)                               AS LastActivityDate
    FROM panel.FactTenantProduct t
    JOIN activity_day ON activity_day.DateKey = t.DateKey
    WHERE t.Kind = 'activity' AND t.Collector = 'm365-app-detail'
    GROUP BY t.Upn
)
SELECT
    h.Upn,
    h.DisplayName,
    h.HoldsAnyCopilot,
    h.HoldsM365Copilot,
    a.LastActivityDate,
    -- NULL, not 0. Nobody measured this person's Office activity.
    a.AppsMeasured,
    a.AppsOpened,
    a.OpensWord,
    a.OpensExcel,
    a.OpensPowerPoint,
    a.OpensOutlook,
    a.OpensOneNote,
    a.OpensTeams,
    CASE
        WHEN a.AppsMeasured IS NULL THEN 'unmeasured'
        WHEN a.AppsOpened = 0       THEN 'opens_nothing'
        -- The three apps an M365 Copilot licence is mostly sold on. Someone living in Outlook and
        -- Teams alone is a real conversation, not a reclaim.
        WHEN a.OpensWord = 0 AND a.OpensExcel = 0 AND a.OpensPowerPoint = 0 THEN 'no_authoring_apps'
        ELSE 'active'
    END AS Footprint
FROM holders h
LEFT JOIN apps a ON a.Upn = h.Upn;
GO
