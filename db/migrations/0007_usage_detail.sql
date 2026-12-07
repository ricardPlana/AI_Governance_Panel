-- 0007_usage_detail — per-principal usage broken down by model, language, feature and IDE.
--
-- GitHub's `users-1-day` report carries, for every user and day, five parallel breakdown arrays:
-- by IDE, by feature, by language+feature, by language+model, and by model+feature. That is the
-- most valuable data in the project — it is what makes "which models is this team burning, and at
-- what acceptance rate" answerable — and none of it fits `FactConsumption`, whose grain columns
-- describe *who* consumed, not *how*.
--
-- Storing the arrays as JSON on FactAdoption was the alternative. It was rejected because every
-- KPI here is a SQL view, and a view that has to CROSS APPLY OPENJSON to group by model is both
-- slower and considerably harder to read than a GROUP BY — which matters when the view *is* the
-- definition anyone audits.
--
-- The dimension columns are deliberately nullable and deliberately denormalized. A row from
-- `totals_by_feature` knows its feature and nothing else; forcing it through a star schema would
-- invent a model and a language it never had. `Dimensions` records which combination this row
-- came from, so a view can select exactly one breakdown and never double-count by summing a
-- user's totals across two arrays that describe the same activity from different angles.

IF OBJECT_ID('panel.FactUsageDetail') IS NULL
CREATE TABLE panel.FactUsageDetail (
    RowKey        char(64)      NOT NULL PRIMARY KEY,
    DateKey       int           NOT NULL REFERENCES panel.DimDate(DateKey),
    SurfaceKey    tinyint       NOT NULL REFERENCES panel.DimSurface(SurfaceKey),
    PrincipalKey  int           NOT NULL REFERENCES panel.DimPrincipal(PrincipalKey),
    Grain         varchar(12)   NOT NULL,
    Scope         nvarchar(100) NULL,
    -- Which breakdown array produced this row. Never sum across two different values of this
    -- column: 'model_feature' and 'language_model' describe the same interactions twice.
    Dimensions    varchar(20)   NOT NULL,
    Model         nvarchar(80)  NULL,
    Language      nvarchar(80)  NULL,
    Feature       nvarchar(80)  NULL,
    Ide           nvarchar(80)  NULL,
    PluginVersion nvarchar(40)  NULL,
    IdeVersion    nvarchar(40)  NULL,
    Interactions  int           NOT NULL CONSTRAINT DF_FactUsageDetail_Int DEFAULT 0,
    Generations   int           NOT NULL CONSTRAINT DF_FactUsageDetail_Gen DEFAULT 0,
    Acceptances   int           NOT NULL CONSTRAINT DF_FactUsageDetail_Acc DEFAULT 0,
    LocSuggested  int           NOT NULL CONSTRAINT DF_FactUsageDetail_LocS DEFAULT 0,
    LocAccepted   int           NOT NULL CONSTRAINT DF_FactUsageDetail_LocA DEFAULT 0,
    Collector     varchar(40)   NOT NULL,
    LoadedUtc     datetime2(0)  NOT NULL,
    CONSTRAINT CK_FactUsageDetail_Grain CHECK (Grain = 'principal'),
    CONSTRAINT CK_FactUsageDetail_Dimensions CHECK (
        Dimensions IN ('ide','feature','language_feature','language_model','model_feature')
    ),
    -- Acceptances cannot exceed generations. GitHub has never violated this, but a parser that
    -- read the wrong array element would, and it would look like a suspiciously good team.
    CONSTRAINT CK_FactUsageDetail_Acceptances CHECK (Acceptances <= Generations)
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_FactUsageDetail_Date')
CREATE INDEX IX_FactUsageDetail_Date
    ON panel.FactUsageDetail (DateKey, Dimensions) INCLUDE (Model, Language, Feature, Ide);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_FactUsageDetail_Principal')
CREATE INDEX IX_FactUsageDetail_Principal
    ON panel.FactUsageDetail (PrincipalKey, DateKey);
GO

-- GitHub's own adoption cohort, and per-user credit burn, belong on the daily principal row
-- rather than in a breakdown: they describe the person-day, not one slice of it.
IF COL_LENGTH('panel.FactAdoption', 'AdoptionPhase') IS NULL
ALTER TABLE panel.FactAdoption ADD AdoptionPhase nvarchar(40) NULL;
GO

IF COL_LENGTH('panel.FactAdoption', 'AdoptionPhaseNumber') IS NULL
ALTER TABLE panel.FactAdoption ADD AdoptionPhaseNumber int NULL;
GO
