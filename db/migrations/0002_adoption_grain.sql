-- 0002_adoption_grain — extend amendment A1 to panel.FactAdoption.
--
-- FactConsumption carried an explicit Grain from the start, but FactAdoption did not: it required
-- a PrincipalKey, which silently assumed every adoption row describes one person.
--
-- It does not. The GitHub org metrics endpoint reports daily *aggregate* engagement — active and
-- engaged user counts for the whole org — with no per-person attribution available at all. The
-- per-person rows come from a different endpoint (the NDJSON reports) for the same days.
--
-- Without a Grain column the only way to store the aggregate row would be to invent a synthetic
-- "tenant" principal, which would then be counted as a person by every distinct-user measure in
-- §5.1 and §5.4. Storing both grains in one table without distinguishing them would double-count
-- engagement for every day where both sources are present — which is every day.

IF COL_LENGTH('panel.FactAdoption', 'Grain') IS NULL
    ALTER TABLE panel.FactAdoption ADD Grain varchar(12) NOT NULL
        CONSTRAINT DF_FactAdoption_Grain DEFAULT 'principal';
GO

IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID('panel.FactAdoption')
      AND name = 'PrincipalKey' AND is_nullable = 0
)
    ALTER TABLE panel.FactAdoption ALTER COLUMN PrincipalKey int NULL;
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
               WHERE name = 'CK_FactAdoption_Grain_Values'
                 AND parent_object_id = OBJECT_ID('panel.FactAdoption'))
    ALTER TABLE panel.FactAdoption ADD CONSTRAINT CK_FactAdoption_Grain_Values
        CHECK (Grain IN ('tenant', 'environment', 'agent', 'principal'));
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
               WHERE name = 'CK_FactAdoption_Grain_Keys'
                 AND parent_object_id = OBJECT_ID('panel.FactAdoption'))
    ALTER TABLE panel.FactAdoption ADD CONSTRAINT CK_FactAdoption_Grain_Keys
        CHECK (
            (Grain = 'principal' AND PrincipalKey IS NOT NULL)
         OR (Grain <> 'principal' AND PrincipalKey IS NULL)
        );
GO

IF INDEXPROPERTY(OBJECT_ID('panel.FactAdoption'), 'IX_FactAdoption_Scan', 'IndexID') IS NOT NULL
    DROP INDEX IX_FactAdoption_Scan ON panel.FactAdoption;
GO

CREATE INDEX IX_FactAdoption_Scan
    ON panel.FactAdoption (DateKey, SurfaceKey, Grain)
    INCLUDE (PrincipalKey, ActiveFlag);
GO
