# GitHub premium-request multipliers

`config/rates.json → modelMultipliers` is **empty on purpose**, and until it is filled in the
panel marks every model with `UsesDefaultMultiplier = 1`.

## Why it is empty

Credits are metered per user per day and never per model, so a euro figure against a model has to
be modelled. The panel weights each model's activity by its premium-request multiplier — the
number GitHub itself uses to convert a request into credits — and then scales the result so each
user-day's parts sum to the credits actually billed.

That makes the multiplier a **pricing input**. Guessed multipliers would produce a euro figure per
model that looks calculated, reconciles perfectly against the real total, and is wrong — the worst
combination available. So none are shipped.

## What happens meanwhile

A model with no configured multiplier falls back to `1.0`. With every multiplier at `1.0` the
attribution degenerates into a plain **activity share**: it assumes an expensive model costs the
same per request as a cheap one, which is false — premium models can cost several times more.

The totals stay correct either way. Only the split between models is affected, and every affected
row is flagged so the panel can say so rather than implying precision it does not have.

## Filling it in

Take the multipliers from GitHub's published premium-request table for your plan, then:

```jsonc
"modelMultipliers": [
  { "model": "gpt-5.3-codex",    "multiplier": 1.0,  "validFrom": "2026-01-01" },
  { "model": "claude-opus-4.5",  "multiplier": 10.0, "validFrom": "2026-01-01" }
]
```

`npm run config:sync` loads them. The `model` value must match the string in the usage report
exactly — check `SELECT DISTINCT Model FROM panel.FactUsageDetail` for the list actually in use.

Entries are dated and additive: add a new `validFrom` when GitHub changes a multiplier rather than
editing the old row, or past months silently re-price.
