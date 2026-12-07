-- 0010_tenant_quantity — a value column on the tenant reference table.
--
-- FactTenantProduct was built for entitlement, where the fact is the assignment itself and there
-- is nothing to measure. Teams collaboration volume is the same shape of data — per person, keyed
-- on the UPN, dated by a report refresh — but each row carries a number.
--
-- Nullable, because entitlement rows genuinely have no quantity. A default of zero would say every
-- licence holder scored nothing, which is a different and false statement.
--
-- The alternative was a second table differing only in this column. It would have duplicated the
-- indexes, the collector plumbing and the join, to separate two things that are already separated
-- by the Collector column.

IF COL_LENGTH('panel.FactTenantProduct', 'Quantity') IS NULL
ALTER TABLE panel.FactTenantProduct ADD Quantity decimal(18, 2) NULL;
GO
