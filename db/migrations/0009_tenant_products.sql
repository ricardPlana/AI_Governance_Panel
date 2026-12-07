-- 0009_tenant_products — every product assigned to every user, from the Office 365 active-user report.
--
-- The panel could see who holds an AI licence and never who does not. That makes half the licence
-- question unanswerable: reclaiming from six idle seats is one side of it, and knowing that 272
-- active people hold no Copilot licence at all is the other.
--
-- Deliberately NOT written into DimPrincipal. That dimension is keyed per surface and its rows are
-- what the Copilot facts hang off; adding three hundred non-Copilot users to it would leave every
-- seat and adoption measure counting a population it was never about. This is reference data about
-- entitlement, so it lives in its own table and joins on the UPN.
--
-- One row per user per product per snapshot, because "which products does this person hold" is the
-- question, and a delimited string in a single column cannot be grouped or counted.

IF OBJECT_ID('panel.FactTenantProduct') IS NULL
CREATE TABLE panel.FactTenantProduct (
    RowKey           char(64)      NOT NULL PRIMARY KEY,
    DateKey          int           NOT NULL REFERENCES panel.DimDate(DateKey),
    Upn              nvarchar(320) NOT NULL,
    DisplayName      nvarchar(320) NULL,
    Product          nvarchar(200) NOT NULL,
    IsDeleted        bit           NOT NULL CONSTRAINT DF_FactTenantProduct_Deleted DEFAULT 0,
    LastActivityDate date          NULL,
    Collector        varchar(40)   NOT NULL,
    LoadedUtc        datetime2(0)  NOT NULL
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_FactTenantProduct_Upn')
CREATE INDEX IX_FactTenantProduct_Upn ON panel.FactTenantProduct (Upn, DateKey) INCLUDE (Product);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_FactTenantProduct_Product')
CREATE INDEX IX_FactTenantProduct_Product ON panel.FactTenantProduct (DateKey, Product);
GO
