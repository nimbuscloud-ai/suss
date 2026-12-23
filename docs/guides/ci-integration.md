---
title: Run suss in CI
description: Post what a pull request changes about each boundary as a comment, fail the job when two sides of a boundary disagree, and every input the GitHub Action takes.
---

# Run suss in CI

You can post what a pull request changes about each boundary as a comment. The reviewer sees the change in behavior next to the code diff. You can also fail the job when a provider returns a status its clients don't handle.

```yaml
name: suss

on:
  pull_request:
  push:
    branches: [main]

jobs:
  behavior-diff:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm ci
      - uses: nimbuscloud-ai/suss/.github/actions/inspect-diff@v0.42.3
```

The action runs `suss extract` at the head of the pull request, checks the base commit out next to it, runs the same extract there, and posts `suss inspect --diff` between the two as one comment. When you push again, it edits that comment.

`@v0.42.3` pins the action to a release. The job runs the same action until you change the tag. A commit SHA in place of the tag pins it to code you've read.

## Comment format

> ### 2 units change behavior in this pull request
>
> ```
> 1 boundary changed: 1 outcome, 1 effect. 1 unit inside the project also changed.
>
> ~ serves POST /users  src/handlers/users.ts::createUser  (1 outcome, 1 effect)
>   outcomes
>     ~ responds 201 { id, email, -name }  otherwise
>   effects
>     + writes postgresql:audit_log  through recordChange
>
> Changes by file
>
> src/handlers/users.ts
>   ~ createUser
>
> src/serializers/user.ts  (changed in this pull request)
>   ~ serializeUser  1 outcome
> ```
>
> <sub>Read by suss at 3f2a1c9. The summaries it compared are the `suss-diff` artifact of the run.</sub>

The first line counts what moved: how many boundaries, how many of their outcomes and effects, and how many units further in are different too.

After that there's a block for each boundary that moved:

| Part | What it covers |
|---|---|
| `outcomes` | What the boundary returns, and under what test. |
| `effects` | What a request now reaches, or has stopped reaching. |

A unit deeper in the project doesn't get a separate block. The boundaries that reach it already show what its change did.

When one filter, middleware or error handler gives the same outcome to several routes, the comment prints it once under `From <wrapper>`. It lists the routes that have it and the routes the wrapper runs on that still don't. A batch of routes gaining a 401 prints as the single edit that caused it.

### Changes by file

Last come the files whose units moved. When a unit has only a couple of changed lines, the comment writes them out. When it has more, the comment prints a count instead. A unit in a file the pull request edited gets the count either way, because the reviewer already has that file's diff in front of them.

A comment stops at 65,536 characters. The action renders it with `--budget`, and the report counts what it left out. The whole diff is in the run's artifact.

## Choosing the packs

The action reads the packs from the project's `suss.json`, the file `suss init` writes. If there's no such file, it picks the packs `init` would have picked. To choose them yourself, set `extract` to whatever you'd type after `suss extract` on your machine:

```yaml
      - uses: nimbuscloud-ai/suss/.github/actions/inspect-diff@v0.42.3
        with:
          extract: -p tsconfig.json -f hono -f prisma
```

For Python that's `--dir src -f fastapi`, and for Ruby `--dir app -f rails`.

## Inputs

| Input | Default | What it is |
| --- | --- | --- |
| `extract` | empty | The arguments to `suss extract`, after the command. When it's empty, the action reads the packs from `suss.json`, or uses the ones `suss init` would pick when there's no file. |
| `working-directory` | `.` | The directory to run `suss extract` in, relative to the repository root. |
| `version` | `latest` | The version of `@suss/cli` to install. |
| `install` | empty | A shell command that installs dependencies in the base checkout, such as `pnpm install --frozen-lockfile` or `npm ci && npm run build`. When it's empty, the base checkout shares the head's `node_modules` directories. That works as long as the pull request doesn't change dependencies. |
| `comment` | `true` | Whether to post the comment. Set it to `false` to read the outputs and do something else with them. |
| `findings` | `false` | Whether to add the findings the pull request introduced to the comment, after the diff. See [Findings in the comment](#findings-in-the-comment). |
| `confidence` | `low` | Which findings the comment lists. `high` leaves out the ones suss marked low confidence, as `suss check --confidence high` does. `low` keeps every finding, each low one with its reason. |
| `artifact-name` | `suss-diff` | The name of the run artifact that keeps both summary files and the diff. Two uses of the action in one workflow need two names. |
| `cache` | `true` | Whether to keep suss's per-file cache and each commit's summaries in the repository's actions cache. |
| `token` | `github.token` | The token used to post the comment. It needs `pull-requests: write`. |

### Findings in the comment

With `findings: true`, the action runs `suss check --since` over the two summary files with `--changed-files`. The comment then lists the findings that are new since the base and touch a changed file, a unit whose behavior moved, or a changed boundary, and the ones the pull request resolved.

Errors and warnings print in full and info findings are counted. The whole report is `findings.txt` in the run's artifact. See [Checking a pull request](/reference/cli/check#checking-a-pull-request).

## Outputs

| Output | What it is |
| --- | --- |
| `changed` | How many units changed behavior, as a number. |
| `diff` | The path of the rendered diff. |
| `before` | The path of the summaries read from the base commit. |
| `after` | The path of the summaries read from the head commit. |

A later step can test `changed` in its condition:

```yaml
      - uses: nimbuscloud-ai/suss/.github/actions/inspect-diff@v0.42.3
        id: suss
        with:
          extract: -p tsconfig.json -f hono
      - if: steps.suss.outputs.changed != '0'
        run: echo "::notice::${{ steps.suss.outputs.changed }} units changed behavior"
```

## Caching

Reading a large project takes a while, and the action reads it twice. Two caches cut that down, both in the repository's actions cache and both on by default.

The first is suss's per-file cache. A file the pull request didn't touch isn't read again. A run that changes one file reads that file and whatever depends on it.

The second cache keeps the summaries of each commit. That's why the workflow at the top has a `push` trigger. On a push to the default branch, the action reads the commit, saves its summaries under it and stops. It doesn't post a diff or a comment, and `changed` comes back empty.

A pull request whose base is that commit restores those summaries and skips the base checkout. A pull request whose base was never read this way reads the base itself and saves it for later pushes to the same pull request.

Both caches are keyed on the installed version of `@suss/cli` and on `extract` and `working-directory`. A new release or a change to the packs starts them from empty. Set `cache: false` to read everything on every run.

The job's log shows what a run reused. `Cache restored from key: suss-summaries-` means that the base came from the second cache. If `extract` contains `-f`, each read also prints how long it took, and its last line says what the first cache gave.

## A pull request from a fork

A fork's pull request gets a read-only token, so the comment step fails there. You can still read the diff in the job log and in the artifact. If you'd rather not see that failure, turn the comment off for forks:

```yaml
        with:
          extract: -p tsconfig.json -f hono
          comment: ${{ github.event.pull_request.head.repo.full_name == github.repository }}
```

## Other CI systems

Any CI system can run the same three commands. Extract each side of your boundaries into one directory, then compare them:

```yaml
name: suss

on: [pull_request]

jobs:
  boundary-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci

      - name: Read every side into one folder
        run: |
          npx @suss/cli extract -p tsconfig.json -f express -o summaries/api.json
          npx @suss/cli extract -p apps/web/tsconfig.json -f fetch -o summaries/web.json
          npx @suss/cli contract --from openapi openapi.yaml -o summaries/contract.json

      - name: Compare them
        run: npx @suss/cli check --dir summaries/ --fail-on error
```

`check --dir` pairs every provider summary with every consumer summary that shares a boundary key, `GET /users/:id` or `bus:aws_sqs PaidQueue`.

The two sides don't have to come from the same kind of source: a provider read out of an OpenAPI document pairs with a consumer read out of axios call sites.

With a `suss.json` committed, `npx @suss/cli check` does all of that. It runs every extract and every contract read that the file lists, then compares the results. [Add suss to a project](/guides/add-to-project) covers what `init` writes.

## Exit codes

`check` exits 1 when it finds something at or above the severity you give `--fail-on`, and `error` is the default. Warnings and info findings print without failing the build. Move to `--fail-on warning` once every accepted finding is in `.sussignore` and a new warning means something.

Other exits matter here too:

| Exit | When | What to do |
|---|---|---|
| `3` | The run didn't pair anything. Without this code, an empty run would look the same as two sides that agree. | Pass `--allow-empty` when you expect an empty run, such as checking one side before the other has been extracted. |
| `4` | A bare `check` didn't find a pack that matches the project's source. | Run `suss init` to see what it looked for. |
| `0` | The repository has no source suss reads, such as a dbt project. It prints one line saying suss doesn't cover it. A check shared across repositories stays green there. | Nothing. |
| `1` | `--at` didn't match anything. | Check the file, line, boundary or summary you passed. |

[Exit codes](/reference/cli/exit-codes) lists what every command returns.

Don't gate on `--fail-on info`. Info findings are advisory. Failing the build on them causes churn without telling you anything.

## JSON output

`--json` writes findings for your dashboard or reporting step:

```yaml
- id: check
  run: npx @suss/cli check --dir summaries/ --json -o findings.json
  continue-on-error: true

- name: Count the errors
  if: always()
  run: node -e 'const r = require("./findings.json"); console.log(r.findings.filter((f) => f.severity === "error").length)'
```

`check --json` writes one object, not a bare array:

| Key | What it has |
|---|---|
| `findings` | The IR's `Finding[]`, the same type the checker exports. |
| `run` | The reasons a run couldn't compare anything, such as `nothingPaired`. |
| `pairs`, `unmatched`, `unchecked`, `skipped`, `runtimeNamedCrossings`, `summariesWithGaps`, `collisions` | The run around the findings. |

A tool that reads only `.findings` misses a run that failed because it didn't compare anything. A downstream tool reads `.findings` and `.run`, and it can validate the findings against the schema `@suss/behavioral-ir` exports.

Write the JSON somewhere the same job can read it. An automated fixer can't act on a red check without anything parseable behind it.

## Accepted findings

Not every finding should fail the build. Your team may have accepted that a legacy endpoint returns 500 on a timeout, or a `deadConsumerBranch` may cover a status the server has never produced. `.sussignore` at the project root lists those, each with a written reason:

```yaml
version: 1
rules:
  - kind: deadConsumerBranch
    boundary: GET /legacy/health
    reason: legacy handler kept for the load balancer
    effect: mark
  - kind: boundaryFieldUnknown
    boundary: POST /users
    effect: downgrade
    reason: planned work in JIRA-1234
```

[Accept a finding](/guides/accept-a-finding) has the full rule syntax and the three effects. Commit the file, because it records decisions your team made. `summaries/` is derived. Keep it out of the repository.

## Local runs

The jobs above run after the code is written and pushed. You can run the same commands on your checkout first:

```bash
npx @suss/cli check --dir summaries/
npx @suss/cli inspect --diff summaries/before.json summaries/after.json
```

`before.json` is an extract from the commit you branched from and `after.json` is one from the working tree.

If an agent writes the code, put those commands in the instructions it reads, or set up the [MCP server](/start/use-with-your-agent) so it can ask before it edits. Keep the CI jobs as well, to catch a change that skipped the local run.

The suss repository runs this on every pull request, reading the workspace through the `package-exports` pack. You can read the whole workflow in [behavior-diff.yml](https://github.com/nimbuscloud-ai/suss/blob/main/.github/workflows/behavior-diff.yml).
