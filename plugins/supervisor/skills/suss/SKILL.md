---
name: suss
description: Asks suss what reads, writes or calls a route, table, queue or function in this repository, with the file and line of each caller, and checks both sides of every boundary for places where they disagree. Use it before changing something other code depends on (a route, a response body, a table, a queue message, a function signature), after an edit that crosses a boundary, and before opening a pull request. Reads TypeScript, Python and Ruby.
license: Apache-2.0
---

# suss

suss reads the code on both sides of each boundary in a repository: a route and the clients that call it, a table and the code that reads and writes it, a queue and the code on each end. It answers questions about them with the file and line, and `check` reports where the two sides disagree. It reads the working tree on this machine, without using AI, so the same code gives the same answer.

## When to use it

- **Before changing something other code depends on.** Ask what reads, writes or calls it, and look at each caller before you edit.
- **After an edit that crosses a boundary.** Run a check. Fix what it reports, or tell the developer why a finding should stay.
- **Before opening a pull request.** Check against the base branch, which keeps only the findings the branch introduced.

## How to run it

Use the tools of the suss MCP server when the host has them. Otherwise run the CLI from the repository root. `npx` fetches it when the project has not installed it.

| To | MCP tool | Shell |
|---|---|---|
| Ask one question | `suss_ask` with a `question` | `npx @suss/cli ask "<question>" --json` |
| Check every boundary | `suss_check` | `npx @suss/cli check --json` |
| Check what this branch introduced | `suss_check` with `base: "origin/main"` | `npx @suss/cli check --base origin/main --json` |
| See which boundaries paired | `suss_boundaries` | `pairs` and `unmatched` in `check --json` |
| Find out why answers look thin | `suss_status` | `unread` in `check --json` |
| Report a wrong finding, missed bug, crash or slow run | `suss_feedback` | `npx @suss/cli feedback <kind>` |

If the repository has no `suss.json`, run `npx @suss/cli init --write` once and show the developer what it printed. It writes the packs suss found, so later runs read the same ones.

## The questions

A question has to be in one of these forms. Spell a boundary the way suss prints it, such as `GET /users/{id}`, `postgresql:orders` or `aws.sqs:jobs`.

```
what reads <boundary>
what writes <boundary>
what calls <unit or boundary>
how is <unit or boundary> used
what invokes <boundary>
what can I project from <boundary>
what does <unit> reach
what reaches <target>
what does <package or unit> provide
why does <unit> reach <boundary>
why does <name> at <file>:<line> resolve to <target>
```

`what calls` on a route, a table or a queue lists every unit that uses it from outside, with what each one does there. `how is ... used` groups the calls into a helper or a boundary by what they pass it. `npx @suss/cli ask` without a question prints the list.

## Reading an answer

An answer is `{ question, shape, subject, found, headline, items, needs, caveats }`.

- Read `found` first. When it is false, `needs` lists the input that would let suss answer, such as a pack or a spec it was not given. Act on it or tell the developer. An empty `items` with `found: false` does not mean the thing has no callers.
- `caveats` has a `warning:` line for each call suss could not follow, with its file and line. When there are caveats, the list may be missing callers, so look at those call sites before relying on it.
- Exit code 1 means the question was not one of the forms, or suss didn't read anything at the boundary it named. Compare the spelling with `suss_boundaries` or the `pairs` in `check --json`.

## Reading a check

`check --json` writes `{ findings, run, pairs, unmatched, ... }`.

- Read `run` before `findings`. An entry there means the run did not get far enough to compare anything. `nothingPaired` (exit 3) means every boundary was missing a side. `noPackMatched` (exit 4) means suss didn't find a pack that recognizes the source, and `init` shows what it looked for.
- No findings means the two sides agreed only when `pairs` is not empty. A boundary in `unmatched` was not compared at all.
- Each finding has a `kind`, a `severity`, the `boundary`, and a `provider` and `consumer` with the file and line. Severity decides the exit code. It does not decide what to do.
- Before changing code for a finding, read the entry for its kind at https://suss.sh/reference/findings, including when the finding is legitimate. Some kinds have no single fix, and the choice depends on what runs in production, which suss cannot see. Ask the developer when it is not clear.
- When the developer accepts a finding, suss prints a `.sussignore` rule for it. Show them the rule rather than adding it yourself.

The kinds that come up most:

| Kind | What it means |
|---|---|
| `misreadProviderResponse` | A consumer reads a field that the response it gets does not have, so it reads undefined. |
| `restMethodOnUnknownPath` | A client calls a path its own service does not serve, usually a route that was renamed. |
| `boundaryFieldUnknown` | Code reads or writes a field the other side does not declare, such as a column a table lacks. |
| `unhandledProviderCase` | A provider can return a status that a consumer branch doesn't handle. |
| `deadConsumerBranch` | A consumer handles a status the provider never returns. |
| `lowConfidence` and other info kinds | suss could not finish reading one side. This is about suss, not a claim that the code is wrong. |

## When suss looks wrong

If an answer disagrees with code you can read, tell the developer what you asked, what suss said and what the code shows. Call `suss_feedback` (or `npx @suss/cli feedback`) to draft a report and show the link to the developer. Never open an issue or a pull request on suss yourself.

The full command reference is at https://github.com/nimbuscloud-ai/suss/blob/main/AGENTS.md.
