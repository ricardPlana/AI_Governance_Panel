-- People across surfaces — "who holds what, and do they need all of it".
--
-- The surfaces do not share an identity namespace: GitHub returns a login and a numeric account
-- id, Microsoft 365 returns a UPN. `DimPrincipal.PersonKey` was reserved for bridging them and is
-- still unset, because nothing in the Copilot payloads bridges them.
--
-- What bridges them here is the seat holder's **profile email**, collected from `/users/{login}`.
-- The authoritative route — the SAML NameId — needs a `read:enterprise` token, and SCIM is refused
-- outright, so this is what is available. It is **user-editable**: anyone holding a seat can type
-- a colleague's address. It is therefore stored as `ClaimedEmail`, apart from `Upn` (an address an
-- identity provider issued), and a claim links two surfaces only when it is strong enough:
--
--   1. it names an address the directory knows — a non-pseudonymized UPN on another surface, or a
--      licence holder in `FactTenantProduct`. A made-up or personal address links nothing.
--   2. no other account on the same surface claims the same address. Two GitHub accounts naming
--      one person is a conflict, and **neither** links: the panel cannot tell the real one from
--      the copy, and guessing would hand one person's spend to the other.
--
-- What this cannot catch is someone claiming a colleague who holds no seat of their own. On
-- GitHub Enterprise Managed Users (which a ghe.com tenant is) the profile email is provisioned by
-- Entra and users cannot change it, which closes that gap; the SAML route would close it anywhere.
--
-- A wrong merge attributes one person's spend to another; two rows for one human is merely untidy,
-- and visible. `LinkStatus` says which case each principal is in, so a conflict is shown rather
-- than silently left unlinked.

-- ---------------------------------------------------------------------------------------------
-- One identity per human, as far as the data can honestly tell.
--
-- Falls back to a per-surface key when nothing links, so an unlinkable principal is still a
-- person — just a person known on one surface only.
--
-- LinkStatus:  directory  the principal's own UPN, issued by an identity provider
--              claimed    a self-asserted address that passed both checks above
--              conflict   a self-asserted address another account on the surface also claims
--              unmatched  a self-asserted address the directory does not know
--              none       no address at all
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_PersonIdentity AS
WITH directory AS (
    SELECT LOWER(Upn) AS Email
    FROM panel.DimPrincipal
    WHERE NULLIF(Upn, '') IS NOT NULL AND IsPseudonymized = 0
    UNION
    SELECT LOWER(Upn) FROM panel.FactTenantProduct WHERE NULLIF(Upn, '') IS NOT NULL
),
claims AS (
    SELECT
        PrincipalKey,
        LOWER(LTRIM(RTRIM(ClaimedEmail))) AS Email,
        COUNT(*) OVER (PARTITION BY SurfaceKey, LOWER(LTRIM(RTRIM(ClaimedEmail)))) AS Claimants
    FROM panel.DimPrincipal
    WHERE NULLIF(Upn, '') IS NULL AND NULLIF(LTRIM(RTRIM(ClaimedEmail)), '') IS NOT NULL
),
resolved AS (
    SELECT
        p.PrincipalKey,
        p.SurfaceKey,
        p.PrincipalId,
        CASE
            WHEN NULLIF(p.Upn, '') IS NOT NULL THEN LOWER(p.Upn)
            WHEN c.Claimants = 1 AND d.Email IS NOT NULL THEN c.Email
        END AS LinkedEmail,
        CASE
            WHEN NULLIF(p.Upn, '') IS NOT NULL THEN 'directory'
            WHEN c.Email IS NULL THEN 'none'
            WHEN c.Claimants > 1 THEN 'conflict'
            WHEN d.Email IS NULL THEN 'unmatched'
            ELSE 'claimed'
        END AS LinkStatus
    FROM panel.DimPrincipal p
    LEFT JOIN claims c ON c.PrincipalKey = p.PrincipalKey
    LEFT JOIN directory d ON d.Email = c.Email
)
SELECT
    PrincipalKey,
    SurfaceKey,
    COALESCE(LinkedEmail, CONCAT('surface:', SurfaceKey, ':', PrincipalId)) AS PersonId,
    CASE WHEN LinkedEmail IS NULL THEN 0 ELSE 1 END AS HasEmail,
    LinkStatus
FROM resolved;
GO

-- ---------------------------------------------------------------------------------------------
-- Every licence a person holds, one row per person per surface.
--
-- `ActivityBand` is the traffic light: active within 7 days, within 28, or beyond — and `unknown`
-- when the surface has never reported activity for that seat, which is not the same as stale. A
-- seat assigned yesterday that nobody has used yet is not evidence of waste.
--
-- Cost is the surface's configured licence rate, which for GitHub is the Copilot seat alone. That
-- is deliberate: this view exists to support a reclaim decision, and reclaiming a Copilot seat
-- saves the Copilot licence. Whether the platform seat underneath it can also go is a separate
-- question, answered by vw_Kpi_GitHubCostPerDeveloper.
-- ---------------------------------------------------------------------------------------------
CREATE OR ALTER VIEW panel.vw_Kpi_PersonLicences AS
WITH latest AS (
    SELECT SurfaceKey, MAX(DateKey) AS DateKey FROM panel.FactLicense GROUP BY SurfaceKey
),
held AS (
    SELECT
        i.PersonId,
        s.SurfaceName,
        p.PrincipalId,
        p.DisplayName,
        p.Upn,
        p.ClaimedEmail,
        i.LinkStatus,
        p.IsPseudonymized,
        l.LastActivityDate,
        DATEDIFF(day, l.LastActivityDate, CAST(SYSUTCDATETIME() AS date)) AS DaysSinceActivity,
        CAST(r.RatePerUnit * fx.EurPer1 AS decimal(18, 2)) AS MonthlyEur
    FROM panel.FactLicense l
    JOIN latest ON latest.SurfaceKey = l.SurfaceKey AND latest.DateKey = l.DateKey
    JOIN panel.DimSurface s ON s.SurfaceKey = l.SurfaceKey
    JOIN panel.DimPrincipal p ON p.PrincipalKey = l.PrincipalKey
    JOIN panel.vw_PersonIdentity i ON i.PrincipalKey = l.PrincipalKey
    OUTER APPLY (
        SELECT TOP 1 ur.RatePerUnit, ur.Currency
        FROM panel.DimUnitRate ur
        WHERE ur.SurfaceKey = l.SurfaceKey AND ur.Unit = 'license'
          AND ur.ValidFrom <= CAST(SYSUTCDATETIME() AS date)
        ORDER BY ur.ValidFrom DESC
    ) r
    OUTER APPLY (
        SELECT TOP 1 x.EurPer1 FROM panel.DimFxRate x
        WHERE x.Currency = r.Currency AND x.ValidFrom <= CAST(SYSUTCDATETIME() AS date)
        ORDER BY x.ValidFrom DESC
    ) fx
    WHERE l.Assigned = 1
)
SELECT
    h.PersonId,
    -- A name if any surface knows one, then an address, then the surface identifier. A person
    -- concealed on one surface and named on another should read as the named one.
    COALESCE(
        MAX(h.DisplayName) OVER (PARTITION BY h.PersonId),
        MAX(h.Upn) OVER (PARTITION BY h.PersonId),
        h.PrincipalId
    ) AS PersonLabel,
    h.SurfaceName,
    h.PrincipalId,
    h.DisplayName,
    h.Upn,
    h.ClaimedEmail,
    h.LinkStatus,
    h.IsPseudonymized,
    h.LastActivityDate,
    h.DaysSinceActivity,
    CASE
        WHEN h.LastActivityDate IS NULL THEN 'unknown'
        WHEN h.DaysSinceActivity <= 7 THEN 'green'
        WHEN h.DaysSinceActivity <= 28 THEN 'amber'
        ELSE 'red'
    END AS ActivityBand,
    h.MonthlyEur,
    COUNT(*) OVER (PARTITION BY h.PersonId)      AS LicencesHeld,
    SUM(h.MonthlyEur) OVER (PARTITION BY h.PersonId) AS PersonMonthlyEur,
    -- Someone holding more than one AI licence is the case worth reviewing: two subscriptions,
    -- possibly one job.
    CASE WHEN COUNT(*) OVER (PARTITION BY h.PersonId) > 1 THEN 1 ELSE 0 END AS HoldsMultiple
FROM held h;
GO
