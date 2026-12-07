-- 0023_cowork_folder_event — which Cowork project and which conversation a person's credits belong to.
--
-- The credit sessions (0022) say how much each Cowork conversation cost and nothing about what it
-- was. Cowork itself says the rest, in where it writes (probed live 2026-12-03 to 2026-12-07):
--
--   * a **project** is a folder in its owner's OneDrive, `…/Cowork/Projects/<name>-<8 hex>/`, and
--     Cowork reads and writes a `memory.md` there while a conversation of that project works;
--   * a conversation that takes or produces a file gets a **task** folder,
--     `…/Cowork/Tasks/<title>-<date>/`, named from its title;
--   * every conversation keeps its own state under `…/cowork/sessions/<id>/`, and that `<id>` is
--     the session id the Cost Management API reports credits for.
--
-- The Purview audit log records each of those file operations with the person, the moment and the
-- path. A project or task event and a session write by the same person seconds apart are the same
-- conversation at work — that is the link, there is no id shared between them. So each row here
-- is one project or task event, carrying the session whose write was nearest in time. The session
-- writes themselves are three quarters of the records and are not stored: they are only the clock
-- the other events are read against.
--
-- What a row keeps of a name:
--
--   * **Project**: the name as its owner typed it. Projects are how the organisation groups
--     Cowork work — one per client — so the name is the point. Per-person routes that show it are
--     `Panel.Admin` only (docs/privacy.md). `Client` is the same name without a trailing
--     `GAP<n>`, for projects named `<client> - GAP<n>`.
--   * **Task**: only a `GAP<n>` found in the title. A title is a summary of what the person
--     asked, so the rest of it is dropped in the parser and never reaches this table; a task is
--     otherwise a hash.
--
-- File names are not kept — `Target` says whether the event touched the folder, a project's
-- memory file or some other file — and no file is ever opened.

IF OBJECT_ID('panel.FactCoworkFolderEvent') IS NULL
CREATE TABLE panel.FactCoworkFolderEvent (
    RowKey           char(64)      NOT NULL PRIMARY KEY,
    DateKey          int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey       tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey     int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain            varchar(12)   NOT NULL,
    EventUtc         datetime2(0)  NOT NULL,
    Kind             varchar(8)    NOT NULL,
    -- SHA-256 of the owner and the folder. One project or one task, whatever it is called.
    FolderHash       char(64)      NOT NULL,
    -- Project rows only. The name as typed; the client (the name without a trailing GAP) as
    -- typed and in the form two spellings share (`cliente1`).
    Project          nvarchar(200) NULL,
    Client           nvarchar(100) NULL,
    ClientKey        nvarchar(100) NULL,
    -- `GAP01` and the number on its own, when the project's name or the task's title has one.
    Gap              varchar(12)   NULL,
    GapNumber        int           NULL,
    -- The audit operation: FolderCreated, FileUploaded, FileDownloaded, FileModified…
    Operation        varchar(40)   NOT NULL,
    Target           varchar(8)    NOT NULL,
    -- The session (as 0022 hashes it) whose own write by this person was nearest in time, and how
    -- many seconds away. NULL when there was none within five minutes. How near is near enough
    -- is for the views to say.
    SessionHash      char(64)      NULL,
    SessionDistanceS int           NULL,
    Collector        varchar(40)   NOT NULL,
    LoadedUtc        datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactCoworkFolderEvent_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactCoworkFolderEvent_Kind CHECK (Kind IN ('project', 'task')),
    CONSTRAINT CK_FactCoworkFolderEvent_Target CHECK (Target IN ('folder', 'memory', 'file')),
    -- A project is named in full; a task is never named.
    CONSTRAINT CK_FactCoworkFolderEvent_Name CHECK (
        (Kind = 'project' AND Project IS NOT NULL AND Client IS NOT NULL AND ClientKey IS NOT NULL)
        OR (Kind = 'task' AND Project IS NULL AND Client IS NULL AND ClientKey IS NULL)
    ),
    CONSTRAINT CK_FactCoworkFolderEvent_Gap CHECK (
        (Gap IS NULL AND GapNumber IS NULL) OR (Gap IS NOT NULL AND GapNumber IS NOT NULL)
    ),
    CONSTRAINT CK_FactCoworkFolderEvent_Session CHECK (
        (SessionHash IS NULL AND SessionDistanceS IS NULL)
        OR (SessionHash IS NOT NULL AND SessionDistanceS >= 0)
    )
);
GO

-- The attribution joins a session to its project and task events.
IF INDEXPROPERTY(OBJECT_ID('panel.FactCoworkFolderEvent'), 'IX_FactCoworkFolderEvent_Session', 'IndexID') IS NULL
CREATE INDEX IX_FactCoworkFolderEvent_Session
    ON panel.FactCoworkFolderEvent (SessionHash, Kind)
    INCLUDE (PrincipalKey, FolderHash, Project, Client, ClientKey, Gap, GapNumber, SessionDistanceS, EventUtc);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactCoworkFolderEvent'), 'IX_FactCoworkFolderEvent_Person', 'IndexID') IS NULL
CREATE INDEX IX_FactCoworkFolderEvent_Person
    ON panel.FactCoworkFolderEvent (PrincipalKey, EventUtc)
    INCLUDE (Kind, FolderHash, SessionHash);
GO
