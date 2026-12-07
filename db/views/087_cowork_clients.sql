-- Cowork credits by client and GAP (PLAN.md §2.2c–d, migrations 0022 and 0023).
--
-- The organisation works in Cowork with one project per client and, inside it, one conversation
-- per GAP. A conversation is a credit session (panel.FactCopilotCreditSession), and Cowork's own
-- file operations (panel.FactCoworkFolderEvent) say which project and which task folder it worked
-- in. Nothing shares an id across the two: each folder event carries the session whose own write,
-- by the same person, was nearest in time. These views turn that into one answer per session —
-- its client and its GAP, or the reason it has none — and every figure below is built on that
-- one answer, so the page, the funnel and the people lists cannot disagree about a session.
--
-- The rules, each decided from the measurements in PLAN.md §2.2d:
--
--   * **Near enough is two minutes.** An event counts for a session only when the session wrote
--     within 120 s of it. Task events sit a median 7 s from their session and projects 29 s; the
--     collector keeps up to five minutes, and the tail past two minutes is mostly another
--     conversation of the same person at work.
--   * **A task folder belongs to one session**: the one most of its events point at (ties: the
--     nearer on average). A long conversation's folder is touched again while another
--     conversation works, and counting every session any event pointed at put 36 % of credits in
--     "several task folders" against 14 % by majority.
--   * **A session belongs to one client** when at least three quarters of its project events
--     point at that client; below that it is "several clients" and assigned to none. Clients, not
--     projects: `ClienteX - GAP01` and `ClienteX - GAP02` are one client. Measured on 2026-12-07,
--     35 events against 3 is a conversation of the first client that ran beside one of the
--     second; 3 against 2 is not something to guess at.
--   * **The GAP** comes from the project's name when every event of the chosen client names the
--     same one (the project-per-GAP convention), else from the titles of the session's task
--     folders when they name exactly one. A conversation that never took or produced a file has
--     no task folder and so no title: it stays in its client as "no GAP", never dropped.
--   * **What cannot be known is said, not guessed.** Sessions that ended before Cowork's first
--     file operation (2026-10-18 on this tenant) are `beforeFolders`; sessions that began after
--     the folder collector's watermark are `notYetRead`. Neither is "outside a project".
--
-- Periods are calendar month, quarter and year, each a row (`PeriodKind`, `PeriodStart`), so a
-- distinct count of people or conversations is counted once per period in SQL rather than summed
-- across months anywhere else. A session active in two months counts in both, with each month's
-- credits.

-- ---------------------------------------------------------------------------------------------
-- One row per credit session: its credits, when it ran, and where it belongs. Not a KPI: the
-- single attribution every view below reads.
--
--   Attribution  client | severalClients | outsideProject | beforeFolders | notYetRead
--   GapStatus    projectName | title | severalGaps | noGapInTitle | noFile   (client rows only)
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_CoworkSessionAttribution AS
WITH events_span AS (
    SELECT MIN(e.EventUtc) AS FoldersFrom, MAX(e.EventUtc) AS LastEventUtc
    FROM panel.FactCoworkFolderEvent e
),
watermark AS (
    SELECT TRY_CAST(s.WatermarkValue AS datetime2(0)) AS Through
    FROM panel.CollectorState s
    WHERE s.Collector = 'm365-cowork-projects'
),
folders AS (
    -- The watermark is the midnight after the last day the folder collector loaded.
    SELECT es.FoldersFrom, COALESCE(w.Through, es.LastEventUtc) AS FoldersThrough
    FROM events_span es
    LEFT JOIN watermark w ON 1 = 1
),
sess AS (
    SELECT
        s.SessionHash,
        s.PrincipalKey,
        SUM(s.Credits)                                                         AS Credits,
        MIN(COALESCE(s.FirstActivityUtc, CAST(d.[Date] AS datetime2(0))))      AS FirstActivityUtc,
        MAX(COALESCE(s.LastActivityUtc, CAST(d.[Date] AS datetime2(0))))       AS LastActivityUtc
    FROM panel.FactCopilotCreditSession s
    JOIN panel.DimDate d ON d.DateKey = s.DateKey
    WHERE s.Grain = 'principal'
    GROUP BY s.SessionHash, s.PrincipalKey
),
near AS (
    SELECT e.SessionHash, e.PrincipalKey, e.Kind, e.FolderHash, e.ClientKey, e.GapNumber,
           e.SessionDistanceS
    FROM panel.FactCoworkFolderEvent e
    WHERE e.SessionHash IS NOT NULL AND e.SessionDistanceS <= 120
),
proj AS (
    SELECT
        n.SessionHash, n.PrincipalKey, n.ClientKey,
        COUNT(*)          AS Events,
        COUNT(n.GapNumber) AS GapEvents,
        MIN(n.GapNumber)  AS MinGap,
        MAX(n.GapNumber)  AS MaxGap
    FROM near n
    WHERE n.Kind = 'project'
    GROUP BY n.SessionHash, n.PrincipalKey, n.ClientKey
),
lead_client AS (
    SELECT *
    FROM (
        SELECT
            p.*,
            SUM(p.Events) OVER (PARTITION BY p.SessionHash, p.PrincipalKey) AS AllEvents,
            COUNT(*) OVER (PARTITION BY p.SessionHash, p.PrincipalKey)      AS ClientsSeen,
            ROW_NUMBER() OVER (PARTITION BY p.SessionHash, p.PrincipalKey
                               ORDER BY p.Events DESC, p.ClientKey)         AS rn
        FROM proj p
    ) r
    WHERE r.rn = 1
),
task_owner AS (
    SELECT *
    FROM (
        SELECT
            v.FolderHash, v.SessionHash, v.PrincipalKey,
            ROW_NUMBER() OVER (PARTITION BY v.FolderHash
                               ORDER BY v.Events DESC, v.AvgDistanceS, v.SessionHash) AS rn
        FROM (
            SELECT n.FolderHash, n.SessionHash, n.PrincipalKey,
                   COUNT(*) AS Events,
                   AVG(CAST(n.SessionDistanceS AS float)) AS AvgDistanceS
            FROM near n
            WHERE n.Kind = 'task'
            GROUP BY n.FolderHash, n.SessionHash, n.PrincipalKey
        ) v
    ) r
    WHERE r.rn = 1
),
-- A title is a property of its folder, read from every event of it, near a session or not.
task_gap AS (
    SELECT e.FolderHash, MAX(e.GapNumber) AS GapNumber
    FROM panel.FactCoworkFolderEvent e
    WHERE e.Kind = 'task'
    GROUP BY e.FolderHash
),
sess_task AS (
    SELECT
        o.SessionHash, o.PrincipalKey,
        COUNT(*)                    AS TaskFolders,
        COUNT(DISTINCT g.GapNumber) AS TitleGaps,
        MIN(g.GapNumber)            AS TitleGapNumber
    FROM task_owner o
    JOIN task_gap g ON g.FolderHash = o.FolderHash
    GROUP BY o.SessionHash, o.PrincipalKey
),
-- One spelling per client: the one its owners use most, the newest on a tie.
client_name AS (
    SELECT r.ClientKey, r.Client
    FROM (
        SELECT e.ClientKey, e.Client,
               ROW_NUMBER() OVER (PARTITION BY e.ClientKey
                                  ORDER BY COUNT(*) DESC, MAX(e.EventUtc) DESC, e.Client) AS rn
        FROM panel.FactCoworkFolderEvent e
        WHERE e.Kind = 'project'
        GROUP BY e.ClientKey, e.Client
    ) r
    WHERE r.rn = 1
),
classified AS (
    SELECT
        s.SessionHash, s.PrincipalKey, s.Credits, s.FirstActivityUtc, s.LastActivityUtc,
        CASE
            WHEN f.FoldersFrom IS NULL OR s.LastActivityUtc < f.FoldersFrom THEN 'beforeFolders'
            WHEN s.FirstActivityUtc >= f.FoldersThrough                    THEN 'notYetRead'
            WHEN lc.SessionHash IS NULL                                    THEN 'outsideProject'
            WHEN lc.Events * 4 < lc.AllEvents * 3                          THEN 'severalClients'
            ELSE 'client'
        END                                                                AS Attribution,
        COALESCE(lc.ClientsSeen, 0)                                        AS ClientsSeen,
        lc.ClientKey                                                       AS LeadClientKey,
        CASE WHEN lc.GapEvents = lc.Events AND lc.MinGap = lc.MaxGap THEN lc.MinGap END
                                                                           AS ProjectGapNumber,
        COALESCE(t.TaskFolders, 0)                                         AS TaskFolders,
        COALESCE(t.TitleGaps, 0)                                           AS TitleGaps,
        t.TitleGapNumber
    FROM sess s
    LEFT JOIN folders f ON 1 = 1
    LEFT JOIN lead_client lc ON lc.SessionHash = s.SessionHash AND lc.PrincipalKey = s.PrincipalKey
    LEFT JOIN sess_task t ON t.SessionHash = s.SessionHash AND t.PrincipalKey = s.PrincipalKey
)
SELECT
    c.SessionHash,
    c.PrincipalKey,
    c.Credits,
    c.FirstActivityUtc,
    c.LastActivityUtc,
    c.Attribution,
    c.ClientsSeen,
    c.TaskFolders,
    CASE WHEN c.Attribution = 'client' THEN c.LeadClientKey END             AS ClientKey,
    CASE WHEN c.Attribution = 'client' THEN cn.Client END                   AS Client,
    g.GapStatus,
    g.GapNumber,
    CASE WHEN g.GapNumber IS NOT NULL
         THEN CONCAT('GAP', CASE WHEN g.GapNumber < 10 THEN '0' ELSE '' END, g.GapNumber)
    END                                                                     AS Gap
FROM classified c
LEFT JOIN client_name cn ON cn.ClientKey = c.LeadClientKey
CROSS APPLY (
    SELECT
        CASE
            WHEN c.Attribution <> 'client'       THEN NULL
            WHEN c.ProjectGapNumber IS NOT NULL  THEN 'projectName'
            WHEN c.TitleGaps = 1                 THEN 'title'
            WHEN c.TitleGaps > 1                 THEN 'severalGaps'
            WHEN c.TaskFolders > 0               THEN 'noGapInTitle'
            ELSE 'noFile'
        END AS GapStatus,
        CASE
            WHEN c.Attribution <> 'client'       THEN NULL
            WHEN c.ProjectGapNumber IS NOT NULL  THEN c.ProjectGapNumber
            WHEN c.TitleGaps = 1                 THEN c.TitleGapNumber
        END AS GapNumber
) g;
GO

-- ---------------------------------------------------------------------------------------------
-- Each session's credits per calendar month, quarter and year, with its attribution. Not a KPI.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_CoworkSessionPeriod AS
SELECT
    p.PeriodKind,
    p.PeriodStart,
    p.PeriodEnd,
    a.SessionHash,
    a.PrincipalKey,
    a.Attribution,
    a.ClientKey,
    a.Client,
    a.GapStatus,
    a.GapNumber,
    a.Gap,
    a.FirstActivityUtc,
    a.LastActivityUtc,
    SUM(s.Credits) AS Credits
FROM panel.FactCopilotCreditSession s
JOIN panel.DimDate d ON d.DateKey = s.DateKey
JOIN panel.vw_CoworkSessionAttribution a
  ON a.SessionHash = s.SessionHash AND a.PrincipalKey = s.PrincipalKey
CROSS APPLY (VALUES
    ('month',   DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1),
                EOMONTH(d.[Date])),
    ('quarter', DATEFROMPARTS(YEAR(d.[Date]), (DATEPART(quarter, d.[Date]) - 1) * 3 + 1, 1),
                EOMONTH(DATEFROMPARTS(YEAR(d.[Date]), DATEPART(quarter, d.[Date]) * 3, 1))),
    ('year',    DATEFROMPARTS(YEAR(d.[Date]), 1, 1),
                DATEFROMPARTS(YEAR(d.[Date]), 12, 31))
) p (PeriodKind, PeriodStart, PeriodEnd)
WHERE s.Grain = 'principal'
GROUP BY
    p.PeriodKind, p.PeriodStart, p.PeriodEnd,
    a.SessionHash, a.PrincipalKey, a.Attribution, a.ClientKey, a.Client,
    a.GapStatus, a.GapNumber, a.Gap, a.FirstActivityUtc, a.LastActivityUtc;
GO

-- ---------------------------------------------------------------------------------------------
-- Per period, from all of the period's Copilot Credits down to the part that reached a client and
-- a GAP, with what fell out at each step and why. One row per period.
--
-- The top is every credit the Cost Management API reports per person (the panel's usual total).
-- Sessions hold almost all of it; the rest is `NoSessionCredits`, worked out per person and day
-- only on days both are loaded, so a day the per-day collector has not reached yet is not read
-- as credits outside any session.
--
-- `PeopleInProjects` of `PeopleReadable`: people who worked in a project at least once in the
-- period, of the people whose sessions could be read against folders at all.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkAttribution AS
WITH sess_day AS (
    SELECT s.PrincipalKey, s.DateKey, SUM(s.Credits) AS Credits
    FROM panel.FactCopilotCreditSession s
    WHERE s.Grain = 'principal'
    GROUP BY s.PrincipalKey, s.DateKey
),
no_session AS (
    SELECT
        c.PrincipalKey, d.[Date],
        CASE WHEN c.Credits > COALESCE(sd.Credits, 0) THEN c.Credits - COALESCE(sd.Credits, 0)
             ELSE 0 END AS Credits
    FROM panel.FactCopilotCreditDay c
    JOIN panel.DimDate d ON d.DateKey = c.DateKey
    LEFT JOIN sess_day sd ON sd.PrincipalKey = c.PrincipalKey AND sd.DateKey = c.DateKey
    WHERE c.Grain = 'principal'
),
no_session_period AS (
    SELECT p.PeriodKind, p.PeriodStart, p.PeriodEnd, SUM(n.Credits) AS NoSessionCredits
    FROM no_session n
    CROSS APPLY (VALUES
        ('month',   DATEFROMPARTS(YEAR(n.[Date]), MONTH(n.[Date]), 1), EOMONTH(n.[Date])),
        ('quarter', DATEFROMPARTS(YEAR(n.[Date]), (DATEPART(quarter, n.[Date]) - 1) * 3 + 1, 1),
                    EOMONTH(DATEFROMPARTS(YEAR(n.[Date]), DATEPART(quarter, n.[Date]) * 3, 1))),
        ('year',    DATEFROMPARTS(YEAR(n.[Date]), 1, 1), DATEFROMPARTS(YEAR(n.[Date]), 12, 31))
    ) p (PeriodKind, PeriodStart, PeriodEnd)
    GROUP BY p.PeriodKind, p.PeriodStart, p.PeriodEnd
),
s AS (
    SELECT
        sp.PeriodKind, sp.PeriodStart, sp.PeriodEnd,
        SUM(sp.Credits)                                                                AS SessionCredits,
        SUM(CASE WHEN sp.Attribution = 'beforeFolders'  THEN sp.Credits ELSE 0 END)    AS BeforeFoldersCredits,
        SUM(CASE WHEN sp.Attribution = 'notYetRead'     THEN sp.Credits ELSE 0 END)    AS NotYetReadCredits,
        SUM(CASE WHEN sp.Attribution = 'outsideProject' THEN sp.Credits ELSE 0 END)    AS OutsideProjectCredits,
        SUM(CASE WHEN sp.Attribution = 'severalClients' THEN sp.Credits ELSE 0 END)    AS SeveralClientsCredits,
        SUM(CASE WHEN sp.Attribution = 'client'         THEN sp.Credits ELSE 0 END)    AS ClientCredits,
        SUM(CASE WHEN sp.GapNumber IS NOT NULL          THEN sp.Credits ELSE 0 END)    AS GapCredits,
        SUM(CASE WHEN sp.GapStatus = 'noFile'           THEN sp.Credits ELSE 0 END)    AS NoFileCredits,
        SUM(CASE WHEN sp.GapStatus = 'noGapInTitle'     THEN sp.Credits ELSE 0 END)    AS NoGapInTitleCredits,
        SUM(CASE WHEN sp.GapStatus = 'severalGaps'      THEN sp.Credits ELSE 0 END)    AS SeveralGapsCredits,
        COUNT(DISTINCT sp.SessionHash)                                                 AS Conversations,
        COUNT(DISTINCT CASE WHEN sp.Attribution IN ('client', 'severalClients')
                            THEN sp.SessionHash END)                                   AS ConversationsInProject,
        COUNT(DISTINCT sp.PrincipalKey)                                                AS PeopleWithSessions,
        COUNT(DISTINCT CASE WHEN sp.Attribution NOT IN ('beforeFolders', 'notYetRead')
                            THEN sp.PrincipalKey END)                                  AS PeopleReadable,
        COUNT(DISTINCT CASE WHEN sp.Attribution IN ('client', 'severalClients')
                            THEN sp.PrincipalKey END)                                  AS PeopleInProjects,
        COUNT(DISTINCT sp.ClientKey)                                                   AS Clients,
        COUNT(DISTINCT CASE WHEN sp.GapNumber IS NOT NULL
                            THEN CONCAT(sp.ClientKey, N'|', sp.GapNumber) END)         AS ClientGaps
    FROM panel.vw_CoworkSessionPeriod sp
    GROUP BY sp.PeriodKind, sp.PeriodStart, sp.PeriodEnd
),
folders AS (
    SELECT CAST(MIN(e.EventUtc) AS date) AS FoldersFrom FROM panel.FactCoworkFolderEvent e
),
joined AS (
    SELECT
        s.*,
        COALESCE(n.NoSessionCredits, 0)                       AS NoSessionCredits,
        s.SessionCredits + COALESCE(n.NoSessionCredits, 0)    AS TotalCredits,
        s.ClientCredits + s.SeveralClientsCredits             AS InProjectCredits
    FROM s
    LEFT JOIN no_session_period n
      ON n.PeriodKind = s.PeriodKind AND n.PeriodStart = s.PeriodStart
)
SELECT
    j.PeriodKind,
    j.PeriodStart,
    j.PeriodEnd,
    CAST(CASE WHEN j.PeriodEnd >= CAST(SYSUTCDATETIME() AS date) THEN 1 ELSE 0 END AS bit) AS IsPartial,
    f.FoldersFrom,
    CAST(j.TotalCredits AS decimal(18, 0))                                       AS TotalCredits,
    CAST(j.NoSessionCredits AS decimal(18, 0))                                   AS NoSessionCredits,
    CAST(j.SessionCredits AS decimal(18, 0))                                     AS SessionCredits,
    CAST(j.BeforeFoldersCredits AS decimal(18, 0))                               AS BeforeFoldersCredits,
    CAST(j.NotYetReadCredits AS decimal(18, 0))                                  AS NotYetReadCredits,
    CAST(j.OutsideProjectCredits AS decimal(18, 0))                              AS OutsideProjectCredits,
    CAST(j.InProjectCredits AS decimal(18, 0))                                   AS InProjectCredits,
    CAST(j.SeveralClientsCredits AS decimal(18, 0))                              AS SeveralClientsCredits,
    CAST(j.ClientCredits AS decimal(18, 0))                                      AS ClientCredits,
    CAST(j.NoFileCredits AS decimal(18, 0))                                      AS NoFileCredits,
    CAST(j.NoGapInTitleCredits AS decimal(18, 0))                                AS NoGapInTitleCredits,
    CAST(j.SeveralGapsCredits AS decimal(18, 0))                                 AS SeveralGapsCredits,
    CAST(j.GapCredits AS decimal(18, 0))                                         AS GapCredits,
    -- Everything that did not reach a client: no session, unreadable, outside, several clients.
    CAST(j.TotalCredits - j.ClientCredits AS decimal(18, 0))                     AS UnassignedCredits,
    CAST(j.SessionCredits * 100.0 / NULLIF(j.TotalCredits, 0) AS decimal(9, 1))  AS PctInSession,
    CAST(j.InProjectCredits * 100.0 / NULLIF(j.TotalCredits, 0) AS decimal(9, 1)) AS PctInProject,
    CAST(j.ClientCredits * 100.0 / NULLIF(j.TotalCredits, 0) AS decimal(9, 1))   AS PctClient,
    CAST(j.GapCredits * 100.0 / NULLIF(j.TotalCredits, 0) AS decimal(9, 1))      AS PctGap,
    j.Conversations,
    j.ConversationsInProject,
    j.PeopleWithSessions,
    j.PeopleReadable,
    j.PeopleInProjects,
    j.PeopleReadable - j.PeopleInProjects                                        AS PeopleOutsideProjects,
    CAST(j.PeopleInProjects * 100.0 / NULLIF(j.PeopleReadable, 0) AS decimal(9, 1)) AS PctPeopleInProjects,
    j.Clients,
    j.ClientGaps,
    CAST(j.TotalCredits * r.EurPerCredit AS decimal(18, 2))                      AS TotalCostEur,
    CASE WHEN r.EurPerCredit IS NULL THEN 'unpriced' ELSE 'computed' END         AS AmountSource
FROM joined j
CROSS JOIN folders f
OUTER APPLY (
    SELECT TOP 1 ur.RatePerUnit * fx.EurPer1 AS EurPerCredit
    FROM panel.DimUnitRate ur
    CROSS APPLY (SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
                 WHERE x.Currency = ur.Currency AND x.ValidFrom <= j.PeriodStart
                 ORDER BY x.ValidFrom DESC) fx
    WHERE ur.SurfaceKey = 2 AND ur.Unit = 'copilot_credit' AND ur.ValidFrom <= j.PeriodStart
    ORDER BY ur.ValidFrom DESC
) r;
GO

-- ---------------------------------------------------------------------------------------------
-- Per period and client: credits, people, conversations, GAPs, and how much stayed without one.
-- Client names are the projects' names without a trailing GAP; a total by client is an aggregate
-- (docs/privacy.md). People here are a count, never a name.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkClients AS
WITH c AS (
    SELECT
        sp.PeriodKind, sp.PeriodStart, sp.PeriodEnd, sp.ClientKey,
        MAX(sp.Client)                                                          AS Client,
        SUM(sp.Credits)                                                         AS Credits,
        SUM(CASE WHEN sp.GapNumber IS NULL THEN sp.Credits ELSE 0 END)          AS NoGapCredits,
        COUNT(DISTINCT sp.PrincipalKey)                                         AS People,
        COUNT(DISTINCT sp.SessionHash)                                          AS Conversations,
        COUNT(DISTINCT sp.GapNumber)                                            AS Gaps,
        MAX(sp.LastActivityUtc)                                                 AS LastActivityUtc
    FROM panel.vw_CoworkSessionPeriod sp
    WHERE sp.Attribution = 'client'
    GROUP BY sp.PeriodKind, sp.PeriodStart, sp.PeriodEnd, sp.ClientKey
),
person_gaps AS (
    SELECT sp.PeriodKind, sp.PeriodStart, sp.ClientKey, sp.PrincipalKey
    FROM panel.vw_CoworkSessionPeriod sp
    WHERE sp.Attribution = 'client' AND sp.GapNumber IS NOT NULL
    GROUP BY sp.PeriodKind, sp.PeriodStart, sp.ClientKey, sp.PrincipalKey
    HAVING COUNT(DISTINCT sp.GapNumber) > 1
),
top_gap AS (
    SELECT *
    FROM (
        SELECT
            sp.PeriodKind, sp.PeriodStart, sp.ClientKey, MAX(sp.Gap) AS Gap, SUM(sp.Credits) AS Credits,
            ROW_NUMBER() OVER (PARTITION BY sp.PeriodKind, sp.PeriodStart, sp.ClientKey
                               ORDER BY SUM(sp.Credits) DESC, sp.GapNumber) AS rn
        FROM panel.vw_CoworkSessionPeriod sp
        WHERE sp.Attribution = 'client' AND sp.GapNumber IS NOT NULL
        GROUP BY sp.PeriodKind, sp.PeriodStart, sp.ClientKey, sp.GapNumber
    ) r
    WHERE r.rn = 1
),
period_total AS (
    SELECT sp.PeriodKind, sp.PeriodStart, SUM(sp.Credits) AS SessionCredits
    FROM panel.vw_CoworkSessionPeriod sp
    GROUP BY sp.PeriodKind, sp.PeriodStart
)
SELECT
    c.PeriodKind,
    c.PeriodStart,
    c.PeriodEnd,
    CAST(CASE WHEN c.PeriodEnd >= CAST(SYSUTCDATETIME() AS date) THEN 1 ELSE 0 END AS bit) AS IsPartial,
    c.ClientKey,
    c.Client,
    CAST(c.Credits AS decimal(18, 0))                                               AS Credits,
    CAST(c.Credits * 100.0 / NULLIF(pt.SessionCredits, 0) AS decimal(9, 1))         AS PctOfSessionCredits,
    CAST(c.NoGapCredits AS decimal(18, 0))                                          AS NoGapCredits,
    c.People,
    (SELECT COUNT(*) FROM person_gaps pg
     WHERE pg.PeriodKind = c.PeriodKind AND pg.PeriodStart = c.PeriodStart
       AND pg.ClientKey = c.ClientKey)                                              AS PeopleInSeveralGaps,
    c.Conversations,
    CAST(c.Credits / NULLIF(c.Conversations, 0) AS decimal(18, 0))                  AS CreditsPerConversation,
    c.Gaps,
    tg.Gap                                                                          AS TopGap,
    CAST(tg.Credits * 100.0 / NULLIF(c.Credits, 0) AS decimal(9, 1))                AS TopGapPct,
    c.LastActivityUtc,
    CAST(c.Credits * r.EurPerCredit AS decimal(18, 2))                              AS CostEur,
    CASE WHEN r.EurPerCredit IS NULL THEN 'unpriced' ELSE 'computed' END            AS AmountSource
FROM c
JOIN period_total pt ON pt.PeriodKind = c.PeriodKind AND pt.PeriodStart = c.PeriodStart
LEFT JOIN top_gap tg
  ON tg.PeriodKind = c.PeriodKind AND tg.PeriodStart = c.PeriodStart AND tg.ClientKey = c.ClientKey
OUTER APPLY (
    SELECT TOP 1 ur.RatePerUnit * fx.EurPer1 AS EurPerCredit
    FROM panel.DimUnitRate ur
    CROSS APPLY (SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
                 WHERE x.Currency = ur.Currency AND x.ValidFrom <= c.PeriodStart
                 ORDER BY x.ValidFrom DESC) fx
    WHERE ur.SurfaceKey = 2 AND ur.Unit = 'copilot_credit' AND ur.ValidFrom <= c.PeriodStart
    ORDER BY ur.ValidFrom DESC
) r;
GO

-- ---------------------------------------------------------------------------------------------
-- Per period, client and GAP. `GapNumber` NULL is the client's conversations with no GAP, one
-- row whatever the reason; the attribution funnel and the people lists say which reason.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkClientGaps AS
WITH g AS (
    SELECT
        sp.PeriodKind, sp.PeriodStart, sp.PeriodEnd, sp.ClientKey, sp.GapNumber,
        MAX(sp.Client)                    AS Client,
        MAX(sp.Gap)                       AS Gap,
        SUM(sp.Credits)                   AS Credits,
        COUNT(DISTINCT sp.PrincipalKey)   AS People,
        COUNT(DISTINCT sp.SessionHash)    AS Conversations,
        MAX(sp.LastActivityUtc)           AS LastActivityUtc
    FROM panel.vw_CoworkSessionPeriod sp
    WHERE sp.Attribution = 'client'
    GROUP BY sp.PeriodKind, sp.PeriodStart, sp.PeriodEnd, sp.ClientKey, sp.GapNumber
)
SELECT
    g.PeriodKind,
    g.PeriodStart,
    g.PeriodEnd,
    CAST(CASE WHEN g.PeriodEnd >= CAST(SYSUTCDATETIME() AS date) THEN 1 ELSE 0 END AS bit) AS IsPartial,
    g.ClientKey,
    g.Client,
    g.GapNumber,
    g.Gap,
    CAST(g.Credits AS decimal(18, 0))                                            AS Credits,
    CAST(g.Credits * 100.0
         / NULLIF(SUM(g.Credits) OVER (PARTITION BY g.PeriodKind, g.PeriodStart, g.ClientKey), 0)
         AS decimal(9, 1))                                                       AS PctOfClient,
    g.People,
    g.Conversations,
    CAST(g.Credits / NULLIF(g.Conversations, 0) AS decimal(18, 0))               AS CreditsPerConversation,
    g.LastActivityUtc
FROM g;
GO

-- ---------------------------------------------------------------------------------------------
-- Credits per week (Monday to Sunday) by client and GAP, for the weekly charts of a client. Weeks
-- before Cowork's first file operation are left out: nothing in them can have a client.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkClientGapWeekly AS
SELECT
    w.WeekStart,
    a.ClientKey,
    MAX(a.Client)                          AS Client,
    a.GapNumber,
    MAX(a.Gap)                             AS Gap,
    CAST(SUM(s.Credits) AS decimal(18, 0)) AS Credits,
    COUNT(DISTINCT s.SessionHash)          AS Conversations
FROM panel.FactCopilotCreditSession s
JOIN panel.DimDate d ON d.DateKey = s.DateKey
JOIN panel.vw_CoworkSessionAttribution a
  ON a.SessionHash = s.SessionHash AND a.PrincipalKey = s.PrincipalKey
-- 1900-01-01 was a Monday, so this is the Monday of the week whatever DATEFIRST says.
CROSS APPLY (SELECT DATEADD(day, (DATEDIFF(day, '19000101', d.[Date]) / 7) * 7,
                            CAST('19000101' AS date)) AS WeekStart) w
WHERE s.Grain = 'principal' AND a.Attribution = 'client'
GROUP BY w.WeekStart, a.ClientKey, a.GapNumber;
GO

-- ---------------------------------------------------------------------------------------------
-- Per week: how much of Cowork's work happens inside a project, by conversations and by credits.
-- The adoption of the convention, week by week, from the week of Cowork's first file operation.
-- `IsPartial` marks a week the session collector has not loaded to its end.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkProjectWeekly AS
WITH sessions_through AS (
    SELECT TRY_CAST(s.WatermarkValue AS datetime2(0)) AS SessionsThrough
    FROM panel.CollectorState s
    WHERE s.Collector = 'm365-copilot-sessions'
),
first_week AS (
    SELECT DATEADD(day, (DATEDIFF(day, '19000101', MIN(e.EventUtc)) / 7) * 7,
                   CAST('19000101' AS date)) AS FirstWeek
    FROM panel.FactCoworkFolderEvent e
),
wk AS (
    SELECT
        w.WeekStart,
        s.SessionHash,
        a.Attribution,
        s.Credits
    FROM panel.FactCopilotCreditSession s
    JOIN panel.DimDate d ON d.DateKey = s.DateKey
    JOIN panel.vw_CoworkSessionAttribution a
      ON a.SessionHash = s.SessionHash AND a.PrincipalKey = s.PrincipalKey
    CROSS APPLY (SELECT DATEADD(day, (DATEDIFF(day, '19000101', d.[Date]) / 7) * 7,
                                CAST('19000101' AS date)) AS WeekStart) w
    CROSS JOIN first_week st
    WHERE s.Grain = 'principal' AND w.WeekStart >= st.FirstWeek
)
SELECT
    wk.WeekStart,
    CAST(CASE WHEN t.SessionsThrough IS NULL
               OR DATEADD(day, 7, CAST(wk.WeekStart AS datetime2(0))) > t.SessionsThrough
              THEN 1 ELSE 0 END AS bit)                                          AS IsPartial,
    COUNT(DISTINCT wk.SessionHash)                                               AS Conversations,
    COUNT(DISTINCT CASE WHEN wk.Attribution IN ('client', 'severalClients')
                        THEN wk.SessionHash END)                                 AS ConversationsInProject,
    CAST(COUNT(DISTINCT CASE WHEN wk.Attribution IN ('client', 'severalClients')
                             THEN wk.SessionHash END) * 100.0
         / NULLIF(COUNT(DISTINCT wk.SessionHash), 0) AS decimal(9, 1))           AS PctConversationsInProject,
    CAST(SUM(wk.Credits) AS decimal(18, 0))                                      AS Credits,
    CAST(SUM(CASE WHEN wk.Attribution IN ('client', 'severalClients')
                  THEN wk.Credits ELSE 0 END) AS decimal(18, 0))                 AS CreditsInProject,
    CAST(SUM(CASE WHEN wk.Attribution IN ('client', 'severalClients')
                  THEN wk.Credits ELSE 0 END) * 100.0
         / NULLIF(SUM(wk.Credits), 0) AS decimal(9, 1))                          AS PctCreditsInProject
FROM wk
LEFT JOIN sessions_through t ON 1 = 1
GROUP BY wk.WeekStart, t.SessionsThrough;
GO

-- ---------------------------------------------------------------------------------------------
-- Per period, client and person: the GAPs they worked on, credits and conversations. Names
-- people, so personal.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkClientPeople AS
WITH pc AS (
    SELECT
        sp.PeriodKind, sp.PeriodStart, sp.ClientKey, sp.PrincipalKey,
        MAX(sp.Client)                                                      AS Client,
        SUM(sp.Credits)                                                     AS Credits,
        SUM(CASE WHEN sp.GapNumber IS NULL THEN sp.Credits ELSE 0 END)      AS NoGapCredits,
        COUNT(DISTINCT sp.SessionHash)                                      AS Conversations,
        MAX(sp.LastActivityUtc)                                             AS LastActivityUtc
    FROM panel.vw_CoworkSessionPeriod sp
    WHERE sp.Attribution = 'client'
    GROUP BY sp.PeriodKind, sp.PeriodStart, sp.ClientKey, sp.PrincipalKey
),
gaps AS (
    SELECT
        x.PeriodKind, x.PeriodStart, x.ClientKey, x.PrincipalKey,
        STRING_AGG(x.Gap, ', ') WITHIN GROUP (ORDER BY x.GapNumber) AS Gaps
    FROM (
        SELECT DISTINCT sp.PeriodKind, sp.PeriodStart, sp.ClientKey, sp.PrincipalKey,
                        sp.GapNumber, sp.Gap
        FROM panel.vw_CoworkSessionPeriod sp
        WHERE sp.Attribution = 'client' AND sp.GapNumber IS NOT NULL
    ) x
    GROUP BY x.PeriodKind, x.PeriodStart, x.ClientKey, x.PrincipalKey
)
SELECT
    pc.PeriodKind,
    pc.PeriodStart,
    pc.ClientKey,
    pc.Client,
    p.PrincipalId,
    COALESCE(NULLIF(p.DisplayName, ''), p.Upn, p.PrincipalId) AS PersonName,
    g.Gaps,
    CAST(pc.Credits AS decimal(18, 0))                        AS Credits,
    CAST(pc.NoGapCredits AS decimal(18, 0))                   AS NoGapCredits,
    pc.Conversations,
    pc.LastActivityUtc
FROM pc
JOIN panel.DimPrincipal p ON p.PrincipalKey = pc.PrincipalKey
LEFT JOIN gaps g
  ON g.PeriodKind = pc.PeriodKind AND g.PeriodStart = pc.PeriodStart
 AND g.ClientKey = pc.ClientKey AND g.PrincipalKey = pc.PrincipalKey;
GO

-- ---------------------------------------------------------------------------------------------
-- Per period and conversation: who, where it was attributed, its GAP or why it has none, when it
-- ran, and its credits in the period and in all. The conversation is its session hash; nothing
-- of its title is kept but the GAP. Names people, so personal.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkConversations AS
SELECT
    sp.PeriodKind,
    sp.PeriodStart,
    sp.SessionHash,
    p.PrincipalId,
    COALESCE(NULLIF(p.DisplayName, ''), p.Upn, p.PrincipalId) AS PersonName,
    sp.Attribution,
    sp.ClientKey,
    sp.Client,
    sp.GapStatus,
    sp.Gap,
    sp.FirstActivityUtc,
    sp.LastActivityUtc,
    CAST(sp.Credits AS decimal(18, 0))                        AS Credits,
    CAST(a.Credits AS decimal(18, 0))                         AS CreditsAllTime
FROM panel.vw_CoworkSessionPeriod sp
JOIN panel.vw_CoworkSessionAttribution a
  ON a.SessionHash = sp.SessionHash AND a.PrincipalKey = sp.PrincipalKey
JOIN panel.DimPrincipal p ON p.PrincipalKey = sp.PrincipalKey;
GO

-- ---------------------------------------------------------------------------------------------
-- Per period and person: how much of their Cowork work reached a client and a GAP, how much did
-- not, and the main reason — so whoever helps people adopt the convention knows where to start.
-- `ToImproveCredits` is everything short of a client and a GAP. Names people, so personal.
--
--   MainReason  outsideProject | severalClients | noFile | noGapInTitle | severalGaps
--               (beforeFolders and notYetRead are nobody's to fix and are not counted here)
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_CoworkAttributionPeople AS
WITH r AS (
    SELECT
        sp.PeriodKind, sp.PeriodStart, sp.PrincipalKey,
        CASE WHEN sp.Attribution = 'client' THEN sp.GapStatus ELSE sp.Attribution END AS Reason,
        SUM(sp.Credits) AS Credits
    FROM panel.vw_CoworkSessionPeriod sp
    WHERE sp.Attribution NOT IN ('beforeFolders', 'notYetRead')
    GROUP BY sp.PeriodKind, sp.PeriodStart, sp.PrincipalKey,
             CASE WHEN sp.Attribution = 'client' THEN sp.GapStatus ELSE sp.Attribution END
),
person AS (
    SELECT
        r.PeriodKind, r.PeriodStart, r.PrincipalKey,
        SUM(r.Credits)                                                                AS Credits,
        SUM(CASE WHEN r.Reason IN ('projectName', 'title') THEN r.Credits ELSE 0 END) AS GapCredits,
        SUM(CASE WHEN r.Reason IN ('outsideProject', 'severalClients')
                 THEN r.Credits ELSE 0 END)                                           AS UnassignedCredits,
        SUM(CASE WHEN r.Reason IN ('noFile', 'noGapInTitle', 'severalGaps')
                 THEN r.Credits ELSE 0 END)                                           AS NoGapCredits
    FROM r
    GROUP BY r.PeriodKind, r.PeriodStart, r.PrincipalKey
),
main AS (
    SELECT *
    FROM (
        SELECT r.PeriodKind, r.PeriodStart, r.PrincipalKey, r.Reason,
               ROW_NUMBER() OVER (PARTITION BY r.PeriodKind, r.PeriodStart, r.PrincipalKey
                                  ORDER BY r.Credits DESC, r.Reason) AS rn
        FROM r
        WHERE r.Reason NOT IN ('projectName', 'title')
    ) x
    WHERE x.rn = 1
)
SELECT
    ps.PeriodKind,
    ps.PeriodStart,
    p.PrincipalId,
    COALESCE(NULLIF(p.DisplayName, ''), p.Upn, p.PrincipalId)                      AS PersonName,
    CAST(ps.Credits AS decimal(18, 0))                                             AS Credits,
    CAST(ps.GapCredits AS decimal(18, 0))                                          AS GapCredits,
    CAST(ps.UnassignedCredits AS decimal(18, 0))                                   AS UnassignedCredits,
    CAST(ps.NoGapCredits AS decimal(18, 0))                                        AS NoGapCredits,
    CAST(ps.UnassignedCredits + ps.NoGapCredits AS decimal(18, 0))                 AS ToImproveCredits,
    CAST((ps.UnassignedCredits + ps.NoGapCredits) * 100.0 / NULLIF(ps.Credits, 0)
         AS decimal(9, 1))                                                         AS PctToImprove,
    m.Reason                                                                       AS MainReason
FROM person ps
JOIN panel.DimPrincipal p ON p.PrincipalKey = ps.PrincipalKey
LEFT JOIN main m
  ON m.PeriodKind = ps.PeriodKind AND m.PeriodStart = ps.PeriodStart
 AND m.PrincipalKey = ps.PrincipalKey;
GO
