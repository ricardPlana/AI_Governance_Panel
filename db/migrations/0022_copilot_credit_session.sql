-- 0022_copilot_credit_session — Copilot Credits per session, from the Cost Management API (beta).
--
-- Migration 0021 holds a person's credits per day. The same API also breaks a person's day into
-- **sessions** — one unit of work in Cowork, with the credits it used and when it was active
-- (`usageReports/userUsageDetails/{userId}/sessions`, probed live 2026-12-03). That is the finest
-- grain credits come in, and the one a breakdown by client and GAP has to start from: a session
-- can be tied to a Cowork project by person and time, a day cannot.
--
-- One row per person, day and session. A session active on two days is two rows, each with that
-- day's credits, so days stay additive. The two tables describe the same credits and must never be
-- summed together.
--
-- Sessions fall slightly short of the day's row in FactCopilotCreditDay, never over it: measured
-- over the whole history on 2026-12-03 they hold 99.6 to 99.9 % of a month's credits from August
-- on, and 38 % of July, the first month. A view built on sessions owes the reader the difference,
-- as credits with no session.
--
-- The session is kept as a hash of the API's session id. Nothing about what a session was for is
-- in the API's answer, and nothing of the kind is stored.

IF OBJECT_ID('panel.FactCopilotCreditSession') IS NULL
CREATE TABLE panel.FactCopilotCreditSession (
    RowKey           char(64)      NOT NULL PRIMARY KEY,
    DateKey          int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey       tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey     int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain            varchar(12)   NOT NULL,
    -- SHA-256 of the API's `sourceSessionId`. Ties a session's days together; leads nowhere alone.
    SessionHash      char(64)      NOT NULL,
    Credits          decimal(18,4) NOT NULL,
    -- When the session was active, as the API reports it. UTC.
    FirstActivityUtc datetime2(0)  NULL,
    LastActivityUtc  datetime2(0)  NULL,
    Collector        varchar(40)   NOT NULL,
    LoadedUtc        datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactCopilotCreditSession_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactCopilotCreditSession_Credits CHECK (Credits >= 0)
);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactCopilotCreditSession'), 'IX_FactCopilotCreditSession_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactCopilotCreditSession_Scan
    ON panel.FactCopilotCreditSession (DateKey, PrincipalKey)
    INCLUDE (SessionHash, Credits, FirstActivityUtc, LastActivityUtc);
GO
