-- §5.3 GitHub cost management — the CFO view.
--
-- Built on three facts the billing endpoint makes available and the panel previously discarded:
-- the SKU, the product, and the gross/discount split that reveals the included allowance.

-- ---------------------------------------------------------------------------------------------
-- Billed spend by SKU, daily.
--
-- Gross and discount are carried through, not just net. A month spent inside the credit allowance
-- nets to zero, which without the gross figure is indistinguishable from a month nobody used it.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubCostBySku AS
SELECT
    d.[Date],
    f.Product,
    f.Sku,
    f.Unit,
    CAST(SUM(f.Quantity) AS decimal(18, 2))                     AS Quantity,
    CAST(SUM(f.CostGross) AS decimal(18, 2))                    AS GrossUsd,
    CAST(SUM(f.CostDiscount) AS decimal(18, 2))                 AS DiscountUsd,
    CAST(SUM(f.Cost) AS decimal(18, 2))                         AS NetUsd,
    CAST(SUM(f.Cost * fx.EurPer1) AS decimal(18, 2))            AS NetEur
FROM panel.FactConsumption f
JOIN panel.DimDate d ON d.DateKey = f.DateKey
OUTER APPLY (
    SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
    WHERE x.Currency = f.Currency AND x.ValidFrom <= d.[Date]
    ORDER BY x.ValidFrom DESC
) fx
WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed' AND f.Sku IS NOT NULL
GROUP BY d.[Date], f.Product, f.Sku, f.Unit;
GO

-- ---------------------------------------------------------------------------------------------
-- Credit allowance: how much of the month's burn the plan absorbed, and what spilled over.
--
-- `DiscountUsd` is the allowance being applied, so it is the headroom meter. Overage is the net
-- charge. In a month that overran, about half the gross was absorbed and the rest charged —
-- which can exceed what the Copilot seats cost that month, and entirely invisible while only net was stored.
--
-- CoveragePct is null rather than 100 when nothing was consumed: no burn means no allowance
-- question, which is different from an allowance that covered everything.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubCreditAllowance AS
SELECT
    DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1)           AS MonthStart,
    CAST(SUM(f.Quantity) AS decimal(18, 2))                     AS CreditsUsed,
    CAST(SUM(f.CostGross) AS decimal(18, 2))                    AS GrossUsd,
    CAST(SUM(f.CostDiscount) AS decimal(18, 2))                 AS AbsorbedUsd,
    CAST(SUM(f.Cost) AS decimal(18, 2))                         AS OverageUsd,
    CAST(SUM(f.Cost * fx.EurPer1) AS decimal(18, 2))            AS OverageEur,
    CAST(
        CASE WHEN SUM(f.CostGross) = 0 THEN NULL
             ELSE SUM(f.CostDiscount) * 100.0 / SUM(f.CostGross) END
        AS decimal(9, 2))                                       AS CoveragePct,
    CASE WHEN SUM(f.Cost) > 0 THEN 1 ELSE 0 END                 AS InOverage
FROM panel.FactConsumption f
JOIN panel.DimDate d ON d.DateKey = f.DateKey
OUTER APPLY (
    SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
    WHERE x.Currency = f.Currency AND x.ValidFrom <= d.[Date]
    ORDER BY x.ValidFrom DESC
) fx
WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed' AND f.Unit = 'copilot_credit'
GROUP BY DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1);
GO

-- ---------------------------------------------------------------------------------------------
-- Cost per developer, reported twice on purpose.
--
-- A Copilot Business seat requires a GitHub Enterprise Cloud seat, so a Copilot-enabled developer
-- costs both. The two figures answer different questions and merging them answers neither:
--
--   * **CopilotEur** — the marginal cost of the Copilot decision. This is what cancelling saves.
--   * **FullyLoadedEur** — the cash cost of a developer on the platform. This is what is paid.
--
-- Quantity is in UserMonths and already prorated by GitHub for mid-cycle joiners, so it is the
-- honest denominator — dividing by assigned seats would understate cost per seat in any month
-- somebody was added.
--
-- Each product is divided by **its own** seats. Enterprise Cloud is held by every organization
-- member, Copilot only by some: at the end of November 2026, 20 Enterprise seats against 15
-- Copilot seats. Dividing the Enterprise bill by Copilot seats charged each Copilot developer for
-- colleagues who have no Copilot at all, and overstated the fully loaded figure. Those
-- seats are a cost of their own, and vw_Kpi_GitHubSeatHolders names whose they are.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubCostPerDeveloper AS
WITH monthly AS (
    SELECT
        DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1) AS MonthStart,
        f.Product,
        f.Unit,
        SUM(f.Cost * fx.EurPer1) AS Eur,
        SUM(CASE WHEN f.Unit = 'license' THEN f.Quantity ELSE 0 END) AS UserMonths
    FROM panel.FactConsumption f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    OUTER APPLY (
        SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
        WHERE x.Currency = f.Currency AND x.ValidFrom <= d.[Date]
        ORDER BY x.ValidFrom DESC
    ) fx
    WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed'
    GROUP BY DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1), f.Product, f.Unit
)
SELECT
    MonthStart,
    CAST(SUM(CASE WHEN Product = 'copilot' AND Unit = 'license' THEN UserMonths END)
         AS decimal(18, 2))                                     AS CopilotUserMonths,
    CAST(SUM(CASE WHEN Product = 'copilot' THEN Eur END) AS decimal(18, 2))   AS CopilotEur,
    CAST(SUM(CASE WHEN Product IN ('copilot', 'ghec') THEN Eur END)
         AS decimal(18, 2))                                     AS FullyLoadedEur,
    CAST(SUM(CASE WHEN Product = 'copilot' THEN Eur END)
         / NULLIF(SUM(CASE WHEN Product = 'copilot' AND Unit = 'license' THEN UserMonths END), 0)
         AS decimal(18, 2))                                     AS CopilotEurPerDeveloper,
    CAST(SUM(CASE WHEN Product = 'copilot' THEN Eur END)
         / NULLIF(SUM(CASE WHEN Product = 'copilot' AND Unit = 'license' THEN UserMonths END), 0)
         + SUM(CASE WHEN Product = 'ghec' THEN Eur END)
         / NULLIF(SUM(CASE WHEN Product = 'ghec' AND Unit = 'license' THEN UserMonths END), 0)
         AS decimal(18, 2))                                     AS FullyLoadedEurPerDeveloper,
    CAST(SUM(CASE WHEN Product = 'ghec' AND Unit = 'license' THEN UserMonths END)
         AS decimal(18, 2))                                     AS EnterpriseUserMonths,
    CAST(SUM(CASE WHEN Product = 'ghec' THEN Eur END) AS decimal(18, 2))      AS EnterpriseEur,
    CAST(SUM(CASE WHEN Product = 'ghec' THEN Eur END)
         / NULLIF(SUM(CASE WHEN Product = 'ghec' AND Unit = 'license' THEN UserMonths END), 0)
         AS decimal(18, 2))                                     AS EnterpriseEurPerSeat,
    -- The current month is still accruing. Without this flag a mid-month figure sits in a trend
    -- beside full months and reads as a collapse in spend rather than as an incomplete month.
    CASE WHEN MonthStart = DATEFROMPARTS(YEAR(SYSUTCDATETIME()), MONTH(SYSUTCDATETIME()), 1)
         THEN 1 ELSE 0 END                                      AS IsPartialMonth
FROM monthly
GROUP BY MonthStart;
GO

-- ---------------------------------------------------------------------------------------------
-- Idle seats, priced.
--
-- Priced at the **fully loaded** rate, because that is what the seat costs to keep. Reclaiming a
-- Copilot seat from someone who has not touched it in 28 days saves the Copilot licence; whether
-- it also saves the GHEC seat depends on whether that person still needs GitHub at all, so both
-- figures are reported and the caller decides which one to act on.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubIdleSeatWaste AS
WITH latest AS (
    SELECT MAX(DateKey) AS DateKey FROM panel.FactLicense WHERE SurfaceKey = 1
),
seats AS (
    SELECT
        l.PrincipalKey,
        l.LastActivityDate,
        CASE WHEN l.LastActivityDate IS NULL
               OR l.LastActivityDate < DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
             THEN 1 ELSE 0 END AS IsIdle
    FROM panel.FactLicense l
    JOIN latest ON latest.DateKey = l.DateKey
    WHERE l.SurfaceKey = 1 AND l.Assigned = 1
),
rate AS (
    SELECT TOP 1 CopilotEurPerDeveloper, FullyLoadedEurPerDeveloper
    FROM panel.vw_Kpi_GitHubCostPerDeveloper
    ORDER BY MonthStart DESC
)
SELECT
    (SELECT COUNT(*) FROM seats)                                        AS SeatsAssigned,
    (SELECT SUM(IsIdle) FROM seats)                                     AS SeatsIdle28d,
    r.CopilotEurPerDeveloper,
    r.FullyLoadedEurPerDeveloper,
    CAST((SELECT SUM(IsIdle) FROM seats) * r.CopilotEurPerDeveloper AS decimal(18, 2))
        AS CopilotWasteEurPerMonth,
    CAST((SELECT SUM(IsIdle) FROM seats) * r.FullyLoadedEurPerDeveloper AS decimal(18, 2))
        AS FullyLoadedWasteEurPerMonth
FROM rate r;
GO

-- ---------------------------------------------------------------------------------------------
-- Per-person, per-model usage — the dataset the cost grid pivots both ways.
--
-- Credits are metered per user per day and **never per model**, so the euro figure against a model
-- is modelled rather than measured. It is weighted by GitHub's own premium-request multipliers,
-- which is what converts a request into credits, and then scaled so each user-day's parts sum to
-- the credits actually billed for that user-day. The parts therefore always reconcile to a real
-- number, and no euro appears that was not charged.
--
-- Two honesty mechanisms are built in:
--
--   * `Model = '(unattributed)'` carries credits burned on a day with no model activity recorded.
--     Without it the modelled parts would quietly fall short of the actual total.
--   * `UsesDefaultMultiplier` marks a model with no configured multiplier, which falls back to
--     1.0. With every multiplier at 1.0 the attribution degenerates into a plain activity share —
--     the assumption that an expensive model costs the same as a cheap one — so a view that hid
--     the fallback would present a guess as a calculation.
--
-- The row grain is (Date, Principal, Model) and every measure on it is **additive**, so grouping
-- by person or by model is a safe rollup. AcceptanceRate is the exception and is deliberately not
-- a column: derive it as SUM(Acceptances) / SUM(Generations) over whatever is displayed, never by
-- averaging a per-row rate.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubUsageByUserModel AS
WITH activity AS (
    SELECT
        u.DateKey,
        u.PrincipalKey,
        u.Model,
        SUM(u.Interactions) AS Interactions,
        SUM(u.Generations)  AS Generations,
        SUM(u.Acceptances)  AS Acceptances,
        SUM(u.LocAccepted)  AS LocAccepted
    FROM panel.FactUsageDetail u
    WHERE u.SurfaceKey = 1 AND u.Dimensions = 'model_feature' AND u.Model IS NOT NULL
    GROUP BY u.DateKey, u.PrincipalKey, u.Model
),
weighted AS (
    SELECT
        a.*,
        COALESCE(m.Multiplier, 1.0) AS Multiplier,
        CASE WHEN m.Multiplier IS NULL THEN 1 ELSE 0 END AS UsesDefaultMultiplier,
        a.Interactions * COALESCE(m.Multiplier, 1.0) AS Weight
    FROM activity a
    JOIN panel.DimDate d ON d.DateKey = a.DateKey
    OUTER APPLY (
        SELECT TOP 1 x.Multiplier FROM panel.DimModelMultiplier x
        WHERE x.Model = a.Model AND x.ValidFrom <= d.[Date]
        ORDER BY x.ValidFrom DESC
    ) m
),
credits AS (
    SELECT c.DateKey, c.PrincipalKey, SUM(c.Quantity) AS Credits
    FROM panel.FactConsumption c
    WHERE c.SurfaceKey = 1 AND c.Unit = 'copilot_credit' AND c.Grain = 'principal'
    GROUP BY c.DateKey, c.PrincipalKey
),
-- What one credit lists at, observed from the bill rather than configured.
--
-- Taken as gross over quantity on the tenant's own billed credit lines, so it is the price GitHub
-- actually applied — no rate card to drift out of date. Averaged over the month because the daily
-- lines are not always present, and the list price does not move within a month.
--
-- Gross, deliberately, not net. Net is zero for every credit absorbed by the included allowance,
-- which would price a heavy month at nothing and erase exactly the signal worth watching. What
-- this column answers is "what is this consumption worth", not "what appeared on the invoice";
-- the invoice question is vw_Kpi_GitHubCreditAllowance's, and it is reported there.
creditPrice AS (
    SELECT
        DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1) AS MonthStart,
        SUM(f.CostGross) / NULLIF(SUM(f.Quantity), 0)     AS GrossPerCredit,
        MAX(fx.EurPer1)                                   AS EurPer1
    FROM panel.FactConsumption f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    OUTER APPLY (
        SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
        WHERE x.Currency = f.Currency AND x.ValidFrom <= d.[Date]
        ORDER BY x.ValidFrom DESC
    ) fx
    WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed' AND f.Unit = 'copilot_credit'
    GROUP BY DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1)
),
-- How much of a given day's burn the included allowance absorbed.
--
-- Observed from the bill, not assumed: GitHub reports gross and discount per day, and the ratio
-- between them is the share the plan covered. The tenant's daily pattern shows why this is the
-- right level to read it at — the allowance behaves as a shared pool consumed in date order:
-- fully absorbed until it runs out mid-day, then fully charged, then absorbed again when a
-- seat's monthly cycle renews.
--
-- Applying the day's ratio to each person is therefore exact on every all-or-nothing day, which
-- is the large majority of them, and pro-rata only within the one or two days per month where the
-- pool ran dry partway. GitHub does not say whose request exhausted it, so no split can do better
-- — and the parts always sum to the amount actually invoiced.
dailyAbsorbed AS (
    SELECT
        f.DateKey,
        SUM(f.CostDiscount) / NULLIF(SUM(f.CostGross), 0) AS AbsorbedShare
    FROM panel.FactConsumption f
    WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed' AND f.Unit = 'copilot_credit'
    GROUP BY f.DateKey
),
totals AS (
    SELECT DateKey, PrincipalKey, SUM(Weight) AS TotalWeight FROM weighted
    GROUP BY DateKey, PrincipalKey
)
SELECT
    d.[Date],
    p.PrincipalId,
    p.Upn,
    p.ClaimedEmail,
    p.DisplayName,
    w.Model,
    w.Interactions,
    w.Generations,
    w.Acceptances,
    w.LocAccepted,
    CAST(COALESCE(c.Credits, 0) * w.Weight / NULLIF(t.TotalWeight, 0) AS decimal(18, 4))
        AS CreditsModelled,
    CAST(
        COALESCE(c.Credits, 0) * w.Weight / NULLIF(t.TotalWeight, 0)
        * cp.GrossPerCredit * cp.EurPer1 AS decimal(18, 2)
    ) AS CreditsEur,
    CAST(
        COALESCE(c.Credits, 0) * w.Weight / NULLIF(t.TotalWeight, 0)
        * cp.GrossPerCredit * cp.EurPer1 * da.AbsorbedShare AS decimal(18, 2)
    ) AS IncludedEur,
    CAST(
        COALESCE(c.Credits, 0) * w.Weight / NULLIF(t.TotalWeight, 0)
        * cp.GrossPerCredit * cp.EurPer1 * (1 - da.AbsorbedShare) AS decimal(18, 2)
    ) AS PaidEur,
    w.UsesDefaultMultiplier,
    0 AS IsUnattributed
FROM weighted w
JOIN totals t ON t.DateKey = w.DateKey AND t.PrincipalKey = w.PrincipalKey
JOIN panel.DimDate d ON d.DateKey = w.DateKey
JOIN panel.DimPrincipal p ON p.PrincipalKey = w.PrincipalKey
LEFT JOIN credits c ON c.DateKey = w.DateKey AND c.PrincipalKey = w.PrincipalKey
LEFT JOIN creditPrice cp
    ON cp.MonthStart = DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1)
LEFT JOIN dailyAbsorbed da ON da.DateKey = w.DateKey

UNION ALL

-- Credits burned on a user-day with no model activity recorded. Real spend that belongs to nobody
-- in particular; dropping it would make the modelled parts silently understate the total.
SELECT
    d.[Date],
    p.PrincipalId,
    p.Upn,
    p.ClaimedEmail,
    p.DisplayName,
    '(unattributed)' AS Model,
    0, 0, 0, 0,
    CAST(c.Credits AS decimal(18, 4)) AS CreditsModelled,
    CAST(c.Credits * cp.GrossPerCredit * cp.EurPer1 AS decimal(18, 2)) AS CreditsEur,
    CAST(c.Credits * cp.GrossPerCredit * cp.EurPer1 * da.AbsorbedShare AS decimal(18, 2))
        AS IncludedEur,
    CAST(c.Credits * cp.GrossPerCredit * cp.EurPer1 * (1 - da.AbsorbedShare) AS decimal(18, 2))
        AS PaidEur,
    0 AS UsesDefaultMultiplier,
    1 AS IsUnattributed
FROM credits c
JOIN panel.DimDate d ON d.DateKey = c.DateKey
JOIN panel.DimPrincipal p ON p.PrincipalKey = c.PrincipalKey
LEFT JOIN creditPrice cp
    ON cp.MonthStart = DATEFROMPARTS(YEAR(d.[Date]), MONTH(d.[Date]), 1)
LEFT JOIN dailyAbsorbed da ON da.DateKey = c.DateKey
LEFT JOIN totals t ON t.DateKey = c.DateKey AND t.PrincipalKey = c.PrincipalKey
WHERE c.Credits > 0 AND COALESCE(t.TotalWeight, 0) = 0;
GO

-- ---------------------------------------------------------------------------------------------
-- Unit economics: what the spend bought.
--
-- Deliberately conservative about what counts as value. Accepted lines is the least arguable
-- output measure GitHub reports, and it is still a proxy — accepted code is not necessarily kept
-- code. Reported per 1,000 lines because the per-line figure rounds to nothing at this scale.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_GitHubUnitEconomics AS
WITH window28 AS (
    SELECT
        SUM(e.LocAccepted)    AS LocAccepted,
        SUM(e.Generations)    AS Generations,
        SUM(e.Acceptances)    AS Acceptances,
        COUNT(DISTINCT CASE WHEN e.ActiveUsersDaily > 0 THEN e.DateKey END) AS ActiveDays
    FROM panel.vw_Kpi_GitHubEngagementDaily e
    WHERE e.[Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
),
spend AS (
    SELECT
        SUM(f.Cost * fx.EurPer1) AS TotalEur,
        SUM(CASE WHEN f.Product = 'copilot' THEN f.Cost * fx.EurPer1 END) AS CopilotEur
    FROM panel.FactConsumption f
    JOIN panel.DimDate d ON d.DateKey = f.DateKey
    OUTER APPLY (
        SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
        WHERE x.Currency = f.Currency AND x.ValidFrom <= d.[Date]
        ORDER BY x.ValidFrom DESC
    ) fx
    WHERE f.SurfaceKey = 1 AND f.CostSource = 'billed'
      AND d.[Date] >= DATEADD(day, -28, CAST(SYSUTCDATETIME() AS date))
)
SELECT
    CAST(s.CopilotEur AS decimal(18, 2))                        AS CopilotEur28d,
    CAST(s.TotalEur AS decimal(18, 2))                          AS FullyLoadedEur28d,
    w.LocAccepted                                               AS LocAccepted28d,
    w.Acceptances                                               AS Acceptances28d,
    CAST(s.CopilotEur * 1000.0 / NULLIF(w.LocAccepted, 0) AS decimal(18, 2))
        AS CopilotEurPer1kLinesAccepted,
    CAST(s.TotalEur * 1000.0 / NULLIF(w.LocAccepted, 0) AS decimal(18, 2))
        AS FullyLoadedEurPer1kLinesAccepted,
    CAST(w.Acceptances * 1.0 / NULLIF(w.Generations, 0) AS decimal(9, 4)) AS AcceptanceRate
FROM window28 w CROSS JOIN spend s;
GO
