-- Copilot Cowork, from the Purview audit log (panel.FactCopilotInteraction, migration 0017).
--
-- Cowork is the agent that carries out tasks, and it is measured by tasks: a task is one
-- conversation thread (`ThreadHash`). The grain of the fact — person, day, app, thread — makes
-- interactions and prompts additive, tasks a distinct count, and active days a distinct count of
-- dates. Tasks are never summed across months or people: a thread active on two days or in two
-- months is one task in each period it touched, and a sum would count it twice.
--
-- Purview does not say whether a task was scheduled or started by hand. Only the admin centre's
-- Cowork report does, and these views do not pretend otherwise.

-- ---------------------------------------------------------------------------------------------
-- The last 30 days against the 30 before, one row. "30 days" ends at the newest day the audit
-- collector has loaded, not at today: the log lags a day or more, and ending at today would read
-- every run's missing tail as a drop in use.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkHeadline AS
WITH edge AS (
    SELECT MAX(d.[Date]) AS DataThrough
    FROM panel.FactCopilotInteraction f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
),
cw AS (
    SELECT
        f.PrincipalKey, f.ThreadHash, f.Interactions, f.Prompts, d.[Date],
        CASE
            WHEN d.[Date] > DATEADD(day, -30, e.DataThrough) THEN 'cur'
            WHEN d.[Date] > DATEADD(day, -60, e.DataThrough) THEN 'prev'
        END AS Period
    FROM panel.FactCopilotInteraction f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    CROSS JOIN edge e
    WHERE f.AppHost = 'cowork'
),
latest_license AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactLicense WHERE SurfaceKey = 2
),
seated AS (
    SELECT COUNT(DISTINCT l.PrincipalKey) AS Seated
    FROM panel.FactLicense l
    JOIN latest_license ll ON ll.DateKey = l.DateKey
    WHERE l.SurfaceKey = 2 AND l.Assigned = 1
)
SELECT
    e.DataThrough,
    COUNT(DISTINCT CASE WHEN cw.Period = 'cur'  THEN cw.PrincipalKey END) AS People30d,
    COUNT(DISTINCT CASE WHEN cw.Period = 'prev' THEN cw.PrincipalKey END) AS PrevPeople30d,
    COUNT(DISTINCT CASE WHEN cw.Period = 'cur'  THEN cw.ThreadHash END)   AS Tasks30d,
    COUNT(DISTINCT CASE WHEN cw.Period = 'prev' THEN cw.ThreadHash END)   AS PrevTasks30d,
    SUM(CASE WHEN cw.Period = 'cur'  THEN cw.Prompts ELSE 0 END)          AS Prompts30d,
    SUM(CASE WHEN cw.Period = 'prev' THEN cw.Prompts ELSE 0 END)          AS PrevPrompts30d,
    COUNT(DISTINCT CASE WHEN cw.Period = 'cur'
          THEN CONCAT(cw.PrincipalKey, '|', cw.[Date]) END)               AS PersonDays30d,
    CAST(COUNT(DISTINCT CASE WHEN cw.Period = 'cur' THEN cw.ThreadHash END) * 1.0
         / NULLIF(COUNT(DISTINCT CASE WHEN cw.Period = 'cur' THEN cw.PrincipalKey END), 0)
         AS decimal(9, 1))                                                AS TasksPerPerson30d,
    COUNT(DISTINCT cw.PrincipalKey)                                       AS PeopleEver,
    MIN(cw.[Date])                                                        AS FirstActivity,
    s.Seated                                                              AS M365Seated,
    CAST(COUNT(DISTINCT CASE WHEN cw.Period = 'cur' THEN cw.PrincipalKey END) * 100.0
         / NULLIF(s.Seated, 0) AS decimal(9, 2))                          AS PctOfSeated30d
FROM edge e
CROSS JOIN seated s
LEFT JOIN cw ON 1 = 1
GROUP BY e.DataThrough, s.Seated;
GO

-- ---------------------------------------------------------------------------------------------
-- One row per month: who used Cowork and how much. The current month is flagged partial.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkMonthly AS
SELECT
    DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1)            AS [Month],
    COUNT(DISTINCT f.PrincipalKey)                                AS People,
    COUNT(DISTINCT f.ThreadHash)                                  AS Tasks,
    SUM(f.Prompts)                                                AS Prompts,
    SUM(f.Interactions)                                           AS Interactions,
    COUNT(DISTINCT CONCAT(f.PrincipalKey, '|', d.[Date]))         AS PersonDays,
    CASE WHEN YEAR(d.[Date]) = YEAR(SYSUTCDATETIME())
          AND MONTH(d.[Date]) = MONTH(SYSUTCDATETIME()) THEN 1 ELSE 0 END AS IsPartial
FROM panel.FactCopilotInteraction f
JOIN panel.DimDate d ON d.DateKey = f.DateKey
WHERE f.AppHost = 'cowork'
GROUP BY
    DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1),
    CASE WHEN YEAR(d.[Date]) = YEAR(SYSUTCDATETIME())
          AND MONTH(d.[Date]) = MONTH(SYSUTCDATETIME()) THEN 1 ELSE 0 END;
GO

-- ---------------------------------------------------------------------------------------------
-- Per person: the last 30 days, everything held, and whether they hold an M365 Copilot licence.
-- Names people, so personal.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkPeople AS
WITH edge AS (
    SELECT MAX(d.[Date]) AS DataThrough
    FROM panel.FactCopilotInteraction f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
),
cw AS (
    SELECT f.PrincipalKey, f.ThreadHash, f.Prompts, f.Interactions, d.[Date],
           CASE WHEN d.[Date] > DATEADD(day, -30, e.DataThrough) THEN 1 ELSE 0 END AS IsRecent
    FROM panel.FactCopilotInteraction f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    CROSS JOIN edge e
    WHERE f.AppHost = 'cowork'
),
per_person AS (
    SELECT
        PrincipalKey,
        COUNT(DISTINCT CASE WHEN IsRecent = 1 THEN ThreadHash END)  AS Tasks30d,
        SUM(CASE WHEN IsRecent = 1 THEN Prompts ELSE 0 END)         AS Prompts30d,
        COUNT(DISTINCT CASE WHEN IsRecent = 1 THEN [Date] END)      AS ActiveDays30d,
        COUNT(DISTINCT ThreadHash)                                  AS TasksTotal,
        SUM(Prompts)                                                AS PromptsTotal,
        MIN([Date])                                                 AS FirstActivity,
        MAX([Date])                                                 AS LastActivity
    FROM cw
    GROUP BY PrincipalKey
),
latest_license AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactLicense WHERE SurfaceKey = 2
)
SELECT
    p.PrincipalId,
    COALESCE(NULLIF(p.DisplayName, ''), tp.DisplayName, p.Upn, p.PrincipalId) AS PersonName,
    p.Upn,
    p.IsPseudonymized,
    pp.Tasks30d,
    pp.Prompts30d,
    pp.ActiveDays30d,
    pp.TasksTotal,
    pp.PromptsTotal,
    pp.FirstActivity,
    pp.LastActivity,
    DATEDIFF(day, pp.LastActivity, e.DataThrough) AS DaysSinceLast,
    -- The same bands as the licence page: within a week, within four, beyond.
    CASE
        WHEN DATEDIFF(day, pp.LastActivity, e.DataThrough) <= 7 THEN 'green'
        WHEN DATEDIFF(day, pp.LastActivity, e.DataThrough) <= 28 THEN 'amber'
        ELSE 'red'
    END AS ActivityBand,
    CAST(CASE WHEN l.PrincipalKey IS NULL THEN 0 ELSE 1 END AS bit) AS HasCopilotLicence
FROM per_person pp
JOIN panel.DimPrincipal p ON p.PrincipalKey = pp.PrincipalKey
CROSS JOIN edge e
OUTER APPLY (
    SELECT TOP 1 t.DisplayName
    FROM panel.FactTenantProduct t
    WHERE p.Upn IS NOT NULL AND LOWER(t.Upn) = LOWER(p.Upn) AND NULLIF(t.DisplayName, '') IS NOT NULL
    ORDER BY t.DateKey DESC
) tp
LEFT JOIN latest_license ll ON 1 = 1
LEFT JOIN panel.FactLicense l
       ON l.SurfaceKey = 2 AND l.DateKey = ll.DateKey AND l.PrincipalKey = pp.PrincipalKey
      AND l.Assigned = 1;
GO

-- ---------------------------------------------------------------------------------------------
-- The tools Cowork used in the last 30 days, with how many people's tasks used each.
-- Tool names are the agent's own; arguments are never recorded.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkTools30d AS
WITH edge AS (
    SELECT MAX(d.[Date]) AS DataThrough
    FROM panel.FactCopilotInteraction f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
)
SELECT
    t.Tool,
    SUM(t.Calls)                   AS Calls,
    COUNT(DISTINCT t.PrincipalKey) AS People
FROM panel.FactCopilotTool t
JOIN panel.DimDate d ON d.DateKey = t.DateKey
CROSS JOIN edge e
WHERE t.AppHost = 'cowork' AND d.[Date] > DATEADD(day, -30, e.DataThrough)
GROUP BY t.Tool;
GO

-- Copilot Credits — per month, per person, the budget and the spikes — live in 085_copilot_credits.sql.
