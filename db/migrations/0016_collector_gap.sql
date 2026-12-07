-- 0016_collector_gap — remember the days a report would not serve, so something can retry them.
--
-- `collectUsersDay` walks a day at a time. A day whose file the report host refuses is logged,
-- counted in the run's `skipped` message, and then forgotten: the watermark advances past it and
-- no later run ever asks again. 2026-07-13 was recovered only because someone noticed a
-- credit discrepancy and reset a watermark by hand — and the block turned out to be transient, so
-- a single retry the following night would have closed it.
--
-- Skipping and moving on is still right. Throwing stalled the collector permanently, because the
-- watermark is deliberately left intact on failure, so every subsequent run re-walked the history
-- and died on the same day. What was missing is the record: a gap nobody stores is a gap nobody
-- can retry, and — worse — a missing day in a trend line is indistinguishable from a quiet one.
--
-- `ResolvedUtc` rather than a delete. A day that failed four times and then succeeded is a fact
-- about the report host worth keeping, and a row that vanishes on success cannot be shown as the
-- history of a flaky partition.
--
-- Rows are never removed when attempts run out. An exhausted gap is the most important kind: it is
-- a hole in the history that will not close by itself, and deleting it would restore exactly the
-- silence this table exists to break.

IF OBJECT_ID('panel.CollectorGap') IS NULL
CREATE TABLE panel.CollectorGap (
    Collector      varchar(40)    NOT NULL,
    -- The unit the collector retries, as it identifies it — for the GitHub reports, `org/day`.
    GapKey         varchar(120)   NOT NULL,
    -- The day itself where there is one, so gaps can be ordered and joined to DimDate. Null for a
    -- collector whose retry unit is not a day.
    GapDate        date           NULL,
    FirstSeenUtc   datetime2(0)   NOT NULL CONSTRAINT DF_CollectorGap_FirstSeen DEFAULT SYSUTCDATETIME(),
    LastAttemptUtc datetime2(0)   NOT NULL CONSTRAINT DF_CollectorGap_LastAttempt DEFAULT SYSUTCDATETIME(),
    Attempts       int            NOT NULL CONSTRAINT DF_CollectorGap_Attempts DEFAULT 1,
    LastError      nvarchar(2000) NULL,
    ResolvedUtc    datetime2(0)   NULL,
    CONSTRAINT PK_CollectorGap PRIMARY KEY (Collector, GapKey),
    CONSTRAINT CK_CollectorGap_Attempts CHECK (Attempts > 0)
);
GO

-- The read on every run: "what does this collector still owe?"
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_CollectorGap_Outstanding')
CREATE INDEX IX_CollectorGap_Outstanding
    ON panel.CollectorGap (Collector, ResolvedUtc) INCLUDE (GapKey, GapDate, Attempts);
GO
