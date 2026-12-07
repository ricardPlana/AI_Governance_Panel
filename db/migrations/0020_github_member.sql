-- 0020_github_member — who holds a GitHub Enterprise Cloud seat, one snapshot per day.
--
-- Enterprise Cloud is billed per member, and it can cost more than Copilot does. Billing only says how many seats
-- were paid for, never whose they are, so a person who lost their Copilot seat — or never had one
-- — keeps an Enterprise seat nobody looks at.
--
-- The organization member list is that "whose". It is a snapshot with no history behind it, like
-- the Copilot seats endpoint, so every run stores the day's list and history is what accumulates.
--
-- A separate table rather than more rows in `FactLicense`: every view reading `FactLicense` for
-- the GitHub surface counts Copilot seats, and Enterprise rows there would double them.
--
-- The member list is a lower bound on billed seats. An enterprise owner outside every organization
-- also takes a seat, and only the enterprise licence endpoint (`read:enterprise`) lists them —
-- `vw_Kpi_GitHubSeatSummary` reports the difference rather than hiding it.

IF OBJECT_ID('panel.FactGitHubMember') IS NULL
CREATE TABLE panel.FactGitHubMember (
    RowKey        char(64)      NOT NULL PRIMARY KEY,
    DateKey       int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey    tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey  int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain         varchar(12)   NOT NULL,
    -- The organization. One person in two organizations is still one Enterprise seat, unlike
    -- Copilot Business, which bills per organization — so views count distinct people.
    Scope         nvarchar(200) NOT NULL,
    OrgRole       varchar(12)   NOT NULL,
    Collector     varchar(40)   NOT NULL,
    LoadedUtc     datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactGitHubMember_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactGitHubMember_Role CHECK (OrgRole IN ('admin', 'member'))
);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactGitHubMember'), 'IX_FactGitHubMember_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactGitHubMember_Scan ON panel.FactGitHubMember (DateKey) INCLUDE (PrincipalKey, OrgRole);
GO
