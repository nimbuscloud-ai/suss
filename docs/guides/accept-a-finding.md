---
title: Accept a finding
description: Paste the rule suss prints under a finding into .sussignore, give it a reason, and the run stops failing on it while the finding stays visible.
---

# Accept a finding

Some findings are true and you accept them anyway, such as a status the caller deliberately leaves to a retry it already has. Paste the rule suss prints under the finding into a `.sussignore` file, and give it a reason.

`check` prints the rule for you:

```
[WARNING] unhandledProviderCase
  Provider produces status 429 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:5)
  consumer: src/reports.ts::loadReport (src/reports.ts:1)
  boundary: hono (http) GET /reports/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /reports/{id}"
      provider: { transitionId: "get:response:429:e48b52c" }
      reason: TODO say why you accept this
```

Paste it under `rules:` and replace the reason with yours:

```yaml
# .sussignore
version: 1
rules:
  - kind: unhandledProviderCase
    boundary: "GET /reports/{id}"
    provider: { transitionId: "get:response:429:e48b52c" }
    reason: the nightly batch is the only caller and the scheduler retries the whole job
```

Run `check` again. The finding is still there, marked, with your reason under it, and it no longer counts toward the exit code:

```
[WARNING, suppressed] unhandledProviderCase
  Provider produces status 429 but no consumer branch handles it
  suppressed (mark): the nightly batch is the only caller and the scheduler retries the whole job
  provider: src/api.ts::get (src/api.ts:5)
  consumer: src/reports.ts::loadReport (src/reports.ts:1)
  boundary: hono (http) GET /reports/:id
```

### One cause at many routes

When one middleware or filter gives the same finding at many routes, `check` prints it once and the rule under it has no `boundary` line. Pasting it accepts the finding at every one of those routes.

To accept it at one route only, add that route's `boundary` to the rule. See [One cause at many boundaries](/reference/cli/check#one-cause-at-many-boundaries).

## File location

Most people keep it at the project root, beside `package.json`. suss walks up from a starting directory until it finds one:

| Command | Where the search starts |
|---|---|
| `suss check`, which reads the project first | The working directory |
| `suss check --dir summaries/` | Inside `summaries/` |
| `suss check provider.json consumer.json` | The working directory |

Every search stops at the first directory that has a `package.json` or a `.git` in it. suss never picks up a file from a parent project.

A summaries folder outside your project, such as a temporary folder in CI, has neither of those above it. When suss doesn't find a file there, it searches again from the working directory.

With `--since` or `--base`, the same file applies to both runs that suss compares. The MCP server searches from the root of the project it serves.

In each directory suss takes the first of these it finds:

1. `.sussignore` (parsed as YAML)
2. `.sussignore.yml`
3. `.sussignore.yaml`
4. `.sussignore.json`

All four work the same way, and the rest of the docs call the file `.sussignore`. The hint `check` prints under a finding says `.sussignore.yml`, and `suss init` writes `.sussignore.json`.

suss reads a `.sussignore.json` in the summaries directory as suppression config and doesn't load it as summaries.

Two flags override the search. `--sussignore <path>` points at a file directly. `--no-suppressions` ignores every file. Use it to see what the run would report with an empty list.

## Effects

A rule's `effect` sets what happens when it matches. The default is `mark`.

| Effect | In the report | In the exit code |
|---|---|---|
| `mark` | shown, tagged `suppressed (mark)` with the reason | no |
| `downgrade` | shown one severity lower, with both severities printed | yes, at the lower severity |
| `hide` | removed from the report and from `--json` | no |

Use `downgrade` while a fix is planned. The finding still shows up, and it stops blocking the build:

```yaml
version: 1
rules:
  - kind: unhandledProviderCase
    boundary: "GET /reports/{id}"
    provider: { transitionId: "get:response:429:e48b52c" }
    effect: downgrade
    reason: a retry on 429 is planned for next sprint; keep the finding visible until then
```

```
[INFO, downgraded from WARNING] unhandledProviderCase
  Provider produces status 429 but no consumer branch handles it
  suppressed (downgrade): a retry on 429 is planned for next sprint; keep the finding visible until then
```

`error` drops to `warning`, `warning` to `info`, and `info` stays where it is. `--fail-on` still counts a downgraded finding, at its new severity.

`hide` takes the finding out of the output entirely, `--json` included, and it disappears from every dashboard and every reviewer's report. `mark` is the better default.

## Fields

```yaml
version: 1
rules:
  - kind: deadConsumerBranch
    boundary: "GET /pet/{petId}"
    consumer:
      transitionId: ct-500
    effect: hide
    reason: |
      Upstream returns 500 only in the force-majeure case, which generic
      retry middleware handles rather than this call site.
```

| Field | Required | Notes |
|---|---|---|
| `version` | yes | Always `1`. A file without it doesn't load, and `check` prints the line to add. |
| `kind` | see matching | Any behavioral or intent finding kind. The [findings catalog](/reference/findings) lists them. An unknown kind is rejected when the file loads. |
| `boundary` | see matching | `"METHOD /path"`, with `:id` and `{id}` both accepted, or a non-REST key verbatim (`"fn:@acme/api::getUser"`, `"gql:Query.user"`). A store is its engine and container, such as `"postgresql:users"`. |
| `consumer.transitionId` | optional | Matches the consumer side's branch. |
| `consumer.summary` | optional | `${file}::${name}` for the consumer side. |
| `consumer.field` | optional | Matches the field the finding is about, as the consumer's code spells it. |
| `provider.transitionId` | optional | Matches the provider side's branch. A finding about a status the provider produces puts its id here, not on the consumer. |
| `provider.summary` | optional | `${file}::${name}` for the provider side. Also matches a contributor listed in `sources` when two identical findings were collapsed. |
| `provider.field` | optional | Matches the field the finding is about, as the provider's code spells it. |
| `scenario` | optional | The title of one PRD scenario. Matches only intent findings about that scenario. |
| `deployments` | optional | The deployments, by the names `not declared by:` lists, that an environment variable finding is accepted for. The finding is still reported for any deployment the list leaves out. Without it, the rule covers every deployment. |
| `scope` | optional, default `narrow` | `broad` allows a rule with only a `kind` or only a `boundary`. |
| `reason` | yes | Free text. It shows in the report next to the suppressed finding. |
| `effect` | optional, default `mark` | `mark`, `downgrade` or `hide`. |

suss rejects any other key, and there is no `expires`.

## Matching

A finding matches a rule when every field the rule states equals the finding's. Fields the rule leaves out match anything, and there is no wildcard syntax: `boundary: "GET /legacy/*"` matches a route literally spelled `/legacy/*`, not everything under `/legacy`.

The first rule that matches wins, so order matters when two rules overlap.

A narrow rule, which is the default, needs `kind` plus one of `boundary`, `scenario`, `consumer.transitionId` or `provider.transitionId`. The rule suss prints always satisfies that, because it identifies the transition on whichever side has one.

A finding between two declarations of a table has no transition. Its rule gives the store as the boundary and the column's field on one side:

```yaml
    - kind: boundaryShapeMismatch
      boundary: "postgresql:attachments"
      consumer: { field: "blobId" }
      reason: TODO say why you accept this
```

suss doesn't print a rule for a finding with neither a transition nor a field on either side, since `kind` plus `boundary` would silence every other finding of that kind on that boundary.

For a whole category, `scope: broad` opts in to a rule keyed on `kind` alone:

```yaml
version: 1
rules:
  - kind: lowConfidence
    scope: broad
    effect: mark
    reason: low-confidence meta-findings are informational; inspect still shows them
```

A broad rule also silences regressions in that category later on. Its `reason` is all anyone will have to go on.

### Intent findings

Intent findings from `suss check --intent` take the same rules. `kind` and `boundary` match the same way; `consumer` and `provider` never match an intent finding, which has neither side.

A PRD scenario finding that doesn't resolve to a boundary is keyed `prd:<title>`. Match it on that string or with `scope: broad`.

That key covers every scenario in the PRD. A rule on it alone also accepts a scenario somebody adds next month. Give the scenario's title under `scenario` to accept that one and leave the rest reported:

```yaml
version: 1
rules:
  - kind: coveringTestSkipped
    boundary: "prd:Cancel an order"
    scenario: cancelled twice
    reason: The test is skipped until the payment sandbox is back.
```

A rule that sets `scenario` never matches a behavioral finding, which isn't about a scenario.

## Stale rules

Rules don't expire. What changes under a rule is the transition id. suss builds that id from the enclosing function's name, the terminal kind, the status and a hash of the branch's conditions.

| You change | The id | The rule |
|---|---|---|
| The body of a branch | stays the same | still matches |
| The function's name, the status, or a guard | is new | stops matching, and the finding comes back so you can look at the branch again |

### Deploy template summaries

A rule that points at a summary read from a deploy template can also behave unexpectedly. The name of one of those summaries includes the document's path, as in `cloudformation:services/orders/template.yaml::GetOrders`.

A rule written the older way, with the file name alone, still matches, and it matches every document that reader reads with that file name. suss prints a note on stderr when that happens. Write the full path to tie the rule to one document.

## Maintenance

Keep the list short and review it from time to time. The next maintainer has to read every finding you accept.

- **Write the reason for a stranger.** "legacy" doesn't tell them anything. "the load balancer is the only caller and it doesn't read the body" tells them why you accepted it.
- **Audit with `--no-suppressions`.** It reports everything the rules currently remove. Run it before a release, or whenever the file has grown.
- **Delete the rule with the fix.** When the migration ships or the endpoint goes away, delete the rule too. suss doesn't remind you, so do it in the pull request that does the work.
- **Watch the count.** A suppressed finding is still in the report and still in `--json`, where CI can count them and publish the number. If that number only ever goes up, the list needs attention.

If you can't write a reason, fix the finding instead. Suppress only drift you've decided to live with. If you aren't ready for a whole severity yet, use `--fail-on error`.
