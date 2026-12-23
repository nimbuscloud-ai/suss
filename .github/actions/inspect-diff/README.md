# suss behavior diff

This action runs [suss](https://github.com/nimbuscloud-ai/suss) on both commits of a pull request and posts one comment saying what the change does to each route, table and queue it touches: which responses it adds or drops, which fields move, and which tables and queues a request now reaches. A later push edits that comment instead of adding another. suss reads TypeScript, Python and Ruby on the runner, without using AI, so the same code gives the same comment.

## Set it up

Add `.github/workflows/suss.yml`:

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
      - uses: nimbuscloud-ai/suss-action@v0
```

`npm ci` installs the project's dependencies so suss can resolve its types. Use the project's own install command in its place, or drop the step for a Python or Ruby project with nothing to install from npm. The `push` trigger is optional: with it, the action reads each commit on `main` ahead of the pull requests that branch from it (see [Caching](#caching)).

`@v0` follows every release. `@v0.42.3` pins the action to one release, and a commit SHA pins it to code you have read.

The action reads the packs from the project's `suss.json`, which `npx @suss/cli init` writes. Without that file it picks the packs `init` would pick. Set `extract` to choose them yourself:

```yaml
      - uses: nimbuscloud-ai/suss-action@v0
        with:
          extract: -p tsconfig.json -f hono -f prisma
```

## The comment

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
> <sub>Read by suss at 3f2a1c9. The summaries it compared are the `suss-diff` artifact of the run; `suss inspect after.json` on them says where suss could not follow a call.</sub>

The first line counts what changed: how many boundaries, how many of their outcomes and effects, and how many units further inside the project changed as well. Next comes a block for each boundary that changed. `outcomes` shows what it returns and under what test, and `effects` shows what a request now reaches, or no longer reaches, through the calls it makes. When one filter, middleware or error handler adds the same outcome to several routes, the comment prints it once under `From <wrapper>`.

Last come the files with units that changed. A file the pull request edited is marked, since the reviewer already has its diff. A comment stops at 65,536 characters, so the action renders it to fit and counts what it left out. The whole diff is in the run's artifact.

Set `findings: true` to add what `suss check` finds in the pull request after the diff, such as a client that still expects a status the route no longer returns. It lists only the findings the pull request introduced, never the ones the repository already had.

## Inputs

| Input | Default | What it is |
| --- | --- | --- |
| `extract` | empty | The arguments to `suss extract`, after the command. Empty reads the packs from `suss.json`, or the ones `suss init` would pick when there is no file. `-p tsconfig.json -f express` chooses them for a TypeScript project, `--dir src -f fastapi` for Python, `--dir app -f rails` for Ruby. |
| `working-directory` | `.` | The directory to run `suss extract` in, relative to the repository root. |
| `version` | `latest` | The version of `@suss/cli` to install. |
| `install` | empty | A shell command that installs dependencies in the base checkout, such as `pnpm install --frozen-lockfile` or `npm ci && npm run build`. When it is empty, the base checkout shares the head's `node_modules` directories, which works when the pull request does not change dependencies. |
| `comment` | `true` | Whether to post the comment. Set it to `false` to read the outputs and do something else with them. |
| `findings` | `false` | Whether to add the findings the pull request introduced to the comment, after the diff. Errors and warnings print in full and info findings are counted. The whole report is `findings.txt` in the run's artifact. |
| `artifact-name` | `suss-diff` | The name of the run artifact that keeps both summary files and the diff. Two uses of the action in one workflow need two names. |
| `cache` | `true` | Whether to keep suss's per-file cache and each commit's summaries in the repository's actions cache. See [Caching](#caching). |
| `token` | `github.token` | The token used to post the comment. It needs `pull-requests: write`. |

## Outputs

| Output | What it is |
| --- | --- |
| `changed` | How many units changed behavior, as a number. |
| `diff` | The path of the rendered diff. |
| `before` | The path of the summaries read from the base commit. |
| `after` | The path of the summaries read from the head commit. |

A later step can test `changed`:

```yaml
      - uses: nimbuscloud-ai/suss-action@v0
        id: suss
      - if: steps.suss.outputs.changed != '0'
        run: echo "::notice::${{ steps.suss.outputs.changed }} units changed behavior"
```

## How it reads the base

`actions/checkout` has already checked out the head. The action fetches the base commit, adds it as a git worktree under the runner's temporary directory, and runs the same `suss extract` there. The worktree is named after the repository, so file paths are the same on both sides and every unit pairs with itself.

A pull request from a fork gets a read-only token, so the comment step fails there. The diff is still in the job log and in the artifact. To skip the comment for forks:

```yaml
        with:
          comment: ${{ github.event.pull_request.head.repo.full_name == github.repository }}
```

## Caching

Reading a large project takes a while, and the action reads it twice. Two caches cut that time down. Both live in the repository's actions cache, and both are on by default.

The first is suss's own per-file cache, the `.suss/cache` directory next to the project. A file the pull request did not touch is not read again, so a run that changes one file reads that file and whatever depends on it.

The second stores the summaries of each commit, and it is why the workflow above has a `push` trigger. On a push, the action reads the commit, saves its summaries under that commit, and stops, with no diff and no comment. A pull request whose base is that commit restores those summaries and skips the base checkout.

Both caches are keyed on the installed version of `@suss/cli` and on `extract` and `working-directory`, so a new release or a change to the packs starts them again from empty. Set `cache: false` to read everything on every run.

The job's log shows what a run reused. `Cache restored from key: suss-summaries-` means that the base came from the second cache. If `extract` contains `-f`, each read also prints how long it took, and its last line says what the first cache gave.

## Where this comes from

The action's source is [`.github/actions/inspect-diff`](https://github.com/nimbuscloud-ai/suss/tree/main/.github/actions/inspect-diff) in the suss repository, and each suss release copies it here and tags it. Open issues and pull requests there. [Run suss in CI](https://suss.sh/guides/ci-integration) covers the rest of what suss can do in a workflow, and [`suss inspect`](https://suss.sh/reference/cli/inspect) explains each line of the diff.

Licensed under Apache 2.0.
