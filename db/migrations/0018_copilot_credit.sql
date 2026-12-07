-- 0018_copilot_credit — Copilot Credits per person per month, from Cost Management.
--
-- Cowork and the other usage-billed Copilot services draw Copilot Credits. Until the Copilot Cost
-- Management Graph API (beta) is consented, they arrive as the admin centre's "Users & groups"
-- export, one file per period, with no date column of its own.
--
-- The grain is person, month and service. A month can be loaded twice — as "Month to date" while
-- it runs and again once closed — and both land on one RowKey, so the closed month replaces the
-- running one instead of adding to it. `PeriodKind` and `AsOfDate` say which of the two is held.
-- `Service = 'all'` is the per-person total across services, which is what the Users export gives;
-- a per-service split (Cowork, Work IQ API…) uses the service id and must never be summed with it.
--
-- Credits, not euros: the export carries an estimated cost in local currency that "might not match
-- your bill", and this project keeps billed and computed money apart. Pricing is a view's job.

IF OBJECT_ID('panel.FactCopilotCredit') IS NULL
CREATE TABLE panel.FactCopilotCredit (
    RowKey           char(64)      NOT NULL PRIMARY KEY,
    -- First day of the month the figures cover.
    DateKey          int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey       tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey     int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain            varchar(12)   NOT NULL,
    Service          varchar(40)   NOT NULL,
    PeriodKind       varchar(8)    NOT NULL,
    AsOfDate         date          NOT NULL,
    Credits          decimal(18,2) NOT NULL,
    Sessions         int           NULL,
    CreditLimit      decimal(18,2) NULL,
    LastActivityDate date          NULL,
    Collector        varchar(40)   NOT NULL,
    LoadedUtc        datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactCopilotCredit_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactCopilotCredit_Kind CHECK (PeriodKind IN ('month', 'mtd')),
    CONSTRAINT CK_FactCopilotCredit_Credits CHECK (Credits >= 0)
);
GO
