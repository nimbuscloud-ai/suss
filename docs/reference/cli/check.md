---
title: suss check
description: Pair the two sides of every boundary and report where they disagree, with every flag, what a run prints, and the shape of the JSON report.
---

# `suss check`

`suss check` pairs the two sides of every boundary in your summaries and reports where they disagree. Look each finding up in [the findings catalog](/reference/findings), then fix the code, or paste the rule it prints to [accept the finding](/guides/accept-a-finding).

```
$ suss check --dir summaries/
Compared 2 of 3 boundaries.

  1 provider-side boundary has no client to compare against.
  Run the same command with --all to list them.

────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:7)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: hono (http) GET /orders/:reference
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /orders/{reference}"
      provider: { transitionId: "get:response:404:ca40ca7" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  Order declares "placedAt" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "placedAt" off a record it already fetched.
  provider: prisma/schema.prisma::Order (prisma/schema.prisma:1)
  consumer: prisma/schema.prisma::Order (prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
2 findings: 0 error, 2 warning, 0 info
```

That run is over the [quickstart](/start/quickstart) project. Run `check` in CI, and while you edit a file, to see whether a call lines up with what it reaches.

## Usage

| You want | Run |
|---|---|
| Every boundary in a folder of summaries | `suss check --dir <directory>` |
| The project in this folder, read first | `suss check` |
| One provider file against one consumer file | `suss check <provider.json> <consumer.json>` |
| One file, line, boundary or summary | `suss check --dir <directory> --at <target>` |
| What changed since an earlier run | `suss check --dir <directory> --since <earlier-directory>` |
| What this branch introduced | `suss check --base origin/main` |

::: details Every form, with the flags each one takes

```
# A folder of summary files, paired by boundary
suss check --dir <directory> [--intent <intent-dir>] [--all] [--json] [-o <output>]
           [--fail-on error|warning|info|none] [--confidence high|low] [--allow-empty]
           [--fail-on-unpaired <N|N%>] [--fail-on-unreadable]
           [--sussignore <path>] [--no-suppressions]

# Two summary files
suss check <provider.json> <consumer.json> [--all] [--json] [-o <output>]
           [--fail-on error|warning|info|none] [--confidence high|low]
           [--sussignore <path>] [--no-suppressions]

# One thing out of that folder
suss check --dir <directory> --at <file[:line] | boundary | summary-id> [--json] [-o <output>]

# What changed since an earlier folder of summaries
suss check --dir <directory> --since <earlier-directory> [--changed-files <file>] [--json] [-o <output>]

# What this branch introduced since it left a git ref
suss check [--dir <directory>] --base <git ref> [--json] [-o <output>]

# The project in the working directory, read first
suss check [--at <target>] [--since <earlier-directory>] [--intent <intent-dir>] ...
```

:::

### Folder and file forms

`--dir` reads every `.json` file in a folder and pairs the summaries by boundary key. A provider and its consumer meet whichever file each arrived in. A `.incomplete.json` note is read for what it says the extract didn't read, which the report lists under [Not read](#not-read).

Two positional files skip the pairing. `check` compares every provider in the first file against every consumer in the second. A two-file run doesn't report an unpaired count, because every summary in it gets compared.

When either file has no summaries in it, the run fails the same way an empty `--dir` run does.

Without files or `--dir`, `check` reads the project it's run in first. See [Reading the whole project](#reading-every-read-of-a-project).

## Flags

| Flag | What it does | Default |
|---|---|---|
| `--dir <path>` | Read every summary file in this folder and pair them by boundary. | none |
| `--at <target>` | Report on one file, line, boundary or summary. See [Reporting on one thing](#reporting-on-one-thing). | none |
| `--intent <path>` | Check the code against the intent docs in this folder: `*.intent.yaml`, `.yml` or `.json`, and the same three for `*.prd`. | none |
| `--since <path>` | Report what changed since the summaries in this earlier folder, and fail only on new findings. See [Comparing with an earlier run](#comparing-with-an-earlier-run). | none |
| `--changed-files <file>` | With `--since`, keep the findings the change touched. The file lists one path per line, the way `git diff --name-only` writes them. See [Checking a pull request](#checking-a-pull-request). | none |
| `--base <git ref>` | Report the findings this branch introduced since it left the ref. See [Checking a pull request](#checking-a-pull-request). | none |
| `--all` | Write out every finding and every list. See [Output](#output). | off |
| `--json` | Write the report as JSON. See [JSON output](#json-output). | off |
| `-o`, `--output <path>` | Write the report to a file. | stdout |
| `--fail-on <severity>` | Fail on a finding at this severity: `error`, `warning`, `info`, or `none` so that findings never fail the run. | `error` |
| `--confidence <level>` | `high` leaves out the findings marked low confidence, and `low` keeps every finding. See [Low-confidence findings](#low-confidence-findings). | `low` |
| `--allow-empty` | Exit `0` from a run that didn't compare anything. See [Exit codes](#exit-codes). | off |
| `--fail-on-unpaired <N\|N%>` | Fail when more boundaries went unpaired than a count (`25`) or a share of all boundaries (`50%`). | off |
| `--fail-on-unreadable` | Fail when a file in `--dir` couldn't be read as summaries, instead of skipping it with a warning. | off |
| `--sussignore <path>` | Read this suppressions file instead of searching for one. [File location](/guides/accept-a-finding#file-location) says where the search starts. | the nearest `.sussignore` |
| `--no-suppressions` | Report every finding, ignoring any `.sussignore`. | off |
| `--cache-dir <path>` | Where the extraction cache goes when `check` reads the project itself. See [Where suss writes](/reference/cli/#where-suss-writes). | `.suss/cache` under the project, or `SUSS_CACHE_DIR` |
| `--jobs <n>` | How many reads run at once when `check` reads the project itself. They split the memory, so a higher number gives each one a smaller heap. | up to 4 |
| `--read-timeout <minutes>` | How long one read may run before it's stopped, when `check` reads the project itself. `0` turns the limit off. | `20` |
| `--read-memory <MB>` | The heap one read may grow to, when `check` reads the project itself. | an even share of [the machine's memory](/reference/cli/#memory), at most 16384 |

### Flag combinations

- `--at`, `--intent`, `--since`, `--changed-files` and `--base` take `--dir`, or run without positional files.
- `--at` doesn't run with `--intent`, `--since`, `--changed-files` or `--base`.
- `--since` doesn't run with `--intent`.
- `--base` doesn't run with `--since`, `--changed-files` or `--intent`.
- `--dir` together with positional files stops with a usage error, since the files would go unread.
- `--fail-on-unpaired` applies to a run over `--dir` and to a bare `check`. The two-file form ignores it, because that form skips the pairing.

## Exit codes

| Code | What happened | Under `run` in the JSON |
|---|---|---|
| `0` | Every finding stayed under `--fail-on`, or the project has no source suss reads. | empty, or `notCovered` |
| `1` | A finding reached `--fail-on`, `--fail-on-unpaired` or `--fail-on-unreadable` fired, `--at` didn't match anything, or the command line was wrong. | empty, `mostlyUnpaired` or `unreadableInput` |
| `3` | The run didn't compare anything. | `nothingPaired` |
| `4` | A bare `check` found source that the packs didn't match. | `noPackMatched` |

[Exit codes](/reference/cli/exit-codes) has the full table, and says how a suppression changes the count.

### Empty runs

A run that didn't compare anything fails by default, because an empty report looks exactly like a report where both sides agreed. That covers a folder whose summary files don't pair with each other or have no summaries in them, and two files where one has no summaries.

The run gets a `nothingPaired` run finding and exits `3`, a code that findings don't use. Pass `--allow-empty` when you expect it, and the run exits `0`.

`--fail-on none` doesn't change this. `--fail-on` applies to findings, and `nothingPaired` is in the `run` list.

A folder without `.json` files, or without any that read as summaries, fails with a usage error, with or without `--allow-empty`.

`--fail-on-empty` is gone. A run that doesn't pair anything now fails by default. Passing the old flag stops the run and points you at `--allow-empty`.

### Projects without a matching pack

When the packs don't match anything in the project, a bare `check` has nothing to read. If the project has TypeScript, JavaScript, Python, Ruby, Go or Rust source, the run gets a `noPackMatched` run finding and exits `4`.

If it doesn't, as in a dbt project of SQL and YAML, `check` prints one line saying suss doesn't cover the project and exits `0`. `--json` writes a `notCovered` run finding.

### `--fail-on-unpaired` and `--fail-on-unreadable`

`--fail-on-unpaired` counts boundaries the way the report's first line does. A route that two summaries serve counts once. A run over the floor gets a `mostlyUnpaired` run finding with the numbers.

`--fail-on-unreadable` gives the run an `unreadableInput` run finding. `--json` lists the skipped files either way.

## Output

The run at the top of this page is the default report. It opens with how many boundaries paired, out of every boundary it read, and counts the ones that went unpaired on each side.

Then it prints every error and warning in full, errors first and the high-confidence findings first within each severity. It counts the info findings by kind on the `Not shown:` line.

The last line counts every finding by severity, with how many of each are low confidence. `map`, the MCP server and `--json` give the same numbers.

A run without findings says "Every compared boundary agreed" only when every boundary it read paired. When some went unpaired, it says how many were left unchecked instead, because an empty finding list doesn't tell you anything about a boundary that wasn't compared.

`--all` lists every pair and every unpaired boundary, and writes the info findings out in full. Three things don't change with the flag:

- `--json` always includes every finding and every list.
- `--at` always prints in full, because it's already narrowed to one thing.
- The exit code comes from `--fail-on`, not from what got printed.

Without the collapse, a first run over a repository of any size prints thousands of lines before the first error. Over five public repositories and suss's own packages, the unpaired lists alone were between 66% and 99% of the report.

A finding that points at one transition prints a `.sussignore` rule for it, ready to paste under `rules:`. See [Accept a finding](/guides/accept-a-finding), and [the findings catalog](/reference/findings) for every kind.

With `--intent`, an `Intent:` section follows the findings with what was checked and what is still an uncurated draft.

### Not read

When the extracts couldn't read part of the project, the report lists each part, one line each, after the findings:

```
Not read (3):
  apps/web: 4 Vue single-file components, because suss doesn't read that format.
  tools/admin/apps/console: a project the axios pack would read, because init doesn't look that deep. Run `suss init tools/admin/apps/console`.
  apps/api: the code that uses koa, because suss has no pack for koa.
```

The lines come from the notes the extracts wrote beside their summaries. A bare `check` reads the whole project, so it also lists what no single read can see, such as a project deeper than `suss init` looks. `check --dir` over a folder from `extract --out-dir` lists the same. Over a folder of `extract -o` files, it lists what each of those runs wrote. [Incomplete reads](/reference/cli/extract#incomplete-reads) lists every kind of part.

Four kinds of part also make a run finding, a warning of the same name: `readFailed`, `packNeedsConfig`, `packPathMissing` and `tsconfigPartlyRead`. The rest don't change the exit code.

The MCP server's `suss_status` lists the same lines.

### Low-confidence findings

A finding on a side suss read only in part keeps its severity, and prints why it is low confidence:

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  confidence: low, because part of the consumer could not be read, so it may handle this status there
  provider: src/api.ts::get (src/api.ts:7)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: hono (http) GET /orders/:reference
```

`--confidence high` leaves these out of the report, of `--json` and of what `--fail-on` counts, and says how many it left out. It does the same with `--at`, `--since` and `--base`.

[Confidence](/reference/findings#confidence) lists what makes a finding low.

### One cause at many boundaries

When one fact explains the same finding at several boundaries, the report prints that finding once. A middleware that sends 401 on every route behind it is the usual case, and [Causes](/reference/findings#causes) lists the rest.

The block says the cause, lists the first three boundaries, and counts the rest. `--all` lists all of them.

```
────────────────────────────────────────────────────────────
[ERROR] providerContractViolation at 5 boundaries
  Handler produces status 401 which the openapi document does not declare
  comes from: requireAuth (src/auth.ts:5)
  boundary: express (http) GET /orders
    provider: src/app.ts::get (src/app.ts:7)
    consumer: openapi:openapi.yaml::listOrders (openapi:openapi.yaml:7)
  boundary: express (http) GET /invoices
    provider: src/app.ts::get (src/app.ts:11)
    consumer: openapi:openapi.yaml::listInvoices (openapi:openapi.yaml:13)
  boundary: express (http) GET /accounts
    provider: src/app.ts::get (src/app.ts:15)
    consumer: openapi:openapi.yaml::listAccounts (openapi:openapi.yaml:19)
  and 2 more. Run the same command with --all to list them.
  to silence it at all 5, add to the rules in .sussignore.yml:
    - kind: providerContractViolation
      provider: { transitionId: "requireAuth:response:401:2cc14e6" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
5 findings: 5 error, 0 warning, 0 info
5 of them come from 1 shared cause, each printed once with the boundaries it reaches.
```

#### Body finding groups

Each member prints its own description under its boundary, since each says which of its fields differ. The cause line says what they share:

```
[ERROR] providerContractViolation at 4 boundaries
  cause: the code may return null at properties the declared schema marks optional and never null
  boundary: fastapi (http) GET /parcels/{parcel_id}
    Handler returns a body on status 200 that does not match the declared schema: courier: the code may return null, and the declared schema says an object, or nothing
    provider: app/parcels.py::get_parcel (app/parcels.py:12)
    consumer: openapi:openapi.yaml::get_parcel (openapi:openapi.yaml:0)
  ...
  to silence it at all 4, add to the rules in .sussignore.yml:
    - kind: providerContractViolation
      cause: "shape openapi:openapi.yaml null-where-optional"
      reason: TODO say why you accept this
```

#### Shared outcomes

Two findings share an outcome when they are the same kind with the same description, severity and confidence, and each provider transition they cite was written at the same file and line.

suss knows where an outcome was written because composition records which wrapper added it to the route: a Rails filter or `rescue_from` handler, Express or Hono middleware, or a FastAPI dependency. A transition from a handler's own body counts as written in that handler.

A finding that cites a consumer path keeps a separate block, because that path is part of what it says.

#### Group rules

The rule printed under a group accepts every finding in it, by the transition the outcome comes from or by the cause's key.

A body group's rule lists every place, since a body finding is accepted only when every place it differs at is.

When a transition rule would also accept a finding outside the group, the report prints the rule for the first boundary instead, and says how many others the shorter rule would reach.

The report groups findings the same way under `--at`, `--since`, `--base` and `--changed-files`. The finding count, `--fail-on` and `.sussignore` still see each finding. A rule written for one boundary accepts that finding alone.

## Reading the whole project {#reading-every-read-of-a-project}

Without files or `--dir`, `check` reads the project it's run in. It reads every entry in `suss.json`, or what `init` would pick when there is no file, into a temporary folder. Then it runs the `--dir` form over that.

In a workspace, `init` picks one read for each package.

A bare `check`, a bare [`suss map`](/reference/cli/map) and [`suss extract --out-dir`](/reference/cli/extract#the-whole-project-into-a-folder) all run every read the project has. Each extract runs as a separate `suss` process, up to `--jobs` at once, and stderr gets a line as each one starts and as each one ends:

```
No suss.json in /work/shop, so this reads what `suss init` would pick. Run `suss init` to write that down.
3 reads, 3 at a time, each stopped after 20m 0s:
  started  suss extract --lang typescript --dir apps/api -p apps/api/tsconfig.json -f express -f pg -f node
  started  suss extract --lang typescript --dir apps/web -p apps/web/tsconfig.json -f react -f fetch
  started  suss contract --from openapi apps/api/openapi.yaml
  [1/3] suss contract --from openapi apps/api/openapi.yaml: 14 summaries in 310ms
  [2/3] suss extract --lang typescript --dir apps/web -p apps/web/tsconfig.json -f react -f fetch: 212 summaries in 18.4s
  [3/3] suss extract --lang typescript --dir apps/api -p apps/api/tsconfig.json -f express -f pg -f node: failed after 20m 0s
      was stopped after 20m 0s, the time limit for one read. Pass --read-timeout with more minutes to give it longer, or 0 for no limit.
```

`--jobs` defaults to 4, or fewer when the machine has fewer cores or not enough memory. Each read needs 6 GB of heap to run beside others, or 8 GB when any of them has 8 MB of source or more. With `--read-memory`, it counts how many reads of that size fit. [Memory](/reference/cli/#memory) has the sizes for common machines.

Without a `suss.json`, a pack whose config `suss init` can work out by itself gets it in the command, the way `init` would have written it to a file. A Rails app's ActiveRecord read shows `-f activerecord={"storageSystem":"postgresql"}` when `config/database.yml` gives that adapter.

### Failed reads

A read that runs past `--read-timeout` is stopped, and one that grows past its heap limit dies. Either one, or one that exits with an error, is left out while the others carry on.

A read that ran out of memory while others were running gets a second try by itself, once they end:

| What happened | The second try |
|---|---|
| It reached its heap limit | Gets the heap a read gets by itself, when that is at least a quarter larger. A size you set is kept, so there is no second try |
| The system killed it | Gets the same heap, with the memory the other reads were using now free |

The check compares what the finished reads wrote. The report gets a `readFailed` run finding for each read that didn't finish, and a line for it under [Not read](#not-read). That finding is a warning, and it fails the run only under `--fail-on warning`.

The same note is left in an `--out-dir` folder, beside the file the read would have written. A later `check --dir` over that folder reports it too.

## Reporting on one thing

`--at` runs the same passes over the same folder and prints the part of the report about one target. Use it while editing a file, to see whether a call lines up with what it reaches.

```
$ suss check --dir summaries/ --at src/orderArchive.ts
src/orderArchive.ts (src/orderArchive.ts, 1 summary)

What it touches:
  function-call:reachable
    provides terraform-stores::src/orderArchive.ts::archiveOrder
  s3:acme-archive
    writes terraform-stores::src/orderArchive.ts::archiveOrder  via client.send

Compared 1 boundary here:
  s3:archive
    main.tf::aws_s3_bucket.archive <-> terraform-stores::src/orderArchive.ts::archiveOrder

No findings here.
```

A target is one of four spellings, resolved in this order:

| Spelling | Example | What it picks out |
|---|---|---|
| Summary id | `app::src/editions/dao.ts::byPublication` | That one summary. A tail of the id works too, so the workspace in front is optional. |
| File and line | `src/editions/dao.ts:43` | The units covering line 43, and the branches that line falls in. Findings about other branches of the same function are left out. |
| File | `src/editions/dao.ts` | Every unit in that file. Matching is on whole path segments. `dao.ts` finds it and `ao.ts` doesn't. |
| Boundary | `dynamodb:editions#by-publication` | Everything either side of that boundary, whichever file it is in. |

A file wins over a boundary. A path is never read as a boundary whose words happen to line up.

A boundary is spelled the way reports spell it, and a shorter spelling covers more. `dynamodb:editions` covers the table and every index on it, and `/editions` covers `GET /editions`.

When suss couldn't fully read the unit a target covers, the report ends with a paragraph saying the unit was read only in part, whether or not it found anything. Otherwise you'd take "no findings here" at face value while part of the unit was missing from the summary.

A target that doesn't match anything prints what it couldn't find and exits `1`.

## Comparing with an earlier run

`--since` checks the earlier folder the same way as `--dir`, with the same `.sussignore`, and reports three things:

- the findings that are new since then,
- the findings the earlier run had that are gone,
- the boundaries the code changed at.

```
$ suss extract --out-dir .suss/before
$ # ... edit the code ...
$ suss extract --out-dir .suss/after
$ suss check --dir .suss/after --since .suss/before
Compared 1 boundary.

Since /home/dana/shop/.suss/before:
  1 boundary changed: POST /orders
  1 new finding, 0 resolved.
```

The exit code counts only the new findings. A CI job can pass `--since` with the base branch's summaries and fail a pull request on what it introduced, while the findings already on the base branch wait.

A boundary changed when a unit on it was added, removed, or now behaves differently, or when a changed path of any unit reads, writes or calls across it.

A unit whose lines moved but whose behavior stayed the same isn't a change. A comment added above a handler doesn't count as one.

A finding is the same finding in both runs when these match:

- its kind,
- its boundary,
- the summary and transition on each side,
- its description, with whitespace collapsed.

Line numbers are left out. A transition id is built from the function name, the terminal, the status and the guards. An edit elsewhere in the file leaves a finding alone.

## Checking a pull request

`--base` reports the findings a branch introduced, in one command:

```
$ suss check --base origin/main
Compared with 9020c28, where this branch left origin/main. 1 file changed:
  1 boundary changed: POST /orders
  1 new finding, 0 resolved.

────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 409 but no consumer branch handles it
  provider: src/orders/create.ts::post (src/orders/create.ts:10)
  consumer: web/orders/submitOrder.ts::submitOrder (web/orders/submitOrder.ts:1)
  boundary: express (http) POST /orders
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "POST /orders"
      provider: { transitionId: "post:response:409:4b7ea21" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
1 finding: 0 error, 1 warning, 0 info
```

The run fails only on new findings at the `--fail-on` severity.

`--since` with `--changed-files` gives the same report when you already have both folders of summaries. That's how the [pull request action](/guides/ci-integration) runs it:

```
suss check --dir .suss/after --since .suss/before --changed-files changed.txt
```

### Reading the base

- The base is the commit `git merge-base origin/main HEAD` gives. Commits that landed on `origin/main` after the branch left it aren't counted as the branch's. In a shallow clone git can't find that commit. The run compares with the ref itself, and warns that commits on the ref after the branch point count as part of the change.
- `git archive` writes the base into a temporary folder. Your checkout, its index and its list of worktrees are left alone.
- The base shares the working tree's `node_modules` folders. It gets a copy of the working tree's `suss.json` and pack config files, even when those aren't committed yet.
- Each copy goes where the file is in your checkout. A path in a pack config, such as the `root` in `suss.rails.json`, points into the base. A pack config outside the repository is read where it is. A file isn't copied when its folder at the base is a file, or a link that leads out of the base, and the run says so on stderr.
- The base is checked with the working tree's `.sussignore`. A rule you add on the branch accepts the finding on both sides.
- The base is read with the same reads as the working tree: what `suss.json` lists, or what `init` would pick. A read whose folder didn't exist at the base is skipped. When none of them existed, everything in the working tree counts as new.
- A read that fails at the base stops the run, because every unit it covers would otherwise look new.

### `--dir` with `--base`

`--dir` can point at the project or at a folder of summaries.

When it points at a project, suss reads that project at both revisions and finds the base in the git repository the project is in, wherever you run the command from. A project outside any git repository is refused.

When `--dir` points at a folder of summaries, those are the working tree's side, and the base comes from the repository you run the command in. A folder from a different repository is refused.

Without `--dir`, the working tree is read the way a bare `check` reads it.

### Changed files

The changed files are what `git diff --name-only` lists against the base, plus untracked files. An edit you haven't committed counts.

Of those, a file counts only when a read covers it: a source file in an extract's language under the folder the extract reads, or the file or folder a contract reads. A new or deleted source file counts the same as an edited one.

A summaries file you wrote with `-o`, a README, `suss.json` and the pack config files don't count.

Neither does a file a contract reader opens from the one it was given, such as a nested stack's template. A new finding there is still reported when its unit or its boundary changed.

A new finding is reported when any of these is true:

- a summary on either side is in a changed file,
- a summary on either side is a unit that was added, removed or behaves differently, which catches a route that changed because a helper in another file did,
- its boundary is one the code changed at, which catches a finding between two unchanged summaries that a third unit's new read or write produced.

The same test applies to the resolved findings.

### Findings left out

The rest of what moved is counted on a `Left out` line and listed under `addedElsewhere` and `resolvedElsewhere` in the JSON.

Those findings don't touch anything the change edited. They usually come from reading the two revisions differently, such as a generated file the working tree has and the base doesn't.

A finding keeps its identity when only its lines moved. Lines added above a route leave its findings alone.

A finding about a deployed resource also keeps it when the resource moves to another template or into a nested stack, since suss identifies the resource by its logical id alone.

The report prints the errors and warnings in full, counts the info findings, and lists each resolved finding in one line with the file and line on both sides. The pairing counts and unpaired lists are left out, because they describe the whole repository.

When the run didn't pair anything, a finding can't be new. The report lists the units that changed and their outcomes instead, the way `inspect --diff` prints them.

### Base cache

The first read of a base commit costs as much as a full extract.

When `SUSS_CACHE_DIR` or `--cache-dir` moves the cache out of the project, the base gets one cache folder per commit and project. A second `--base` against the same commit reads from it. On dub, a second run took 16 seconds where the first took 7 minutes.

Without either, the base's cache is inside the temporary copy and is removed with it. The MCP server's `suss_check` takes the same `base` and reads each base commit once while it runs.

## JSON output

| Form | Writes |
|---|---|
| `--dir --json` | `{ findings, counts, run, unread, pairs, unmatched, unchecked, skipped, runtimeNamedCrossings, summariesWithGaps, collisions }`, with `intent` added when `--intent` was passed |
| Two positional files | The bare `findings` array. When one of the two files was empty and the run failed for it, `{ findings, run }`. The `nothingPaired` finding goes in `run`. |
| `--at --json` | `{ at, matched, target, touches, findings, pairs, unmatched, gaps }`. A target that didn't match anything writes `{ at, matched: false, message }`. |
| `--since --json` | The `--dir` object with `findings` narrowed to the new ones, and `since`, `resolved` and `changedBoundaries` added |
| `--changed-files --json`, `--base --json` | The `--since` object with `changedFiles`, `addedElsewhere`, `resolvedElsewhere`, and `touchedByChange` on each finding |
| A bare `check` that didn't find anything to read | `{ findings: [], run }`, with one `noPackMatched` or `notCovered` entry in `run` |

### `unread`

`unread` has one entry for each part of the project the extracts didn't read, as `{ part, line }`. `part` is the part as the note gives it, with its `kind`, where the code is, and the `sides` of a boundary that code could be. [Incomplete reads](/reference/cli/extract#incomplete-reads) has the fields. `line` is the line the report prints under "Not read".

### `counts`

`counts` has the numbers every surface prints.

| Key | What it counts | Fields |
|---|---|---|
| `counts.findings` | the findings the report lists | `{ total, low, error, warning, info }`, each severity a `{ total, low }` |
| `counts.compared` | the boundaries the run compared, out of every one it read | `{ pairs, compared, providersOnly, clientsOnly, nothingToPair, total }` |
| `counts.leftOut` | the findings `--confidence high` left out, which with `--since` or `--base` are the new ones | a number |

### `group`

Each finding has its `confidence` and its `causes`, as [the findings catalog](/reference/findings#fields) describes. One the printed report groups with others also has `group`:

| Key | What it is |
|---|---|
| `key` | Equal across the group. A program that lists findings the way `check` prints them groups on it. |
| `size` | How many findings the group has. |
| `cause` | The fact that explains them, in a few words. |
| `rule` | The `.sussignore` rule the report prints under the group. Absent when none can be that narrow. |
| `ruleAccepts` | `group` when the rule accepts every finding in the group, and `first` when it accepts only the first. |

### `unchecked`

| Key | One entry for each | Fields |
|---|---|---|
| `unchecked.runtimeConfig` | environment read the check didn't judge | `{ runtime, reader, variable, reason }` |
| `unchecked.contracts` | contract document with operations the check didn't compare | `{ document, source, operations, reason, notRead? }` |
| `unchecked.routes` | REST call suss couldn't compare with the route it goes to | `{ consumer, name, call, reason }` |
| `unchecked.unreadRoutes` | group of routes suss couldn't read in full that may take the same calls | `{ routes, calls }` |
| `unchecked.graphqlFields` | GraphQL root field whose resolver suss didn't find, although the service may have one | `{ consumer, name, field, reason }` |
| `unchecked.stores` | read or write of a table, bucket or other store whose name suss couldn't read | `{ consumer, name, store, kind, file, line, reason }` |

An environment read is listed when it's in a file the runtime loads and its handler's calls don't reach it (`notReached`), or when only a call through a table reaches it (`possibleCall`).

Only a read that would otherwise have been a finding is listed. The text report prints one line for each runtime that has any.

A contract document is listed in three cases, and `operations` counts what the check didn't compare:

- The code doesn't serve or call it (`notServedOrCalled`), such as an OpenAPI document for another team's service.
- suss found the code for some of its operations, and didn't read a server that may have the others (`serverNotRead`). `notRead` lists the server.
- suss found the code for some of its operations, and the app or a router goes into a call suss couldn't follow, which may add the others (`routerNotFollowed`). `notRead` lists the calls.

Those operations aren't reported as unimplemented, and the run gets a [`contractUnpaired`](/reference/findings/meta-and-runs#contractunpaired) note about the document.

A REST call is listed when suss couldn't tie it to a service. Without a service, suss doesn't judge whether the route it calls exists. [`restMethodOnUnknownPath`](/reference/findings/rest#restmethodonunknownpath) says when a call is judged.

A call is listed too when none of the routes suss read takes it, and the project has a server that suss didn't read, such as JavaScript the tsconfig leaves out. The reason says which file that is.

A call is also listed when one handler serves every method, tests `req.method` itself, and suss didn't read a response for the method the call sends. When suss did read one, `check` compares the call with the responses for its method and leaves the others out.

A call that no route takes is listed under `unchecked.unreadRoutes` when a route suss couldn't read in full may take it. Each route is in one group, and a call is under every group whose routes may take it.

| Key | What it is |
|---|---|
| `routes` | `{ serves, provider, name, file, line, reason }` for each route. `serves` is what suss knows of the requests it takes: `GET /admin/{path*}` when only the prefix was read, and `GET ?` when nothing of the path was. `provider` is absent for something that isn't a route, such as a rewrite. |
| `calls` | `{ consumer, name, call }` for each call. |

A GraphQL field is listed when an operation selects it, suss didn't find its resolver, and either the schema declares it or suss couldn't read all of the service's resolvers. The reason gives the schema, or the file and line of the part suss couldn't read.

#### `unchecked.stores`

A read or write of a store is listed when suss couldn't read the store's name, such as `SELECT id FROM ${table}`, and a store declared in this run may be the one it goes to:

```json
{
  "consumer": "shop::src/export.ts::exportRows",
  "name": "exportRows",
  "store": "postgresql:archive_{table}",
  "kind": "read",
  "file": "src/export.ts",
  "line": 12,
  "reason": "suss read only part of the name, and it may be archive_orders or archive_users"
}
```

`store` is what suss did read. When only one declared store fits a name like `archive_{table}`, `check` compares the query with it and doesn't list it here. An access without a column isn't listed either, since the check compares columns.

A column that only a listed query uses is [reported with low confidence](/reference/findings/generic#boundaryfieldunused). The text report says how many queries weren't checked and gives the unit and line of each.

### `--at` fields

`touches` has one entry for each unit and boundary, as `{ boundary, relations, unit, via }`.

### `--since` fields

`since` is the earlier folder, and `resolved` lists the findings that went away. `changedBoundaries` has one `{ key, label, units }` for each boundary the code changed at.

`label` is what to show a person: the boundary's own label, followed by any variable whose read or declaration came or went, as in `runtime-config ACCOUNTS_REGION` or `runtime-config:GetAccountFunction ACCOUNTS_REGION`.

`label` is null for a boundary that doesn't have a name and didn't have a variable come or go, such as a call from one function in the project to another. `units` says which functions moved. A deployable counts as changed when the variables its template declares change.

Each finding in `findings` and `resolved` also has:

| Key | What it is |
|---|---|
| `identity` | A string that is equal for the same finding in both runs. |
| `boundaryKey` | The boundary's key, the one `.sussignore` rules and `changedBoundaries` use. A finding about one environment read is at `runtime-config` and the variable, as in `runtime-config ACCOUNTS_REGION`, the key its changed read has. |
| `atChangedBoundary` | Whether that boundary is in `changedBoundaries`. |
| `rule` | The `.sussignore` rule that accepts this finding alone, without its `reason`. Absent when the finding doesn't point at a transition, since a rule without one would accept more. |

### `--changed-files` and `--base` fields

`changedFiles` is the list the report narrowed to. `addedElsewhere` and `resolvedElsewhere` are the findings it left out, described the same way. Each finding gets `touchedByChange`, the parts of it the change touched: any of `provider`, `consumer` and `boundary`.

`--base` writes `base`, as `{ ref, commit, branchPoint }`, in place of `since`, because the folder it read is gone by the time the report is read. `branchPoint` is false when git couldn't find where the branch left the ref.

`findingIdentity`, `findingsSince`, `changedBoundaries` and `changesWithin` in `@suss/checker` compute the same things from a program.
