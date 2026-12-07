-- 0017_copilot_audit — Copilot interactions from the Purview audit log, and the searches behind them.
--
-- The audit log is the only API that reports Copilot use per person per day, and the only source
-- of any kind for Cowork. A search there is asynchronous and slow — measured at 2½ to 3 hours on
-- this tenant, with a 7-day search finishing after a 180-day one — so the collector cannot wait
-- for it. One run starts a search; a later run harvests it. `panel.AuditQuery` is what lets the
-- second run find what the first one started.
--
-- Facts are one row per person, day, app and conversation thread. Interactions and prompts sum
-- over it; tasks are distinct `ThreadHash` values; active days are distinct dates. Nothing about
-- what was asked or what was read is kept: the files and sites in a record's AccessedResources,
-- message ids and client addresses stop at the parser.

IF OBJECT_ID('panel.AuditQuery') IS NULL
CREATE TABLE panel.AuditQuery (
    QueryId        varchar(64)    NOT NULL CONSTRAINT PK_AuditQuery PRIMARY KEY,
    Collector      varchar(40)    NOT NULL,
    -- The window searched, as sent to Purview. UTC, end exclusive.
    WindowStartUtc datetime2(0)   NOT NULL,
    WindowEndUtc   datetime2(0)   NOT NULL,
    -- Purview's status as last seen: notStarted, running, succeeded, failed, cancelled — plus
    -- `harvested` once its records are loaded, and `abandoned` when it ran too long to trust.
    Status         varchar(16)    NOT NULL,
    CreatedUtc     datetime2(0)   NOT NULL CONSTRAINT DF_AuditQuery_Created DEFAULT SYSUTCDATETIME(),
    LastPolledUtc  datetime2(0)   NULL,
    HarvestedUtc   datetime2(0)   NULL,
    Records        int            NULL,
    LastError      nvarchar(2000) NULL,
    CONSTRAINT CK_AuditQuery_Window CHECK (WindowEndUtc > WindowStartUtc)
);
GO

IF OBJECT_ID('panel.FactCopilotInteraction') IS NULL
CREATE TABLE panel.FactCopilotInteraction (
    RowKey        char(64)      NOT NULL PRIMARY KEY,
    DateKey       int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey    tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey  int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain         varchar(12)   NOT NULL,
    -- Where the interaction happened as Purview names it: `cowork`, `Word`, `Outlook`, `Office`
    -- (Copilot Chat on the web), `Copilot Studio`… Never folded: Teams arrives both as `Teams`
    -- and `Microsoft Teams`, and merging them belongs in a view where it can be seen.
    AppHost       nvarchar(64)  NOT NULL,
    -- Which Copilot or agent answered, e.g. `Copilot.M365Copilot.CoworkChat` or
    -- `Copilot.Studio.<environment>-<agent>`. Notebook identities, which embed a document path,
    -- are stored as `Notebook`.
    AppIdentity   nvarchar(200) NULL,
    AgentName     nvarchar(200) NULL,
    -- SHA-256 of the conversation thread id. Groups rows into tasks; leads nowhere on its own.
    ThreadHash    char(64)      NOT NULL,
    Interactions  int           NOT NULL,
    Prompts       int           NOT NULL,
    -- `Premium` (full Microsoft 365 Copilot) or `Starter` (Copilot Chat), where Purview says.
    LicenseType   varchar(16)   NULL,
    Collector     varchar(40)   NOT NULL,
    LoadedUtc     datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactCopilotInteraction_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactCopilotInteraction_Counts CHECK (Interactions > 0 AND Prompts >= 0)
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_FactCopilotInteraction_Host')
CREATE INDEX IX_FactCopilotInteraction_Host
    ON panel.FactCopilotInteraction (AppHost, DateKey)
    INCLUDE (PrincipalKey, ThreadHash, Interactions, Prompts);
GO

-- Cowork's tool calls per person per day. Tool names are the agent's own (`Bash`, `Read`,
-- `mcp__m365_search__SearchM365`…), never arguments.
IF OBJECT_ID('panel.FactCopilotTool') IS NULL
CREATE TABLE panel.FactCopilotTool (
    RowKey        char(64)      NOT NULL PRIMARY KEY,
    DateKey       int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey    tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey  int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain         varchar(12)   NOT NULL,
    AppHost       nvarchar(64)  NOT NULL,
    Tool          nvarchar(200) NOT NULL,
    Calls         int           NOT NULL,
    Collector     varchar(40)   NOT NULL,
    LoadedUtc     datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactCopilotTool_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactCopilotTool_Calls CHECK (Calls > 0)
);
GO
