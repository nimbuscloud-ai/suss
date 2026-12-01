---
title: suss CLI exit codes
description: What each suss command returns to the shell, so a CI job can tell a finding from a crash.
---

# Exit codes

Every command exits `0` or `1`, except `check`, which also exits `3` and `4` so CI can tell a run that found an error from a run that had nothing to compare.

## `suss check`

| Code | What happened | Under `run` in the JSON |
|---|---|---|
| `0` | Nothing reached `--fail-on`. A bare `check` in a repository with no TypeScript, JavaScript, Python or Ruby source prints one line saying suss does not cover it and exits `0` too. | nothing, or `notCovered` |
| `1` | A finding reached `--fail-on`, or `--fail-on-unreadable` or `--fail-on-unpaired` fired, or the command line was wrong. This is the code CI already fails on. | nothing, `unreadableInput` or `mostlyUnpaired` |
| `3` | Nothing was compared. No boundary had both sides, or no summaries were read. `--allow-empty` turns this into `0`. | `nothingPaired` |
| `4` | A bare `check` found source and no pack recognized anything in it, so nothing was extracted. `--allow-empty` does not change this, because no read ran. | `noPackMatched` |

`2` is not used. The shell and most tools use it for a bad command line, so `check` leaves it alone.

You do not need the code to tell these apart. `check --json` and the MCP `suss_check` tool put a run finding of the kind in the last column under `run`.

A finding decides the run before any run finding does. A run that pairs nothing and also passes the `--fail-on-unpaired` floor exits `3`.

`check --base` exits the same way, since it compares the base revision with the working tree through the same check.

## Every command

| Command | Exits `0` | Exits `1` |
|---|---|---|
| `suss --help`, `suss --version`, `suss` with no command | Always. Any command given `--help` prints the usage and exits `0` too. | Never, though an unknown command name prints the usage and exits `1`. |
| [`init`](/reference/cli/init) | Declining every question, cancelling, and a failed install all end the same way. A failed install prints what npm said and leaves you the command to retry. | A flag `init` does not take, `--overwrite` without `--write`, or `--json` with `--write`. |
| [`extract`](/reference/cli/extract) | It produced at least one summary, or ran with `--allow-empty`, and neither `--gaps strict` nor `--fail-on-pack-error` found something to fail on. | See [Why `extract` exits `1`](#why-extract-exits-1). |
| [`contract`](/reference/cli/contract) | The source loaded and suss read at least one boundary from it, or ran with `--allow-empty`. | suss didn't read a boundary from the source and `--allow-empty` was not passed; no `--from`, a source that is not one of the ten, no path, a fetch that failed, or a file suss could not parse. |
| [`check`](/reference/cli/check) | Nothing at or above `--fail-on` (`error` by default), after suppressions, or a repository with no source suss reads. | Something at or above the threshold; `--at` matched nothing; `--fail-on-unpaired` or `--fail-on-unreadable` fired; or the arguments do not make a form (one positional file, `--dir` together with files, `--at` with two files, `--at` together with `--intent`). A run that paired nothing exits `3` and a project no pack matched exits `4`, as the table above says. |
| [`inspect`](/reference/cli/inspect) | It rendered. | The file is missing or is not valid summary JSON; a flag `inspect` does not take; `--changed-files`, `--budget` or `--chain` without `--diff`; `--diff` with fewer than two files; or, given nothing, a project where nothing matched a pack. |
| [`inspect --flow`](/reference/cli/inspect#suss-inspect-flow) | It worked out an answer, including when nothing serves the request. | The request would not parse, there were no summaries to read, or the entry node is ambiguous. |
| [`ask`](/reference/cli/ask) | The question is one of the eleven and its subject is in the summaries it read, even when the answer is empty. Running `suss ask` with no question prints the list and exits `0`. | The question is not one of the eleven, nothing in the summaries is at the boundary it asked about, or a why question's chain is not one the run contains. |
| [`map`](/reference/cli/map) | The page was written, whether or not anything paired. | No pack matched the project, so there was nothing to map, or a flag was wrong. |
| [`corroborate`](/reference/cli/corroborate) | Every claim that could be tried held up, or nothing was in scope. | A claim was refuted by execution; `--experimental` was left off; `--runs` or `--attempts` was not a positive whole number; a `-p` path with no tsconfig or a `--dir` that does not exist; or the project has no packs to read with. |
| [`infer stub`](/reference/cli/infer#suss-infer-stub) | A draft was written, or printed with `-o -`. | Nothing in the project refers to the package through a call, an import, a require or a superclass. Also when the target file already exists, or `-o` points at one path for a Python package that drafts several. |
| [`infer intent`](/reference/cli/infer#suss-infer-intent) | At least one doc was written. | No boundary in the summaries could be drafted as intent, or `--into` points at a folder that already has intent docs. |
| [`infer prd`](/reference/cli/infer#suss-infer-prd) | At least one PRD was written. | Every boundary intent already has a scenario pointing at it, a document in the folder is still an uncurated draft, or `--into` points at a folder that already has PRDs. |
| [`intent outcomes`](/reference/cli/intent#suss-intent-outcomes) | At least one curated boundary intent document declares an outcome. | The folder has no boundary intent, everything in it is still an uncurated draft, or there is no folder at the path `--from` gives. |
| [`intent check`](/reference/cli/intent#suss-intent-check) | Every entry of the change list is done or unchecked, and every change is one an entry asked for or an `explained` line keeps. | An entry is not done; a boundary changed where nobody asked; the change list does not fit its schema; or `--before` and `--after` are missing, are one folder and one file, or have no summaries file in common. |
| [`intent keep`](/reference/cli/intent#suss-intent-keep) | At least one document was written. | Nothing was written, because no entry compiled to a document or every document was already there; or `--dir` or `--audience` is missing. |

### Why `extract` exits `1`

- It produced nothing and `--allow-empty` was not passed. Under `--out-dir`, that means any one extract entry produced nothing.
- Under `--out-dir`, or a bare extract of several reads, any one read failed.
- `--gaps strict` recorded a gap.
- `--fail-on-pack-error` was on and a pack threw, was left out for want of an option, or has a path in its config that points at nothing.
- The command line or a pack could not be used: an unknown pack, a `-p` path with no tsconfig, a `--dir` that does not exist, a bad `--lang` or `--gaps` value, or a pack config the pack cannot read.
- Extraction threw.

### A usage failure with `--json`

When `--json` is among the arguments, the reason for a usage failure arrives on stdout as `{"error": "..."}` as well as on stderr, so a caller parsing stdout still gets the reason.

Plain `inspect` is the exception: it does not take `--json`, so it says so on stderr and leaves stdout empty.

### `--fail-on-empty`

`--fail-on-empty` is gone from both `extract` and `check`. A run that finds or pairs nothing now fails by default. Passing the old flag exits `1` and says to use `--allow-empty` instead.

## Suppressions and the check threshold

A `.sussignore` rule changes what counts toward `--fail-on`. A finding suppressed with `mark` or `hide` does not count; one suppressed with `downgrade` counts at the downgraded severity. See [Accept a finding](/guides/accept-a-finding).
