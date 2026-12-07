-- 0003_foundry_units — make room for Azure AI Foundry.
--
-- Two extensions, both deliberate modelling decisions rather than conveniences.
--
-- 1. `billed_cost` as a unit.
--    Cost Management reports money per resource per day. It does not, and cannot, split that
--    figure across prompt and generated tokens. So a billed amount cannot ride on a token row —
--    it is its own observation, with Quantity carrying the native amount and CostSource='billed'.
--    This is what lets §5.1 sum CostEur uniformly across surfaces that meter completely
--    differently: only billed rows carry money, so the sum cannot double-count.
--
-- 2. `Azure` as an agent source.
--    A Foundry deployment is a named non-human consumer of tokens, which is exactly what DimAgent
--    models. Giving deployments their own dimension would duplicate the ownership, environment
--    and inventory columns already there, and would leave §5.7's agent inventory blind to the
--    largest token consumer in the estate. Grain='agent' therefore covers deployments, and §5.6's
--    "per deployment" view is an ordinary agent drill-down.
--
--    The trade is that "agent" now spans Copilot Studio agents and model deployments. That is
--    accurate — both are non-human actors the organization is accountable for — but it means
--    agent counts must be read per Source, not in aggregate.
--
-- Existence is checked against sys.check_constraints rather than OBJECT_ID('CK_...'), because a
-- bare constraint name resolves against the *default* schema (dbo) and returns NULL for anything
-- living in `panel` — which silently skips the DROP and makes the subsequent ADD collide.

IF EXISTS (SELECT 1 FROM sys.check_constraints
           WHERE name = 'CK_FactConsumption_Unit'
             AND parent_object_id = OBJECT_ID('panel.FactConsumption'))
    ALTER TABLE panel.FactConsumption DROP CONSTRAINT CK_FactConsumption_Unit;
GO

ALTER TABLE panel.FactConsumption ADD CONSTRAINT CK_FactConsumption_Unit
    CHECK (Unit IN (
        'premium_request',
        'copilot_credit',
        'token_in',
        'token_out',
        'prompt',
        'license',
        'session',
        'billed_cost'
    ));
GO

IF EXISTS (SELECT 1 FROM sys.check_constraints
           WHERE name = 'CK_DimAgent_Source'
             AND parent_object_id = OBJECT_ID('panel.DimAgent'))
    ALTER TABLE panel.DimAgent DROP CONSTRAINT CK_DimAgent_Source;
GO

ALTER TABLE panel.DimAgent ADD CONSTRAINT CK_DimAgent_Source
    CHECK (Source IN ('A365', 'Dataverse', 'Azure'));
GO

-- A billed row must say what it was billed in, or CostEur cannot be derived and the amount drops
-- silently out of every euro total.
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints
               WHERE name = 'CK_FactConsumption_Billed_Currency'
                 AND parent_object_id = OBJECT_ID('panel.FactConsumption'))
    ALTER TABLE panel.FactConsumption ADD CONSTRAINT CK_FactConsumption_Billed_Currency
        CHECK (CostSource <> 'billed' OR Currency IS NOT NULL);
GO
