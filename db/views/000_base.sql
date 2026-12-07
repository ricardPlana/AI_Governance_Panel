-- Base views. Everything in the KPI layer is built on these two.
--
-- Views are re-created on every deploy (`CREATE OR ALTER`), not version-tracked like migrations:
-- a view is code over a stable schema, and versioning it would mean a migration per wording change.

-- ---------------------------------------------------------------------------------------------
-- vw_ConsumptionEur — one euro amount per consumption row, however that surface meters.
--
-- Four surfaces bill in four incompatible units and none of them can be summed. This view is
-- where they become comparable, and it is the core of what the project claims to contribute.
--
-- Two sources of money, in precedence order (PLAN.md §4):
--   * billed   — Cost Management gave us an actual invoiced figure, already converted to EUR
--                through a dated DimFxRate row at load time.
--   * computed — quantity x the configured unit rate, converted through the same dated FX table.
--
-- A row with no applicable rate is `unpriced` and its amount is NULL, never zero. Zero would be
-- indistinguishable from "this cost nothing", and would quietly drag every average downwards.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_ConsumptionEur AS
SELECT
    f.RowKey,
    f.DateKey,
    d.[Date],
    f.SurfaceKey,
    s.SurfaceName,
    f.PrincipalKey,
    f.AgentKey,
    f.Grain,
    f.Unit,
    f.Quantity,
    f.Cost,
    f.Currency,
    f.CostSource,
    f.Collector,
    -- A billed row carries its amount in the currency the invoice used, and `CostEur` is derived
    -- rather than collected — amendment A2 keeps the native pair precisely so the conversion is
    -- auditable. Reading `CostEur` alone therefore priced nothing: collectors leave it null by
    -- design, so every billed row fell through to 'unpriced' and the euro totals silently
    -- excluded the one source that outranks all the others.
    --
    -- COALESCE, not a plain conversion: a collector that already knows the euro amount (a
    -- EUR-denominated invoice) should not have it recomputed through a rate table.
    CAST(
        CASE
            WHEN f.CostSource = 'billed' THEN COALESCE(f.CostEur, f.Cost * bfx.EurPer1)
            ELSE f.Quantity * r.RatePerUnit * fx.EurPer1
        END AS decimal(18, 6)
    ) AS AmountEur,
    CASE
        WHEN f.CostSource = 'billed' AND COALESCE(f.CostEur, f.Cost * bfx.EurPer1) IS NOT NULL
            THEN 'billed'
        WHEN f.CostSource <> 'billed' AND r.RatePerUnit IS NOT NULL AND fx.EurPer1 IS NOT NULL
            THEN 'computed'
        ELSE 'unpriced'
    END AS AmountSource
FROM panel.FactConsumption f
JOIN panel.DimDate d ON d.DateKey = f.DateKey
JOIN panel.DimSurface s ON s.SurfaceKey = f.SurfaceKey
OUTER APPLY (
    SELECT TOP 1 ur.RatePerUnit, ur.Currency
    FROM panel.DimUnitRate ur
    WHERE ur.SurfaceKey = f.SurfaceKey
      AND ur.Unit = f.Unit
      AND ur.ValidFrom <= d.[Date]
    ORDER BY ur.ValidFrom DESC
) r
OUTER APPLY (
    SELECT TOP 1 x.EurPer1
    FROM panel.DimFxRate x
    WHERE x.Currency = r.Currency
      AND x.ValidFrom <= d.[Date]
    ORDER BY x.ValidFrom DESC
) fx
-- The billed row's own currency, which is the invoice's, not the rate card's. They differ: GitHub
-- bills Copilot in USD while the M365 rate card is in EUR.
OUTER APPLY (
    SELECT TOP 1 x.EurPer1
    FROM panel.DimFxRate x
    WHERE x.Currency = f.Currency
      AND x.ValidFrom <= d.[Date]
    ORDER BY x.ValidFrom DESC
) bfx;
GO

-- ---------------------------------------------------------------------------------------------
-- vw_CostAttributed — the rows that may be summed into a euro total.
--
-- This is the guard against the most expensive mistake available in this schema. Foundry emits
-- token rows *and* a billed_cost row for the same deployment-day. Today the token rows are
-- unpriced, so a naive sum happens to be right. The moment someone adds a token rate to
-- DimUnitRate — an entirely reasonable thing to do, to see what list price would have been —
-- every Foundry euro is counted twice, and the total still looks plausible.
--
-- So precedence is enforced structurally rather than by hoping nobody configures a rate: within a
-- scope (surface, day, agent-or-principal), if any billed row exists, computed rows in that scope
-- are excluded. Where nothing is billed, computed rows carry the money as normal.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_CostAttributed AS
WITH priced AS (
    SELECT *
    FROM panel.vw_ConsumptionEur
    WHERE AmountEur IS NOT NULL
),
scoped AS (
    SELECT
        p.*,
        MAX(CASE WHEN p.AmountSource = 'billed' THEN 1 ELSE 0 END) OVER (
            PARTITION BY p.SurfaceKey, p.DateKey,
                         COALESCE(p.AgentKey, -1), COALESCE(p.PrincipalKey, -1)
        ) AS ScopeHasBilled
    FROM priced p
)
SELECT
    RowKey, DateKey, [Date], SurfaceKey, SurfaceName, PrincipalKey, AgentKey,
    Grain, Unit, Quantity, Cost, Currency, CostSource, Collector, AmountEur, AmountSource
FROM scoped
WHERE AmountSource = 'billed' OR ScopeHasBilled = 0;
GO

-- ---------------------------------------------------------------------------------------------
-- vw_UnpricedConsumption — what the euro totals are NOT counting.
--
-- Exists so the gap is visible rather than silent. A surface whose rate is missing from rates.json
-- simply contributes nothing to spend, which on a dashboard is indistinguishable from a surface
-- nobody used. §5.8 surfaces this to admins.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_UnpricedConsumption AS
SELECT
    SurfaceName,
    Unit,
    COUNT(*)          AS RowCountUnpriced,
    SUM(Quantity)     AS QuantityUnpriced,
    MIN([Date])       AS FirstDate,
    MAX([Date])       AS LastDate
FROM panel.vw_ConsumptionEur
WHERE AmountSource = 'unpriced'
GROUP BY SurfaceName, Unit;
GO
