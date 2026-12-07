-- GitHub seats per person: who holds an Enterprise Cloud seat, and whether Copilot sits beside it.
--
-- Two licences, billed separately. Enterprise Cloud is held by every organization member and on
-- this estate costs more than Copilot does; Copilot Business is held by some of them. Billing only
-- reports how many of each were paid for. The question this answers is whose they are, and which
-- ones nobody is using — someone whose Copilot seat was removed keeps the Enterprise seat, and that
-- one is paid for every month whether or not they still open GitHub.
--
-- What the panel can see is Copilot use (the seat's last activity and the daily usage reports).
-- It cannot see other GitHub activity — commits, reviews, issues: that needs the enterprise audit
-- log. So "no Copilot" is a reason to **review** an Enterprise seat, not proof it is unused.
--
-- After 055 because it reads vw_PersonIdentity (050) and vw_Kpi_GitHubCostPerDeveloper (040).

-- ---------------------------------------------------------------------------------------------
-- One row per Enterprise Cloud seat holder at the newest member snapshot. Personal: names people.
--
-- SeatStatus:
--   copilot-active   Copilot seat, used in the last 28 days
--   copilot-idle     Copilot seat, not used in 28 days (or never) — both seats are in question
--   copilot-removed  no Copilot seat now, but the usage reports saw them use it before
--   enterprise-only  no Copilot seat and never seen using it
--
-- Prices are the last complete month's billed cost per seat of each product, so a row says what
-- this person's seats cost a month — and what removing them would save.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubSeatHolders AS
WITH member_day AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactGitHubMember
),
members AS (
    -- One row per person: a member of two organizations holds one Enterprise seat.
    SELECT
        m.PrincipalKey,
        MIN(m.OrgRole) AS OrgRole -- 'admin' sorts first, so an owner anywhere reads as an owner
    FROM panel.FactGitHubMember m
    JOIN member_day md ON md.DateKey = m.DateKey
    GROUP BY m.PrincipalKey
),
seat_day AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactLicense WHERE SurfaceKey = 1
),
seats AS (
    SELECT l.PrincipalKey, MAX(l.LastActivityDate) AS SeatLastActivity
    FROM panel.FactLicense l
    JOIN seat_day sd ON sd.DateKey = l.DateKey
    WHERE l.SurfaceKey = 1 AND l.Assigned = 1
    GROUP BY l.PrincipalKey
),
used AS (
    -- The daily usage reports go back further than the seat snapshots, which is what makes a
    -- removed Copilot seat visible at all: the seat is gone from the snapshot, the use is not.
    SELECT a.PrincipalKey, MAX(d.[Date]) AS LastUsed
    FROM panel.FactAdoption a
    JOIN panel.DimDate d ON d.DateKey = a.DateKey
    WHERE a.SurfaceKey = 1 AND a.Collector = 'github-users-day' AND a.ActiveFlag = 1
    GROUP BY a.PrincipalKey
),
rate AS (
    SELECT TOP 1 CopilotEurPerDeveloper, EnterpriseEurPerSeat
    FROM panel.vw_Kpi_GitHubCostPerDeveloper
    WHERE IsPartialMonth = 0 AND EnterpriseEurPerSeat IS NOT NULL
    ORDER BY MonthStart DESC
),
holders AS (
    SELECT
        mb.PrincipalKey,
        mb.OrgRole,
        p.DisplayName AS Login,
        i.PersonId,
        i.HasEmail,
        i.LinkStatus,
        CASE WHEN s.PrincipalKey IS NULL THEN 0 ELSE 1 END AS HasCopilot,
        -- The newer of the seat's own last-activity stamp and the last day a report saw them.
        CASE
            WHEN s.SeatLastActivity IS NULL THEN u.LastUsed
            WHEN u.LastUsed IS NULL OR s.SeatLastActivity > u.LastUsed THEN s.SeatLastActivity
            ELSE u.LastUsed
        END AS CopilotLastUsed
    FROM members mb
    JOIN panel.DimPrincipal p ON p.PrincipalKey = mb.PrincipalKey
    JOIN panel.vw_PersonIdentity i ON i.PrincipalKey = mb.PrincipalKey
    LEFT JOIN seats s ON s.PrincipalKey = mb.PrincipalKey
    LEFT JOIN used u ON u.PrincipalKey = mb.PrincipalKey
),
classified AS (
    SELECT
        h.*,
        CASE
            WHEN h.HasCopilot = 1
             AND h.CopilotLastUsed > DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
                THEN 'copilot-active'
            WHEN h.HasCopilot = 1 THEN 'copilot-idle'
            WHEN h.CopilotLastUsed IS NOT NULL THEN 'copilot-removed'
            ELSE 'enterprise-only'
        END AS SeatStatus
    FROM holders h
)
SELECT
    c.Login,
    -- A directory name when the GitHub account links to a person; the login otherwise.
    COALESCE(nm.DisplayName, tp.DisplayName, c.Login)              AS PersonName,
    CASE WHEN c.HasEmail = 1 THEN c.PersonId END                   AS Email,
    c.LinkStatus,
    c.OrgRole,
    c.HasCopilot,
    c.CopilotLastUsed,
    DATEDIFF(day, c.CopilotLastUsed, CAST(SYSUTCDATETIME() AS date)) AS DaysSinceCopilot,
    c.SeatStatus,
    -- Review first: seats with no Copilot beside them, then idle Copilot, then the rest.
    CASE c.SeatStatus
        WHEN 'copilot-removed' THEN 1
        WHEN 'enterprise-only' THEN 2
        WHEN 'copilot-idle'    THEN 3
        ELSE 4
    END                                                            AS ReviewOrder,
    r.EnterpriseEurPerSeat                                         AS EnterpriseEur,
    CASE WHEN c.HasCopilot = 1 THEN r.CopilotEurPerDeveloper END   AS CopilotEur,
    CAST(r.EnterpriseEurPerSeat
         + CASE WHEN c.HasCopilot = 1 THEN COALESCE(r.CopilotEurPerDeveloper, 0) ELSE 0 END
         AS decimal(18, 2))                                        AS MonthlyEur,
    dd.[Date]                                                      AS AsOf
FROM classified c
CROSS JOIN member_day md
JOIN panel.DimDate dd ON dd.DateKey = md.DateKey
LEFT JOIN rate r ON 1 = 1
OUTER APPLY (
    SELECT TOP 1 p2.DisplayName
    FROM panel.vw_PersonIdentity i2
    JOIN panel.DimPrincipal p2 ON p2.PrincipalKey = i2.PrincipalKey
    WHERE c.HasEmail = 1
      AND i2.PersonId = c.PersonId
      AND i2.SurfaceKey <> 1
      AND p2.IsPseudonymized = 0
      AND NULLIF(p2.DisplayName, '') IS NOT NULL
    ORDER BY i2.SurfaceKey
) nm
OUTER APPLY (
    -- Licence assignments carry the directory name of everyone licensed, including people no
    -- other surface has seen — which is most of the Enterprise-only seat holders.
    SELECT TOP 1 t.DisplayName
    FROM panel.FactTenantProduct t
    WHERE c.HasEmail = 1
      AND LOWER(t.Upn) = c.PersonId
      AND NULLIF(t.DisplayName, '') IS NOT NULL
    ORDER BY t.DateKey DESC
) tp;
GO

-- ---------------------------------------------------------------------------------------------
-- The same seats as counts and euros, naming nobody — what an executive may see.
--
-- `BilledSeats` is what GitHub charged for on the last complete billed day (the newest day is
-- still accruing and reads low): the day's prorated user-months times the days in its month.
-- When it exceeds the members listed, the difference is seats the member list cannot name —
-- typically an enterprise owner outside every organization. Shown, never hidden: an unexplained
-- seat is exactly the kind this view exists to surface.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubSeatSummary AS
WITH agg AS (
    SELECT
        MAX(AsOf)                                                         AS MembersAsOf,
        COUNT(*)                                                          AS EnterpriseSeatsListed,
        SUM(CASE WHEN OrgRole = 'admin' THEN 1 ELSE 0 END)                AS Owners,
        SUM(CASE WHEN SeatStatus = 'copilot-active' THEN 1 ELSE 0 END)    AS CopilotActive,
        SUM(CASE WHEN SeatStatus = 'copilot-idle' THEN 1 ELSE 0 END)      AS CopilotIdle,
        SUM(CASE WHEN SeatStatus = 'copilot-removed' THEN 1 ELSE 0 END)   AS CopilotRemoved,
        SUM(CASE WHEN SeatStatus = 'enterprise-only' THEN 1 ELSE 0 END)   AS EnterpriseOnly,
        MAX(EnterpriseEur)                                                AS EnterpriseEurPerSeat,
        MAX(CopilotEur)                                                   AS CopilotEurPerSeat,
        CAST(SUM(CASE WHEN SeatStatus <> 'copilot-active' THEN MonthlyEur END)
             AS decimal(18, 2))                                           AS UnderReviewEurPerMonth
    FROM panel.vw_Kpi_GitHubSeatHolders
),
billed_days AS (
    SELECT f.DateKey, d.[Date], SUM(f.Quantity) * DAY(EOMONTH(d.[Date])) AS Seats
    FROM panel.FactConsumption f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed' AND f.Product = 'ghec' AND f.Unit = 'license'
    GROUP BY f.DateKey, d.[Date]
),
billed AS (
    SELECT TOP 1 [Date] AS BilledAsOf, CAST(ROUND(Seats, 0) AS int) AS BilledSeats
    FROM billed_days
    WHERE DateKey < (SELECT MAX(DateKey) FROM billed_days)
    ORDER BY DateKey DESC
)
SELECT
    a.MembersAsOf,
    a.EnterpriseSeatsListed,
    a.Owners,
    a.CopilotActive,
    a.CopilotIdle,
    a.CopilotRemoved,
    a.EnterpriseOnly,
    b.BilledSeats,
    b.BilledAsOf,
    CASE WHEN b.BilledSeats > a.EnterpriseSeatsListed
         THEN b.BilledSeats - a.EnterpriseSeatsListed ELSE 0 END          AS SeatsNotListed,
    a.EnterpriseEurPerSeat,
    a.CopilotEurPerSeat,
    a.UnderReviewEurPerMonth
FROM agg a
LEFT JOIN billed b ON 1 = 1;
GO
