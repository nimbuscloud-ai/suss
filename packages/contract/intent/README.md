# @suss/contract-intent

Reader for team-authored intent documents (`*.intent.{yaml,yml,json}`), product requirement scenarios (`*.prd.{yaml,yml,json}`), and pre-change behavior lists in YAML or JSON.

```sh
suss check --dir summaries/ --intent intent/
suss intent outcomes --from intent/
suss intent check changes.yaml --before .suss/before --after .suss/after
```

Intent documents aren't passed to `suss contract --from`; `suss check --intent` and `suss intent` read them directly and compare them against extracted code summaries.

```yaml
# intent/users.intent.yaml
kind: boundary
name: users-lookup
purpose: Look up a user profile by id.
audience: web client
source: author

boundary:
  transport: http
  semantics: rest
  method: GET
  path: /users/:id

transitions:
  - id: found
    when: user exists
    response:
      status: 200
      body:
        properties:
          id: { type: string }
          fullName: { type: string }
  - id: not-found
    when: user is missing
    response:
      status: 404
```

## What suss reads

| You write | suss records |
|---|---|
| `kind: boundary` in `*.intent.{yaml,yml,json}` | a boundary intent for `rest`, `function-call`, `message-bus`, `storage`, or `unit-invocation`, with `receives` input shapes, `always` effects, and `transitions` (`response`, `returns`, `throws`, `exits`, `results`) |
| `kind: prd` in `*.prd.{yaml,yml,json}` | product scenarios (`when` / `expect`) linking to boundary outcomes via `link: <intent>.<outcome>` or to covering test summaries via `coveredBy` and `about` |
| a recursive `intent/` directory | walks `*.intent.*` and `*.prd.*` files in sorted order, recording source line numbers for each transition `id` and rejecting uncurated `source: inferred` drafts that still have blank `purpose` or `audience` fields |
| a change list (`asked` and `changes` with `adds`, `changes`, `removes`, `explained`) | parses pre-change behavior declarations for `suss intent check` and `suss intent keep`, reporting every schema error at once on invalid lists |

## Options

From Node, `@suss/contract-intent` exports:

- `loadIntentFile(filepath)` and `loadIntentDoc(raw)` to validate and convert a single boundary or PRD document.
- `loadIntentDirectory(dir)` (throws listing all uncurated drafts and broken files) and `readIntentDirectory(dir)` (fills draft blanks with placeholders so `suss intent outcomes` can list unsettled draft IDs separately).
- `loadChangeListFile(filepath)` (throws `ChangeListRejected` with structured `{ path, message }` problems when a change list fails validation).

## What it can't read

- Files inside an intent directory that aren't named `*.intent.{yaml,yml,json}` or `*.prd.{yaml,yml,json}` are ignored during directory walks.
- Boundary blocks don't support GraphQL resolvers, `runtime-config` reads, or metrics yet, and standalone `semantics: storage` boundary blocks report `unkeyableBoundary` (declare store reads and writes under `results` on the route, consumer, or function boundary that touches the store instead).
- Transition `id` scalars written as YAML `*alias` references don't record a source line number in `outcomeLines`.

## More

- [Design notes](./DESIGN.md)
- [Intent format](../../../docs/reference/intent-format.md)
- [Check against your intent](../../../docs/guides/check-against-intent.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-intent.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
