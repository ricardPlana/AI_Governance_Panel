-- 0015_account_class — tell people apart from rooms, printers and shared mailboxes.
--
-- `vw_Kpi_CopilotCoverage` reports every account active in Microsoft 365 with no Copilot licence.
-- It is a good measure with a bad population: among them sit meeting rooms, printers, scanners
-- and shared mailboxes. Presented as "people who need a licence", that number is
-- both wrong and expensive in the direction of buying more.
--
-- Classification rather than deletion, deliberately. A filtered list that silently shrinks by a
-- third invites exactly the reading this project keeps finding — a better-looking number whose
-- improvement nobody can account for. Every account keeps its row and gains a class and a reason,
-- so the page can say "N active without Copilot, of which M are licensable people" and show its
-- working.
--
-- The rules live in config/account-classes.json and are loaded by `npm run config:sync`, for the
-- same reason budgets and rates are: a KPI view cannot read a JSON file, and computing this in the
-- API layer would put half a measure in SQL and half in TypeScript.
--
-- External B2B guests are NOT classified here. `#EXT#` in the UPN is a Microsoft convention rather
-- than a local naming habit, so the view detects them structurally — a config list would go stale
-- every time a partner is invited.

IF OBJECT_ID('panel.DimAccountClass') IS NULL
CREATE TABLE panel.DimAccountClass (
    RuleId      int           NOT NULL IDENTITY(1,1) PRIMARY KEY,
    MatchOn     varchar(12)   NOT NULL,
    Pattern     nvarchar(200) NOT NULL,
    AccountClass varchar(20)  NOT NULL,
    Reason      nvarchar(300) NOT NULL,
    UpdatedUtc  datetime2(0)  NOT NULL CONSTRAINT DF_DimAccountClass_Updated DEFAULT SYSUTCDATETIME(),
    CONSTRAINT UQ_DimAccountClass UNIQUE (MatchOn, Pattern),
    CONSTRAINT CK_DimAccountClass_MatchOn CHECK (MatchOn IN ('upn', 'displayName')),
    -- 'person' is absent on purpose: it is what an account is when no rule claims it, and a rule
    -- asserting personhood would be a claim this data cannot support.
    CONSTRAINT CK_DimAccountClass_Class CHECK (
        AccountClass IN ('room', 'device', 'service', 'shared')
    )
);
GO
