-- Copilot Studio agent activity from the Purview audit log (panel.FactCopilotInteraction).
--
-- Dataverse transcripts only exist in environments the collector can read, and are kept for about
-- 30 days. The audit log has neither limit: every conversation with a Studio agent is recorded,
-- for 180 days, whichever environment the agent lives in. It records use — conversations,
-- interactions, people — and never credits; those come only from Microsoft's billing.
--
-- Purview names a Studio agent in `AppIdentity`, in one of two shapes:
--   Copilot.Studio.<environment id>-<schema name>   an agent living in a Power Platform environment
--   Copilot.Studio.Declarative.T_<id>               a declarative agent for Microsoft 365 Copilot,
--                                                   which belongs to no environment
-- The schema name joins to `DimAgent.SchemaName` (migration 0019) within the same environment.

-- ---------------------------------------------------------------------------------------------
-- One row per audit fact touching a Studio agent, with the agent's environment and schema name
-- parsed out, and the inventory agent it matches where there is one. Not a KPI: the building
-- block for the views below and for agent lifecycle.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_StudioAuditActivity AS
WITH parsed AS (
    SELECT
        f.DateKey,
        f.PrincipalKey,
        f.ThreadHash,
        f.Interactions,
        f.Prompts,
        f.AppIdentity,
        f.AgentName AS AuditAgentName,
        CASE
            WHEN f.AppIdentity LIKE 'Copilot.Studio.Declarative.%' THEN 'declarative'
            WHEN TRY_CONVERT(uniqueidentifier, SUBSTRING(f.AppIdentity, 16, 36)) IS NOT NULL
             AND SUBSTRING(f.AppIdentity, 52, 1) = '-' THEN 'environment'
            ELSE 'other'
        END AS AgentKind
    FROM panel.FactCopilotInteraction f
    WHERE f.AppIdentity LIKE 'Copilot.Studio.%'
)
SELECT
    p.DateKey,
    d.[Date],
    p.PrincipalKey,
    p.ThreadHash,
    p.Interactions,
    p.Prompts,
    p.AppIdentity,
    p.AuditAgentName,
    p.AgentKind,
    CASE WHEN p.AgentKind = 'environment'
         THEN LOWER(SUBSTRING(p.AppIdentity, 16, 36)) END AS EnvironmentId,
    CASE WHEN p.AgentKind = 'environment'
         THEN SUBSTRING(p.AppIdentity, 53, 200) END       AS SchemaName,
    g.AgentKey
FROM parsed p
JOIN panel.DimDate d ON d.DateKey = p.DateKey
OUTER APPLY (
    -- TOP 1: a schema name is unique within an environment in Dataverse; this only guards against
    -- a duplicated inventory row ever multiplying activity.
    SELECT TOP 1 a.AgentKey
    FROM panel.DimAgent a
    WHERE p.AgentKind = 'environment'
      AND a.SurfaceKey = 3
      AND LOWER(a.EnvironmentId) = LOWER(SUBSTRING(p.AppIdentity, 16, 36))
      AND a.SchemaName = SUBSTRING(p.AppIdentity, 53, 200)
    ORDER BY a.AgentKey
) g;
GO

-- ---------------------------------------------------------------------------------------------
-- Per Studio agent seen in the audit log: use in the last 30 days and over the history held, and
-- an **estimate** of this month's credits.
--
-- The estimate splits the tenant's month-to-date Copilot Credits (licensing API) across
-- environment agents in proportion to their interactions this month. It is an apportionment, not
-- a measurement: a generative answer, an action and a flow step cost different credits, so an
-- agent that mostly calls actions is under-estimated. Declarative agents get none — they run on
-- the Microsoft 365 Copilot licence, not on Studio capacity.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_StudioAgentActivity AS
WITH b AS (
    SELECT
        CAST(SYSUTCDATETIME() AS date) AS Today,
        DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1) AS MonthStart
),
per_agent AS (
    SELECT
        s.AppIdentity,
        MAX(s.AgentKind)      AS AgentKind,
        MAX(s.EnvironmentId)  AS EnvironmentId,
        MAX(s.SchemaName)     AS SchemaName,
        MAX(s.AuditAgentName) AS AuditAgentName,
        MAX(s.AgentKey)       AS AgentKey,
        SUM(CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.Interactions ELSE 0 END)
                                                                    AS Interactions30d,
        COUNT(DISTINCT CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.PrincipalKey END)
                                                                    AS People30d,
        COUNT(DISTINCT CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.ThreadHash END)
                                                                    AS Conversations30d,
        SUM(CASE WHEN s.[Date] >= b.MonthStart THEN s.Interactions ELSE 0 END) AS InteractionsMtd,
        SUM(s.Interactions)                                         AS InteractionsTotal,
        COUNT(DISTINCT s.PrincipalKey)                              AS PeopleTotal,
        MIN(s.[Date])                                               AS FirstActivity,
        MAX(s.[Date])                                               AS LastActivity
    FROM panel.vw_StudioAuditActivity s
    CROSS JOIN b
    WHERE s.AgentKind IN ('environment', 'declarative')
    GROUP BY s.AppIdentity
),
month_total AS (
    SELECT SUM(InteractionsMtd) AS EnvInteractionsMtd FROM per_agent WHERE AgentKind = 'environment'
),
capacity AS (
    SELECT TOP 1 ConsumedMtd FROM panel.vw_Kpi_StudioCreditCapacity
)
SELECT
    pa.AppIdentity,
    pa.AgentKind,
    pa.EnvironmentId,
    CASE WHEN pa.AgentKind = 'declarative' THEN NULL ELSE e.DisplayName END AS EnvironmentName,
    CASE
        WHEN pa.AgentKind = 'declarative' THEN 'none'
        ELSE COALESCE(e.AccessStatus, 'unknown')
    END AS EnvironmentAccess,
    COALESCE(g.Name, pa.AuditAgentName, pa.SchemaName, pa.AppIdentity) AS AgentName,
    CAST(CASE WHEN g.AgentKey IS NULL THEN 0 ELSE 1 END AS bit)      AS InInventory,
    pa.Interactions30d,
    pa.People30d,
    pa.Conversations30d,
    pa.InteractionsMtd,
    pa.InteractionsTotal,
    pa.PeopleTotal,
    pa.FirstActivity,
    pa.LastActivity,
    CASE WHEN pa.AgentKind = 'environment' THEN
        CAST(c.ConsumedMtd * pa.InteractionsMtd / NULLIF(mt.EnvInteractionsMtd, 0)
             AS decimal(18, 0))
    END AS EstimatedCreditsMtd
FROM per_agent pa
CROSS JOIN month_total mt
LEFT JOIN capacity c ON 1 = 1
LEFT JOIN panel.DimEnvironment e ON LOWER(e.EnvironmentId) = pa.EnvironmentId
LEFT JOIN panel.DimAgent g ON g.AgentKey = pa.AgentKey;
GO

-- ---------------------------------------------------------------------------------------------
-- Per environment: how much its agents are used, from the audit log, including environments whose
-- Dataverse refuses the collector. Declarative agents, which have no environment, are one row of
-- their own. People are counted per environment, never summed from agents — one person using two
-- agents is one person.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_StudioEnvironmentActivity AS
WITH b AS (
    SELECT CAST(SYSUTCDATETIME() AS date) AS Today
),
per_env AS (
    SELECT
        s.AgentKind,
        s.EnvironmentId,
        COUNT(DISTINCT CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.AppIdentity END)
                                                                    AS AgentsUsed30d,
        SUM(CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.Interactions ELSE 0 END)
                                                                    AS Interactions30d,
        COUNT(DISTINCT CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.PrincipalKey END)
                                                                    AS People30d,
        COUNT(DISTINCT CASE WHEN s.[Date] > DATEADD(day, -30, b.Today) THEN s.ThreadHash END)
                                                                    AS Conversations30d,
        COUNT(DISTINCT s.AppIdentity)                               AS AgentsUsedEver,
        SUM(s.Interactions)                                         AS InteractionsTotal,
        MAX(s.[Date])                                               AS LastActivity
    FROM panel.vw_StudioAuditActivity s
    CROSS JOIN b
    WHERE s.AgentKind IN ('environment', 'declarative')
    GROUP BY s.AgentKind, s.EnvironmentId
),
estimates AS (
    SELECT EnvironmentId, SUM(EstimatedCreditsMtd) AS EstimatedCreditsMtd
    FROM panel.vw_Kpi_StudioAgentActivity
    WHERE AgentKind = 'environment'
    GROUP BY EnvironmentId
)
SELECT
    pe.AgentKind,
    pe.EnvironmentId,
    CASE WHEN pe.AgentKind = 'declarative' THEN NULL ELSE e.DisplayName END AS EnvironmentName,
    e.EnvironmentType,
    CASE
        WHEN pe.AgentKind = 'declarative' THEN 'none'
        ELSE COALESCE(e.AccessStatus, 'unknown')
    END AS EnvironmentAccess,
    pe.AgentsUsed30d,
    pe.Interactions30d,
    pe.People30d,
    pe.Conversations30d,
    pe.AgentsUsedEver,
    pe.InteractionsTotal,
    pe.LastActivity,
    CAST(es.EstimatedCreditsMtd AS decimal(18, 0)) AS EstimatedCreditsMtd
FROM per_env pe
LEFT JOIN panel.DimEnvironment e ON LOWER(e.EnvironmentId) = pe.EnvironmentId
LEFT JOIN estimates es ON es.EnvironmentId = pe.EnvironmentId;
GO
