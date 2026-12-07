-- 0021_copilot_credit_api — Copilot Credits from the Copilot Cost Management Graph API (beta).
--
-- Migration 0018 holds the admin centre's "Users & groups" export: per person per month, loaded by
-- hand. The API, verified on this tenant on 2026-12-01 with application permissions only, gives the
-- same credits per person **per day** (October and November matched the export to the credit),
-- plus what the export never had: the split by service and by funding class, the prepaid balance
-- and the spending policy's limit. Credits start on 2026-06-30, the tenant's first day of use.
--
-- Four tables, because the four answers have four different shapes:
--
--   FactCopilotCreditDay       credits per day, at two grains that must never be summed together:
--                                principal — one person, Service = 'all', the API's user records;
--                                tenant    — one service (Cowork…), the API's service records.
--                              Both describe the same credits; a person's rows and the service rows
--                              of a day add up to the same total, which is why mixing them doubles.
--   FactCopilotFunding         credits per month by funding class: prepaid, overage, payAsYouGo,
--                              nonBillable. What turns credits into money — prepaid is already
--                              paid for, overage and pay-as-you-go are billed on top.
--   FactCopilotCreditBalance   the tenant balance per billing method, one snapshot per day. The
--                              API keeps no history of it, so history is what accumulates here.
--   FactCopilotSpendingPolicy  each spending policy and its limits, one snapshot per day, so the
--                              budget view can tell when a limit changed.
--
-- Credits, not euros, as in 0018. Euros are a view's job, from `panel.DimUnitRate`.

IF OBJECT_ID('panel.FactCopilotCreditDay') IS NULL
CREATE TABLE panel.FactCopilotCreditDay (
    RowKey        char(64)      NOT NULL PRIMARY KEY,
    DateKey       int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey    tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey  int           NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain         varchar(12)   NOT NULL,
    Service       varchar(40)   NOT NULL,
    Credits       decimal(18,4) NOT NULL,
    Sessions      int           NULL,
    Collector     varchar(40)   NOT NULL,
    LoadedUtc     datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactCopilotCreditDay_Grain CHECK (
        (Grain = 'principal' AND PrincipalKey IS NOT NULL AND Service = 'all')
        OR (Grain = 'tenant' AND PrincipalKey IS NULL AND Service <> 'all')
    ),
    CONSTRAINT CK_FactCopilotCreditDay_Credits CHECK (Credits >= 0)
);
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactCopilotCreditDay'), 'IX_FactCopilotCreditDay_Scan', 'IndexID') IS NULL
CREATE INDEX IX_FactCopilotCreditDay_Scan
    ON panel.FactCopilotCreditDay (Grain, DateKey) INCLUDE (PrincipalKey, Service, Credits, Sessions);
GO

IF OBJECT_ID('panel.FactCopilotFunding') IS NULL
CREATE TABLE panel.FactCopilotFunding (
    RowKey           char(64)      NOT NULL PRIMARY KEY,
    -- First day of the month.
    DateKey          int           NOT NULL REFERENCES panel.DimDate(DateKey),
    Grain            varchar(12)   NOT NULL CONSTRAINT CK_FactCopilotFunding_Grain CHECK (Grain = 'tenant'),
    FundingClass     varchar(20)   NOT NULL,
    Credits          decimal(18,4) NOT NULL,
    -- How fresh the month's figure is: the newest source record behind it.
    LatestSourceUtc  datetime2(0)  NULL,
    Collector        varchar(40)   NOT NULL,
    LoadedUtc        datetime2(0)  NOT NULL
);
GO

IF OBJECT_ID('panel.FactCopilotCreditBalance') IS NULL
CREATE TABLE panel.FactCopilotCreditBalance (
    RowKey            char(64)      NOT NULL PRIMARY KEY,
    DateKey           int           NOT NULL REFERENCES panel.DimDate(DateKey),
    Grain             varchar(12)   NOT NULL CONSTRAINT CK_FactCopilotCreditBalance_Grain CHECK (Grain = 'tenant'),
    BillingMethod     varchar(20)   NOT NULL,
    -- Purchased and remaining exist for prepaid credits only; pay-as-you-go has no ceiling.
    Purchased         decimal(18,4) NULL,
    Consumed          decimal(18,4) NOT NULL,
    Remaining         decimal(18,4) NULL,
    SourceModifiedUtc datetime2(0)  NULL,
    Collector         varchar(40)   NOT NULL,
    LoadedUtc         datetime2(0)  NOT NULL
);
GO

IF OBJECT_ID('panel.FactCopilotSpendingPolicy') IS NULL
CREATE TABLE panel.FactCopilotSpendingPolicy (
    RowKey          char(64)      NOT NULL PRIMARY KEY,
    DateKey         int           NOT NULL REFERENCES panel.DimDate(DateKey),
    Grain           varchar(12)   NOT NULL CONSTRAINT CK_FactCopilotSpendingPolicy_Grain CHECK (Grain = 'tenant'),
    PolicyId        varchar(64)   NOT NULL,
    PolicyName      nvarchar(200) NULL,
    -- `selectedGroups` or `allUsers`, from the policy's OData type.
    PolicyScope     varchar(40)   NOT NULL,
    PolicyStatus    varchar(20)   NOT NULL,
    BillingMethods  varchar(100)  NULL,
    -- NULL means unlimited, which is a real setting and not missing data.
    PeriodLimit     decimal(18,4) NULL,
    PerUserLimit    decimal(18,4) NULL,
    -- When the policy last changed: a limit is known to apply to a month only if it was already in
    -- place when the month began, or a snapshot was taken during it.
    PolicyModifiedUtc datetime2(0) NULL,
    Collector       varchar(40)   NOT NULL,
    LoadedUtc       datetime2(0)  NOT NULL
);
GO
