# Design of `@suss/contract-intent`

The [README](./README.md) lists the files and entrypoints `@suss/contract-intent` loads.

## Separate IR and draft blank handling

Unlike `@suss/contract-openapi`, `@suss/contract-graphql`, and `@suss/contract-prisma`, which emit `BehavioralSummary[]` for the cross-boundary checker in `@suss/checker`, `@suss/contract-intent` validates raw YAML or JSON against `IntentDocSchema` in `@suss/intent-ir` and produces `IntentSummary` values (`BoundaryIntentSummary` and `PrdSummary`) consumed by `@suss/checker-intent`, plus `ChangeListSummary` values consumed by `suss intent check` and `suss intent keep`.

When `suss infer intent` or `suss infer prd` drafts documents from code, fields that require human authorship (`purpose`, `audience`, and scenario `when` / `expect`) are written blank with `source: "inferred"`. `validated` uses `blanksLeftEmpty` to distinguish uncurated drafts from schema syntax errors:

- `loadIntentDirectory` collects all uncurated drafts and malformed files across the directory in a single pass before throwing. Users see every file needing curation at once rather than fixing one file per run.
- `readIntentDirectory` retries rejected drafts through `fillBlanks`, returning `LoadedIntentDoc` records with `blanks` populated alongside `outcomeLines` (extracted via `YAML.LineCounter`) so `suss intent outcomes` can print settled and unsettled outcome IDs separately.
