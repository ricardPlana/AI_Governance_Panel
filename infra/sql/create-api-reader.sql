-- Create the API's database login in Azure SQL. Run once, by a human, after `npm run db:migrate`
-- has been pointed at the Azure database (migration 0011 creates the role this joins).
--
-- Why a password at all: the API runs as Static Web Apps managed functions, which
-- cannot hold a managed identity. The role, not the password, is the control — it reads the KPI
-- views and the dataset-origin marker and is refused everything else. The proof is
-- packages/core/src/db/apiReader.int.test.ts.
--
-- How to run:
--   1. Connect to the **aigov database**, not master, as the server's Entra admin. A contained
--      user lives in the database, so it needs no server login and moves with the database.
--   2. Generate the password outside this file:   openssl rand -base64 32
--   3. Replace <PASSWORD> below *in the query window only*. Never save this file with it filled in.
--   4. Put the full connection string in the Static Web App's application settings as
--      AIGOV_SQL_CONNECTION — nowhere else:
--        Server=tcp:<server>.database.windows.net,1433;Database=aigov;User Id=aigov_api;
--        Password=<PASSWORD>;Encrypt=true;TrustServerCertificate=false
--
-- The server must allow SQL authentication (Entra-only authentication off). That is a deliberate
-- consequence of managed functions; Defender for Cloud will recommend Entra-only, and the answer is
-- this file's first paragraph.
--
-- Rotating the password: ALTER USER aigov_api WITH PASSWORD = '<NEW>'; then update the app setting.

-- Through EXEC because the portal's query editor refuses to parse CREATE USER ... WITH PASSWORD.
-- Inside the string the password's quotes are doubled: ''<PASSWORD>''.
IF DATABASE_PRINCIPAL_ID('aigov_api') IS NULL
    EXEC('CREATE USER aigov_api WITH PASSWORD = ''<PASSWORD>''');
GO

ALTER ROLE panel_api_reader ADD MEMBER aigov_api;
GO

-- Verify: should list exactly one role, panel_api_reader.
SELECT r.name AS RoleName
FROM sys.database_role_members AS m
JOIN sys.database_principals AS r ON r.principal_id = m.role_principal_id
JOIN sys.database_principals AS u ON u.principal_id = m.member_principal_id
WHERE u.name = 'aigov_api';
