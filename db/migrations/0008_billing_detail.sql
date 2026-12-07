-- 0008_billing_detail — the fields a CFO view needs, and per-model credit attribution.
--
-- Three gaps this closes.
--
-- **Only netAmount was stored.** GitHub reports `grossAmount`, `discountAmount` and `netAmount`
-- per line, and the difference is the included allowance made visible. In a month that
-- overran, about half the gross was discounted and the rest charged. Keeping only the net figure loses
-- the single most useful early warning available — how close consumption is to the cliff — and
-- makes a month inside the allowance ("net 0") indistinguishable from a month of no usage.
--
-- **The SKU was discarded**, so "Copilot Business" and "Enterprise Cloud" could not be told apart
-- after loading. They must be: a Copilot seat requires a GitHub Enterprise Cloud seat, so the
-- cash cost of a Copilot-enabled developer is both, while the marginal cost of the Copilot
-- decision is only one. The panel reports both and never merges them.
--
-- **Product was discarded**, and the collector dropped every non-Copilot line. Storing the
-- product tag lets one collector serve a Copilot view, a developer-cost view and a total-GitHub
-- view without a second migration.

IF COL_LENGTH('panel.FactConsumption', 'Sku') IS NULL
ALTER TABLE panel.FactConsumption ADD Sku nvarchar(60) NULL;
GO

IF COL_LENGTH('panel.FactConsumption', 'Product') IS NULL
ALTER TABLE panel.FactConsumption ADD Product nvarchar(40) NULL;
GO

IF COL_LENGTH('panel.FactConsumption', 'CostGross') IS NULL
ALTER TABLE panel.FactConsumption ADD CostGross decimal(18, 6) NULL;
GO

IF COL_LENGTH('panel.FactConsumption', 'CostDiscount') IS NULL
ALTER TABLE panel.FactConsumption ADD CostDiscount decimal(18, 6) NULL;
GO

-- Premium-request multipliers, so credits can be attributed across models.
--
-- Credits are metered per user per day and never per model, so a per-model euro figure cannot be
-- read from the API — it has to be modelled. Weighting each model's activity by its published
-- multiplier is the defensible way to do it, because the multiplier is exactly what GitHub uses
-- to convert a request into credits.
--
-- `IsDefault` records that a model had no configured multiplier and fell back to 1.0. That matters
-- enough to store rather than infer: with every multiplier at 1.0 the attribution silently
-- degenerates into a plain activity share, which is the assumption this table exists to avoid.
IF OBJECT_ID('panel.DimModelMultiplier') IS NULL
CREATE TABLE panel.DimModelMultiplier (
    Model      nvarchar(80)  NOT NULL,
    ValidFrom  date          NOT NULL,
    Multiplier decimal(9, 4) NOT NULL,
    IsDefault  bit           NOT NULL CONSTRAINT DF_DimModelMultiplier_IsDefault DEFAULT 0,
    CONSTRAINT PK_DimModelMultiplier PRIMARY KEY (Model, ValidFrom),
    CONSTRAINT CK_DimModelMultiplier_Positive CHECK (Multiplier > 0)
);
GO
