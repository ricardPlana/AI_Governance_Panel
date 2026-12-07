-- 0012_claimed_email — keep an address a person typed apart from one a directory vouches for.
--
-- The GitHub collector stored each seat holder's **profile email** as `DimPrincipal.Upn`, and
-- `vw_PersonIdentity` merged people across surfaces on that column. The profile email is
-- user-editable: anyone holding a seat could type a colleague's corporate address and have their
-- seat, activity and spend attributed to that colleague on the per-person pages — the very pages a
-- reclaim decision is taken from.
--
-- `Upn` now means what its name says: an address issued by an identity provider (Entra, via
-- Microsoft 365 or Dataverse). A self-asserted address goes in `ClaimedEmail`, and
-- `vw_PersonIdentity` decides separately whether a claim is strong enough to link on.
--
-- Existing GitHub rows are moved across rather than re-collected, so the fix takes effect on
-- migrate instead of on the next seats run.

IF COL_LENGTH('panel.DimPrincipal', 'ClaimedEmail') IS NULL
ALTER TABLE panel.DimPrincipal ADD ClaimedEmail nvarchar(320) NULL;
GO

-- SurfaceKey 1 is GitHubCopilot (0001_initial.sql). It is the only surface whose collector ever
-- wrote a self-asserted address into Upn.
UPDATE panel.DimPrincipal
SET ClaimedEmail = COALESCE(ClaimedEmail, Upn),
    Upn = NULL
WHERE SurfaceKey = 1 AND Upn IS NOT NULL;
GO
