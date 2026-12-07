-- 0014_tenant_product_kind — make the two kinds of row in FactTenantProduct tell each other apart.
--
-- 0010 added Quantity so Teams collaboration volume could share this table, and argued the two
-- shapes were "already separated by the Collector column". They are, in the table. They were not
-- in the views over it, and that gap was a live defect rather than a tidiness question.
--
-- Both KPI views resolved "the current snapshot" as MAX(DateKey) across the whole table. The two
-- collectors are dated independently — entitlement by the Office 365 report's refresh date, Teams
-- by its own — so the moment the Teams report ran a day ahead (20260818 against 20260816), MAX
-- landed on a day holding nothing but teams:* rows. vw_Kpi_TenantProducts lost every product,
-- including the four Copilot SKUs and the Copilot Studio viral trials. vw_Kpi_CopilotCoverage
-- reported nobody holding any Copilot and an inflated count "active without Copilot".
--
-- Nothing threw and no test failed. Both collectors were individually correct — Teams wrote its
-- rows, entitlement legitimately wrote 0 because its report had not been republished. Only
-- the overlap was wrong, and it was wrong in the direction that reads as a larger upsell list.
--
-- Kind is NOT NULL with no default on purpose. A default would let the next collector to write
-- here inherit a meaning it never chose, which is precisely how this happened the first time.

IF COL_LENGTH('panel.FactTenantProduct', 'Kind') IS NULL
ALTER TABLE panel.FactTenantProduct ADD Kind varchar(12) NULL;
GO

-- Backfill from the column that carried the distinction implicitly until now.
UPDATE panel.FactTenantProduct
SET Kind = CASE WHEN Collector = 'm365-tenant-products' THEN 'entitlement' ELSE 'activity' END
WHERE Kind IS NULL;
GO

IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID('panel.FactTenantProduct') AND name = 'Kind' AND is_nullable = 1
)
ALTER TABLE panel.FactTenantProduct ALTER COLUMN Kind varchar(12) NOT NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_FactTenantProduct_Kind')
ALTER TABLE panel.FactTenantProduct ADD CONSTRAINT CK_FactTenantProduct_Kind
    CHECK (Kind IN ('entitlement', 'activity'));
GO

-- The views' access pattern is now "latest DateKey within one Kind", which the existing
-- (DateKey, Product) index cannot serve without scanning the other Kind's rows.
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_FactTenantProduct_Kind')
CREATE INDEX IX_FactTenantProduct_Kind ON panel.FactTenantProduct (Kind, DateKey) INCLUDE (Upn, Product);
GO
