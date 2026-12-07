-- 0006_dataset_origin — record whether this database holds synthetic or live data.
--
-- `npm run seed` and `npm run collect` write through the same collectors, the same fact builders
-- and the same MERGE. That is deliberate — it is what makes the seed a faithful rehearsal — but it
-- means a seeded row and a collected row are indistinguishable once written.
--
-- So running one after the other silently mixes them. The panel would show `seed-org` beside the
-- real organizations and invented people beside real ones, with every total quietly the sum of
-- both, and nothing anywhere would say so. The reverse is worse: seeding onto a database that has
-- collected real data contaminates the only copy of it.
--
-- This table is the marker that makes both refusable. Each writer stamps its origin; each refuses
-- to run when the other's stamp is present unless explicitly forced.

IF OBJECT_ID('panel.DatasetOrigin') IS NULL
CREATE TABLE panel.DatasetOrigin (
    Origin          varchar(20)  NOT NULL PRIMARY KEY,
    FirstWrittenUtc datetime2(0) NOT NULL CONSTRAINT DF_DatasetOrigin_First DEFAULT SYSUTCDATETIME(),
    LastWrittenUtc  datetime2(0) NOT NULL CONSTRAINT DF_DatasetOrigin_Last  DEFAULT SYSUTCDATETIME(),
    CONSTRAINT CK_DatasetOrigin_Origin CHECK (Origin IN ('synthetic', 'live'))
);
GO
