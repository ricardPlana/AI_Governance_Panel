-- Give the collectors' managed identity its database user. Run once, by a human, after
-- `npm run db:migrate` has been pointed at the Azure database.
--
-- The collectors sign in as the user-assigned managed identity `id-aigov-collector`
-- (infra/main.bicep), with no password anywhere. They read and write rows — MERGE into the fact
-- tables, upsert dimensions, record watermarks and audit searches — and never change the schema:
-- migrations are run by a person (`npm run db:migrate`), not by the nightly job. So the user gets
-- data reader and writer, and nothing that can create, alter or drop.
--
-- How to run:
--   1. Connect to the **aigov database**, not master, as the server's Entra admin — an Entra-only
--      statement, so a SQL login cannot run it.
--   2. If you changed `prefix` in main.bicepparam, the identity is `id-<prefix>-collector`.

IF DATABASE_PRINCIPAL_ID('id-aigov-collector') IS NULL
    CREATE USER [id-aigov-collector] FROM EXTERNAL PROVIDER;
GO

ALTER ROLE db_datareader ADD MEMBER [id-aigov-collector];
ALTER ROLE db_datawriter ADD MEMBER [id-aigov-collector];
GO

-- Verify: should list exactly db_datareader and db_datawriter.
SELECT r.name AS RoleName
FROM sys.database_role_members AS m
JOIN sys.database_principals AS r ON r.principal_id = m.role_principal_id
JOIN sys.database_principals AS u ON u.principal_id = m.member_principal_id
WHERE u.name = 'id-aigov-collector';
