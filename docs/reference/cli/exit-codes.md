---
title: suss CLI exit codes
description: What each suss command returns to the shell, and what each code means.
---

# Exit codes

Every command exits `0` or `1`, except `check`. It also exits `3` when it didn't have anything to compare, and `4` when it didn't find a pack for the project's source.

## `suss check`

| Code | What happened | Under `run` in the JSON |
|---|---|---|
| `0` | Every finding stayed below `--fail-on`. A bare `check` in a repository without any TypeScript, JavaScript, Python, Ruby, Go or Rust source prints one line saying suss doesn't cover it and exits `0` too. | nothing, or `notCovered` |
| `1` | A finding reached `--fail-on`, or `--fail-on-unreadable` or `--fail-on-unpaired` fired, or the command line was wrong. This is the code CI already fails on. | nothing, `unreadableInput` or `mostlyUnpaired` |
| `3` | suss didn't compare anything. It didn't find a boundary with both sides, or it didn't read any summaries. `--allow-empty` turns this into `0`. | `nothingPaired` |
| `4` | A bare `check` found source but couldn't find a pack that recognized any of it. `--allow-empty` doesn't change this, because a read never ran. | `noPackMatched` |

`2` isn't used. The shell and most tools use it for a bad command line.

You don't need the code to tell these apart. `check --json` and the MCP `suss_check` tool put a run finding of the kind in the last column under `run`.

A finding decides the run before any run finding does. A run that doesn't pair anything and also passes the `--fail-on-unpaired` floor exits `3`.

`check --base` exits the same way, since it compares the base revision with the working tree through the same check.

## Every command

| Command | Exits `0` | Exits `1` |
|---|---|---|
| `suss --help`, `suss --version`, `suss` without a command | Always. Any command given `--help` prints the usage and exits `0` too. | Never, though an unknown command name prints the usage and exits `1`. |
| [`init`](/reference/cli/init) | Declining every question, cancelling, and a failed install all end the same way. A failed install prints what npm said and leaves you the command to retry. | A flag `init` doesn't take, `--overwrite` without `--write`, or `--json` with `--write`. |
| [`extract`](/reference/cli/extract) | It produced at least one summary, or ran with `--allow-empty`, and neither `--gaps strict` nor `--fail-on-pack-error` found something to fail on. | See [Exit `1` from `extract`](#exit-1-from-extract). |
| [`contract`](/reference/cli/contract) | The source loaded and suss read at least one boundary from it, or ran with `--allow-empty`. | suss didn't read a boundary from the source and `--allow-empty` wasn't passed; a missing `--from`, a source that isn't one of the ten, a missing path, a fetch that failed, or a file suss couldn't parse. |
| [`check`](/reference/cli/check) | Every finding is below `--fail-on` (`error` by default) after suppressions, or the repository doesn't have any source suss reads. | Something at or above the threshold; `--at` didn't match anything; `--fail-on-unpaired` or `--fail-on-unreadable` fired; or the arguments don't make a form (one positional file, `--dir` together with files, `--at` with two files, `--at` together with `--intent`). A run that didn't pair anything exits `3`, and a project that doesn't match any pack exits `4`, as the table above says. |
| [`inspect`](/reference/cli/inspect) | It rendered. | The file is missing or isn't valid summary JSON; a flag `inspect` doesn't take; `--changed-files`, `--budget` or `--chain` without `--diff`; `--diff` with fewer than two files; an `--at` target that doesn't match anything, or `--at` with `--diff` or `--flow`; or, run without arguments, a project that doesn't match any pack. |
| [`inspect --flow`](/reference/cli/inspect#suss-inspect-flow) | It worked out an answer, including when it can't find anything that serves the request. | The request wouldn't parse, there were no summaries to read, or the entry node is ambiguous. |
| [`ask`](/reference/cli/ask) | The question is one of the eleven and its subject is in the summaries it read, even when the answer is empty. Running `suss ask` without a question prints the list and exits `0`. | The question isn't one of the eleven, the summaries don't have anything at the boundary it asked about, or a why question's chain isn't one the run contains. |
| [`map`](/reference/cli/map) | The page was written, whether or not anything paired. | suss didn't find a pack for the project, or a flag was wrong. |
| [`corroborate`](/reference/cli/corroborate) | Every claim that could be tried held up, or the run didn't have anything in scope. | A claim was refuted by execution; `--experimental` was left off; `--runs` or `--attempts` wasn't a positive whole number; a `-p` path without a tsconfig or a `--dir` that doesn't exist; or the project has no packs to read with. |
| [`infer stub`](/reference/cli/infer#suss-infer-stub) | A draft was written, or printed with `-o -`. | The project doesn't refer to the package through a call, an import, a require or a superclass. Also when the target file already exists, or `-o` points at one path for a Python package that drafts several. |
| [`infer intent`](/reference/cli/infer#suss-infer-intent) | At least one doc was written. | suss couldn't draft intent for any boundary in the summaries, or `--into` points at a folder that already has intent docs. |
| [`infer prd`](/reference/cli/infer#suss-infer-prd) | At least one PRD was written. | Every boundary intent already has a scenario pointing at it, a document in the folder is still an uncurated draft, or `--into` points at a folder that already has PRDs. |
| [`intent outcomes`](/reference/cli/intent#suss-intent-outcomes) | At least one curated boundary intent document declares an outcome. | The folder has no boundary intent, everything in it is still an uncurated draft, or there is no folder at the path `--from` gives. |
| [`intent check`](/reference/cli/intent#suss-intent-check) | Every entry of the change list is done or unchecked, and every change is one an entry asked for or an `explained` line keeps. | An entry isn't done; a boundary changed without an entry asking for it; the change list doesn't fit its schema; or `--before` and `--after` are missing, are one folder and one file, or have no summaries file in common. |
| [`intent keep`](/reference/cli/intent#suss-intent-keep) | At least one document was written. | It didn't write anything, because the entries didn't compile to any document or every document was already there; or `--dir` or `--audience` is missing. |

`infer` and `intent keep` also exit `1` when every file they would write goes through a link out of the repository.

### Exit `1` from `extract`

- It didn't produce anything and `--allow-empty` wasn't passed. Under `--out-dir`, that means any one extract entry didn't produce anything.
- Under `--out-dir`, or a bare extract of several reads, any one read failed.
- `--gaps strict` recorded a gap, or suss threw an error on a file or a function under it, or couldn't open a file. In the other modes suss goes on without that file or function, and the run doesn't fail because of it.
- `--fail-on-pack-error` was on and a pack threw, was left out for want of an option, or has a path in its config that doesn't point at anything.
- The command line or a pack couldn't be used: an unknown pack, a `-p` path without a tsconfig, a `--dir` that doesn't exist, a bad `--lang` or `--gaps` value, or a pack config the pack can't read.
- Extraction threw.

### A usage failure with `--json`

When `--json` is among the arguments, the reason for a usage failure arrives on stdout as `{"error": "..."}` as well as on stderr.

Plain `inspect` doesn't take `--json`. Given the flag, it prints on stderr which commands give JSON instead, and leaves stdout empty.

### `--fail-on-empty`

`--fail-on-empty` is gone from both `extract` and `check`. A run that doesn't find or pair anything now fails by default. Passing the old flag exits `1` and says to use `--allow-empty` instead.

## Suppressions and the check threshold

A `.sussignore` rule changes what counts toward `--fail-on`. A finding suppressed with `mark` or `hide` doesn't count; one suppressed with `downgrade` counts at the downgraded severity. See [Accept a finding](/guides/accept-a-finding).
