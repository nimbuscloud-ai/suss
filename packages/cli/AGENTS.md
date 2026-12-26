# AGENTS.md

suss reads a codebase and writes down what each execution path does:
which routes it serves, which stores it touches, which fields it reads
and writes, which statuses it returns. It then compares two sides of a
boundary and reports where they disagree. A coding agent can drive all
of it from the commands below.

Everything suss produces starts from the summary JSON. Every command
either prints it or compares it. Anything a command tells you, you can
also get by reading the file yourself.

## Setup

```
suss init
```

It reads `package.json`, finds the frameworks and the spec files, and
offers to write `suss.json` with the commands this project needs and a
suss section in the repository's coding-agent instruction files. Say
yes, or run `suss init --write` to write them without being asked, which
is what an agent does. Later runs read `suss.json`, and rerunning
`suss init --write` refreshes the marked suss block even when `suss.json`
is already there.

A bare `suss check` reads the specs `init` finds even when there's no
`suss.json`. The file matters in the `extract` and `contract` loop
below. If you skip a spec there, the report from `check --dir` lists the
spec you skipped only when `suss.json` lists it. Without the file, the
boundaries whose other side is in that spec go unpaired, and the report
doesn't say why. In CI, `init` prints the commands instead of prompting.

## Read-only checkouts

suss keeps an extraction cache in `.suss` under the project. In a git
worktree it uses the main checkout's, and every worktree of a
repository shares one cache.

Pass `--cache-dir <path>` to `init`, `extract`, `inspect`, `check`,
`ask` or `map`, or set `SUSS_CACHE_DIR`, and the cache goes there
instead. The flag wins. Then suss doesn't write anything into the
checkout except where you give `-o`.

## Commands

| You want | Run |
|---|---|
| A structured description of what the code does | `suss extract` |
| The same, from a spec instead of code | `suss contract --from openapi` |
| Where two sides of a boundary disagree | `suss check` |
| The findings a branch introduced | `suss check --base origin/main` |
| To read what the summaries say | `suss inspect` |
| One question about one boundary | `suss ask` |
| A draft report and link for a wrong finding, missed bug, crash, slow run or library request | `suss feedback` |

A normal run is `extract`, then `contract` once for every spec, then
`check` over the directory both of them wrote to:

```
suss extract -f express --dir src -o .suss/code.json
suss contract --from openapi openapi.yaml -o .suss/spec.json
suss check --dir .suss --json
```

`check` exits with a code that says how the run ended:

| Code | What happened | Under `run` in the JSON |
|---|---|---|
| 0 | Every finding stayed below `--fail-on`, or the repository has no source suss reads | empty, or `notCovered` |
| 1 | A finding reached `--fail-on` | |
| 3 | suss didn't compare anything, because every boundary was missing a side | `nothingPaired` |
| 4 | A bare `check` found source but couldn't find a pack that matches it | `noPackMatched` |

A run that doesn't pair anything fails. Both that run and a run where
both sides agreed print "no findings", and the failure lets automation
tell them apart. It gets a separate exit code, 3, to keep it apart from
a run that found an error. The run finding says what happened and what to do next. A
parser of the JSON doesn't need the exit code. Pass `--allow-empty` when
you expect an empty run, and it exits 0.

The flags for every command are in [docs/reference/cli/index.md](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/cli/index.md).

## `suss ask`

`suss ask` reads the summaries already on disk. A question costs one
file read. suss doesn't extract anything again.

```
suss ask "what writes aws.dynamodb:orders" --dir .suss --json
```

Without `--dir` or a summaries file, `ask` reads the project first,
the way a bare `check` does, and then answers.

It takes eleven questions, worded like this:

- `what can I project from <boundary>`, also `what does <boundary> declare`
- `what reads <boundary>`
- `what writes <boundary>`
- `what invokes <boundary>`
- `what calls <unit or boundary>`
- `what does <unit> reach`
- `what reaches <target>`
- `what does <package or unit> provide`, also `what does <package> export`
- `how is <unit or boundary> used`
- `why does <unit> reach <boundary>`
- `why does <name> at <file>:<line> resolve to <target>`

Run `suss ask` without a question and it prints this list back.

`what calls` on a route, a table or a queue lists every unit that
calls it from outside, the same units `what reads` and `what writes`
list, and says what each one does there. Units that call the code
serving it as a function come after them. For a route it lists the
same clients that `check` pairs with the route.

A route written out in full, such as `POST /orders`, means that route
alone: the same method and path, whatever each side calls its
parameters. `POST /orders/{id}/cancel` is a different route.

`how is` takes a helper, a class or a boundary, such as `how is
Outbound.fetch used` or `how is Setting used`. It lists every call into
it, grouped by what each call passes into the boundary, such as the
key a store call selects by.

Then it lists the callers by class or module, with the routes and jobs
that reach each one, the condition each call runs under, how the helper
can fail, and the calls around it that suss couldn't follow. `what
calls` stays the flat list of callers.

Five of them also have a symbol form, such as `<- <unit>` and
`<unit> ->`. The reference for
[`suss ask`](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/cli/ask.md)
lists the rest, along with the spellings a boundary accepts.

`--dir` points at the summaries to read. `--project` points at the
source for a why question, when the source isn't in the working
directory. `--json` returns `{ question, shape, subject, found,
headline, items, needs, caveats }`, and a why answer adds the chain and
how each hop was resolved. When `found` is false, act on `needs`. It
lists the input that would let suss answer.

A why question reads the file it asks about again, using the adapter
for that file's language. TypeScript, Python and Ruby each have one.
Go doesn't have one for these questions yet.
When the adapter can't read the source, the answer includes a caveat
that it couldn't read the file.

suss reads the routes of axum servers in Rust. It doesn't follow what a
handler calls yet, and `suss ask "why ..."` can't resolve a name in Rust
code.

Exit code 0 means the question parsed and its subject is in these
summaries, even when the answer is empty. Exit code 1 means the
question wasn't one of the eleven, or these summaries don't have
anything at the boundary it asked about.

## Findings

Every finding kind has an entry in
[docs/reference/findings/index.md](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/findings/index.md).
The entry lists what emits it, shows an example of the output, and
explains when the finding is legitimate and when it points at a bug.

A run produces up to three lists, and each has its own format.
`findings` lists places where two sides of a boundary disagree.
`intent` lists places where the code and a document your team wrote
disagree, and it appears when you pass `--intent`. `run` lists the
reasons a run couldn't get far enough to compare anything. Read all
three. A parser that reads only `findings` will miss a run that failed
because it didn't compare anything.

Before acting on a finding, read the legitimate case in its entry.
Several kinds have no single fix. `unhandledProviderCase` fires when a
provider can return something its consumers don't handle. You might
change the consumer, change the provider, or leave it alone, and the
choice depends on whether that branch is reachable in your deployment.
suss can't see that.

Severity decides the exit code. It doesn't tell you what to do. The
default threshold is `error`. Warnings and info findings print without
failing the run. When a finding points at one transition, or at one
column of a table, suss prints a `.sussignore` rule you can paste.
Accepting the finding puts the decision on record once. The next run
doesn't ask anyone to make the same call again.

## MCP server

`@suss/mcp` offers the same questions to a model as MCP tools. The model
can ask one in the middle of a task without having to remember this
file:

```bash
npx @suss/mcp /path/to/project
```

`suss_ask` takes the eleven questions. `suss_check` compares both sides
of every boundary, and with a `base` such as `origin/main` it keeps
the findings the branch introduced. `suss_boundaries` lists the
boundaries.
`suss_stub_draft` drafts a stub for a package suss can't read into,
from how the project calls it. `suss_intent_outcomes` lists the
outcomes the boundary intent documents declare, as the `link` a PRD
scenario writes. `suss_status` reports which commands the server ran,
which of them failed, and what the reads didn't read. `suss_feedback`
drafts a report about a wrong finding, a missed bug, a crash, a slow
run or a library suss has no pack for, and returns the link to its
GitHub form without posting anything.

The server extracts again whenever a source file changes. What it
returns describes the tree as it is now, even if `extract` hasn't run
since the last edit. That matters most in the loop described next.

## Workflow

By the time CI runs, the code is already written, and all CI can do
is reject it. Run extract and check while the code is being written,
and keep the merge gate as a backstop.

For an agent, that means reading a file's summary before changing the
file, and asking `what reads`, `what calls` or `how is ... used`
before changing something other code depends on. Use `--json` and act on the findings
in it. Whoever fixes a failed check needs the JSON behind it to go on.

In Claude Code, the suss plugin does this after every edit. Before the
first edit for a request, it has the agent write a change list, the
behavior changes it intends, and when the agent stops it checks the
work against that list with `suss intent check`. Installing it and
what each hook does:
[docs/guides/supervise-an-agent.md](https://github.com/nimbuscloud-ai/suss/blob/main/docs/guides/supervise-an-agent.md).

## Stable output

The summary format is versioned. Pin to `v0` and check the schema
version before parsing:
[docs/reference/summary-format.md](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/summary-format.md).

The text `inspect` and `check` print for people isn't a stable
interface. Use `--json` on `check`, `ask`, `inspect --diff`, and
`inspect --flow`. What each language and module system supports is in
[docs/reference/compatibility.md](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/compatibility.md).

## Library API

The CLI wraps these libraries, and you can call them from Node:

```ts
import { parseSummaries, diffSummaries } from "@suss/behavioral-ir";
import { checkAll, checkPair } from "@suss/checker";
```

`parseSummaries` validates the JSON and narrows its type. `checkAll`
pairs a whole set of summaries by boundary, and `checkPair` compares
two. `diffSummaries` reports what changed between two runs.

## Empty runs

An empty report has five possible causes, and you can tell them
apart by the exit code or by the entry under `run`.

- suss didn't pair anything. This exits 3 and reports how many
  summaries were read, under `nothingPaired`. Pass `--allow-empty` when
  you expect an empty run.
- A bare `check` didn't find a pack that matches the project's source.
  This exits 4, under `noPackMatched`. Run `suss init` to see what it
  looked for.
- The repository has no TypeScript, JavaScript, Python, Ruby, Go or Rust
  source, such as a dbt project. `check` prints one line saying suss
  doesn't cover it and exits 0, under `notCovered`.
- A pack read your files and didn't recognise any of them. The pack health
  block shows this; see
  [docs/guides/fix-an-empty-run.md](https://github.com/nimbuscloud-ai/suss/blob/main/docs/guides/fix-an-empty-run.md).
- Both sides agree. This is the only case where an empty report means
  the two sides match.

## Further reading

- [Docs site](https://suss.sh/)
- [What a boundary is](https://github.com/nimbuscloud-ai/suss/blob/main/docs/theory/boundary-semantics.md)
- [Write a pack](https://github.com/nimbuscloud-ai/suss/blob/main/docs/packs/write-a-pack.md) for a framework suss
  doesn't read yet
- [Accept a finding](https://github.com/nimbuscloud-ai/suss/blob/main/docs/guides/accept-a-finding.md)
