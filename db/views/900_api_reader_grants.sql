-- Grants for the API's database role. Applied last, after every view exists.
--
-- Not a view: it lives here because views are re-created on every deploy, and this has to run
-- after them every time. Re-granting is idempotent, and a view added next month is covered by the
-- next `npm run db:migrate` without anyone remembering to grant it.
--
-- The role reads views only. That is enough because of ownership chaining: the views and the
-- tables they read share the `panel` schema's owner, so SQL Server does not check the role's
-- rights on those tables. Granting SELECT on the schema instead would also hand over every base
-- table, which is precisely what the role exists to withhold.
--
-- The role itself comes from migration 0011.

DECLARE @grants nvarchar(max) = (
    SELECT STRING_AGG(
               CAST(N'GRANT SELECT ON ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name)
                    + N' TO panel_api_reader;' AS nvarchar(max)),
               NCHAR(10))
    FROM sys.views
    WHERE SCHEMA_NAME(schema_id) = N'panel'
      AND name LIKE N'vw[_]Kpi[_]%'
);

IF @grants IS NOT NULL EXEC sys.sp_executesql @grants;
GO
