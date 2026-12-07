-- 0011_api_reader_role — a least-privilege role for the API's database identity.
--
-- On the Static Web Apps Free plan the API runs as managed functions, which cannot hold a managed
-- identity. It therefore signs in to Azure SQL with a password, and this role is what limits the
-- damage if that password leaks: it reads the KPI views and the dataset-origin marker, and nothing
-- else. No base table, no configuration, no write.
--
-- The view grants are not here. Views are re-applied on every deploy and new ones appear between
-- migrations, so `db/views/900_api_reader_grants.sql` re-grants every `vw_Kpi_*` each time views
-- are applied. A grant written here would silently miss every view added after it.
--
-- The login itself is not created here either: it carries a password, so it exists only in Azure
-- (see infra/sql/create-api-reader.sql). Locally the API keeps using the container's `sa`.

IF DATABASE_PRINCIPAL_ID('panel_api_reader') IS NULL
CREATE ROLE panel_api_reader;
GO

-- The catalogue response reports whether the database holds synthetic data. Without this the API
-- would degrade to "origin unknown" and drop the one marker that tells a rehearsal from the tenant.
GRANT SELECT ON panel.DatasetOrigin TO panel_api_reader;
GO
