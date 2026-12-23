---
title: suss corroborate (experimental)
description: Run each handler against the claims suss derived for it, and record what execution said beside the derived claim.
---

# `suss corroborate` (experimental)

`suss corroborate` extracts your code as usual, then executes each handler to see whether it behaves the way the summary says it does. Run it when you want evidence that a summary is right before you trust a finding built on it.

It writes the same summaries `extract` writes, with a verdict added to each claim it was able to test.

The handlers run with the permissions of whoever starts the command, and suss doesn't limit what they can do. Use it only on code you would run yourself.

```
$ suss corroborate --experimental --dir fixtures/express -f express
Ran 4 of 4 summaries against their own code.
  GET /users/:id: 4 claims, 1 held, 3 untried
  GET /old-profile: 1 claim, 1 held
  GET /moved: 1 claim, 1 held
  /webhooks/:source: 1 claim, 1 held
Every claim that could be tried held up.
Untried claims need a dependency the sandbox does not have, or an input the sampler did not find. They stay at their static confidence.
```

## Flags

```
suss corroborate --experimental [-p <tsconfig> | --dir <directory>] [-f <pack> ...]
                 [-o <output.json>] [--runs <n>] [--attempts <n>]
```

| Flag | What it does | Default |
|---|---|---|
| `--experimental` | The command is early, and its scope and output will change. Without this flag the run stops. | required |
| `-p`, `--project <path>` | The tsconfig covering the code to read. | the nearest tsconfig |
| `--dir <path>` | Read this directory, for a project without a tsconfig. | the working directory |
| `-f`, `--framework <name>` | Which pack to read with. Repeatable, and the same names [`extract`](/reference/cli/extract#pack-names) takes. | the packs in `suss.json`, or what `init` would pick |
| `--runs <n>` | Verdict-producing executions to aim for per claim. | `25` |
| `--attempts <n>` | Sampling attempts per claim before giving up. | `300` |
| `-o`, `--output <path>` | Write the annotated summaries to a file. | stdout |

## How it works

It runs a normal extraction. Then, for every summary in scope, it does three things:

1. It generates request inputs that satisfy a transition's own extracted conditions.
2. It executes the handler with a stub response object.
3. It compares the status it observed with the one the summary claimed.

suss runs the handler's own function without the rest of its file. The output calls that the sandbox, and a claim stays untried when the handler needs something from outside it.

The verdict lands on `transition.confidence.corroboration`:

| Verdict | What it means |
|---|---|
| `observed` | Every satisfying run produced the claimed status. |
| `refuted` | Some run produced a different status. The counterexample, with the request, the observed status and the claimed one, is attached to the summary and printed. Either suss read the handler wrongly, or the handler returns a status its summary doesn't claim. |
| `untested` | The sampler didn't find a satisfying input, or every run hit a dependency the sandbox can't supply, such as a database or another service. The claim keeps its static confidence. |

## Limitations

The command tests only `handler` summaries the express or fastify pack recognized, and only claims with a literal status code. It skips everything else and leaves it as it was.

That is why `--experimental` is required: the scope and the report format will both change as coverage grows.

## Exit codes

| Code | When |
|---|---|
| `0` | Every claim that could be tried held up, or the run didn't have anything in scope. |
| `1` | A claim was refuted by execution; `--experimental` was left off; `--runs` or `--attempts` wasn't a positive whole number; a `-p` path without a tsconfig or a `--dir` that doesn't exist; or the project has no packs to read with. |

[Exit codes](/reference/cli/exit-codes) lists what every command returns to the shell.
