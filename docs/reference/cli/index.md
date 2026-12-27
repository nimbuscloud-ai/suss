---
title: suss CLI reference
description: Every suss command, the top-level flags, the environment variables it reads, the memory it asks for, and where each command writes.
---

# CLI reference

Everything ships in one package:

```bash
npm install --save-dev @suss/cli
```

## Commands

| Command | Reads | Writes |
|---|---|---|
| [`init`](/reference/cli/init) | `package.json`, schemas and deploy templates on disk | The commands to run, and `suss.json` if you accept it or pass `--write` |
| [`extract`](/reference/cli/extract) | TypeScript, Python, Ruby, Go or Rust source, through the packs you name | Summary JSON |
| [`contract`](/reference/cli/contract) | One of ten declared sources: an OpenAPI document, a deploy template, a database schema, and so on | Summary JSON, the same structure `extract` writes |
| [`check`](/reference/cli/check) | Summary files, and optionally a folder of intent docs | Findings, as text or JSON |
| [`inspect`](/reference/cli/inspect) | A summary file, a folder of them, or two of them | Text for a person, or JSON under `--diff` and `--flow` |
| [`ask`](/reference/cli/ask) | Summary files, and the source for a why question | One answer, as text or JSON |
| [`map`](/reference/cli/map) | The project, the way a bare `check` reads it, or a folder of summaries | One HTML page of the routes, fields, tables and env vars, and the summaries behind it |
| [`corroborate`](/reference/cli/corroborate) | Source, through the express or fastify packs | Summaries annotated with what running the code showed |
| [`infer`](/reference/cli/infer) | Observed calls, summaries, or curated intent docs | A YAML draft for you to finish |
| [`intent`](/reference/cli/intent) | Intent docs, or a change list and the summaries from before and after a change | Outcome ids, verdicts on each change, or intent docs kept from a change list |
| [`feedback`](/guides/report-a-problem) | A kind (`wrong-finding`, `missed-bug`, `support-request`, `crash` or `slow`) and optional flags | A draft report and the link to its GitHub form, as text or JSON; posts nothing |

`extract`, `inspect`, `check` and `map` run without any arguments. Each one reads `suss.json`, or picks the packs `init` would pick when there is no file, and prints the commands it ran to stderr. `ask` does the same when it's given a question without any summaries.

The summary JSON is the artifact every other command works from. `inspect` renders it and `check` compares two of them. Anything either one reports is also there in the JSON for you to read yourself.

Two commands compute an answer that isn't in any file. [`inspect --flow`](/reference/cli/inspect#suss-inspect-flow) walks the routing a set of summaries declares, and [`ask`](/reference/cli/ask) takes a question about one boundary and works out the answer from the summaries.

## Synopsis

`suss --help` prints these lines, then what each command does and the flags it takes.

```
suss init [<directory>] [--plain | --json | --write [--overwrite]]
suss extract [-p <tsconfig> | --dir <directory>] [--lang typescript|python|ruby|go|rust] [-f <pack>[=<config.json>] ...] [-o <output.json>] [--files <f1> <f2> ...] [--gaps strict|permissive|silent]
suss extract --out-dir <directory> [--dir <project>]
suss inspect [<summaries.json> | --dir <directory>]
suss inspect --diff <before.json | directory> <after.json | directory>
suss inspect --flow "<METHOD> <url>" [<summaries.json> | --dir <directory>] [--entry <name>] [--scope <document>] [--json]
suss check [--dir <directory>] [--intent <intent-dir>] [--all] [--json] [-o <output>]
suss check <provider.json> <consumer.json> [--all] [--json] [-o <output>]
suss check [--dir <directory>] --at <file[:line] | boundary | summary-id> [--json]
suss check [--dir <directory>] --since <earlier-directory> [--changed-files <file>] [--json]
suss check [--dir <directory>] --base <git ref> [--json]
suss ask "<question>" [--dir <directory> | <summaries.json>] [--project <directory>] [--all] [--json]
suss map [<directory>] [--dir <summaries>] [-o <page.html>] [--json] [--links editor|github]
suss contract --from <source> <spec> [-o <output.json>]
suss corroborate --experimental [-p <tsconfig> | --dir <directory>] [-f <pack> ...] [-o <output.json>]
suss infer stub <package> [-p <tsconfig> | --dir <directory>] [-o <file | ->]
suss infer intent --from <summaries.json | directory> [-o <directory> | --into <directory>]
suss infer prd --from <intent-directory> [-o <directory> | --into <directory>]
suss intent outcomes --from <intent-directory> [--json]
suss intent check <change-list> --before <dir | file> --after <dir | file> [--prompts <file>] [--json]
suss intent keep <change-list> --dir <dir | file> --audience <text> [--into <directory>]
suss feedback [wrong-finding | missed-bug | support-request | crash | slow] [--library <name>] [--language <lang>] [--finding-kind <kind>] [--severity <level>] [--json]
suss --version
```

In a synopsis, `<...>` marks a required value and `[...]` an optional one. Each command's page has every flag it takes.

## Top-level flags

| Flag | What it does |
|---|---|
| `-h`, `--help` | Print the usage and exit `0`. Running `suss` without a command prints all of it. Running a command with `--help`, as in `suss inspect --help`, prints only that command's usage lines and its options. |
| `-v`, `--version` | Print the installed version and exit `0`. |

## Environment variables

| Variable | Effect |
|---|---|
| `NO_COLOR` | Set it to anything and output is plain text without ANSI colour. |
| `TERM=dumb` | The same. Colour is also off whenever stdout isn't a TTY, as in a piped or redirected run. |
| `CI` | Set it to anything and the update notice is off. `suss init` detects CI separately and prints its commands rather than prompting, the same as `--plain`. |
| `SUSS_NO_UPDATE_NOTICE` | Set it to anything and the update notice is off. |
| `SUSS_CACHE_DIR` | A directory to keep suss's own files in, instead of `.suss` in the project. See [Cache and files](#where-suss-writes). The `--cache-dir` flag overrides it. |
| `SUSS_CACHE_MAX_MB` | How many megabytes the extraction cache keeps, 1024 when it isn't set. See [Cache and files](#where-suss-writes). |
| `NODE_OPTIONS` | A heap size set here with `--max-old-space-size` is the one suss runs with. Without one, suss picks its own, as [Memory](#memory) describes. |

An interactive run ends with one line on stderr when a newer suss is on the registry. You never get that line when the output is piped, and two variables turn it off everywhere.

## Cache and files {#where-suss-writes}

A command that extracts keeps a cache so the next run reads only what changed. It goes in `.suss/cache` under the folder being read, with a `.gitignore` inside it.

In a git worktree, it goes in the same folder of the main checkout instead, so every worktree of a repository shares one cache. A new worktree's first run reads again only the files that differ from what another checkout stored, as long as both have the same packages installed.

A `suss.json` or a workspace file can list a folder outside the repository, such as `../shared-api`. suss reads it, and keeps its cache in a subfolder of `.suss/cache` in the project you run the command in.

After you install, update or remove a package that a TypeScript project imports, the next run reads the whole project again. suss looks at the package's `package.json` to notice, so it can miss two changes:

- somebody edits a file inside `node_modules`
- a package is installed again with other contents under the same version

To read everything once, pass `--no-cache` to `suss extract`, or delete `.suss/cache`.

The cache has `<hidden>` in place of passwords, tokens and keys, the same as the summaries. [Hidden values](/reference/summary-format#hidden-values) says which ones suss recognizes. After an update that changes how the cache is written, the first run deletes what the older suss kept there. A summary file that suss 0.42 wrote with `-o` still has the values in it, until you run `suss extract` again.

### Moving the cache

In a checkout you may only read, that write fails or dirties the tree. Point the cache somewhere else with `--cache-dir`, or with `SUSS_CACHE_DIR` for every command in a shell:

```bash
suss check --cache-dir /tmp/suss-cache
SUSS_CACHE_DIR=/tmp/suss-cache suss extract --dir . -o /tmp/summaries.json
```

`init`, `extract`, `inspect`, `check`, `ask` and `map` take the flag, and the flag wins over the variable. The MCP server takes the same flag as an argument (`suss-mcp <project> --cache-dir <path>`) or reads the variable, and keeps its record for the plugin's hooks there too.

Several projects can share one directory, because each gets a subfolder named for a hash of its path. For the extraction cache in a git repository, the hash is of the repository and the folder's place in it. The worktrees still share one cache there.

### File locations

| What | Where it goes | With the cache moved |
|---|---|---|
| The extraction cache | `.suss/cache` under the folder being read, or the main checkout's in a worktree | A subfolder of the cache directory |
| The cache of a folder outside the repository that `suss.json` or a workspace file lists | A subfolder of the project's `.suss/cache` | A subfolder of the cache directory |
| The `map` page and the summaries behind it | `.suss` in the project | A folder for the project under `map` in the cache directory |
| What you asked for: `-o`, `--into`, `--out-dir`, and the files `init --write` creates | Where you said | Where you said |
| The update-check stamp, the temporary summaries a bare `check` reads, and the MCP server's socket | The system temp folder | The system temp folder |

With the cache moved, a command writes into the project only where you asked it to.

If `.suss` or one of the folders above is a link that leads out of the repository, suss doesn't write there. It reads without a cache and says so on stderr, and `map` stops and asks for `--cache-dir`. A link that stays in the repository works like a folder. The same happens when suss can't open `.suss`, for example because another user made it.

`extract` also reads without a cache when the `--dir` or the tsconfig you pass goes through a link out of the repository. To keep a cache for it, pass the folder's own path or `--cache-dir`.

### Cache size

The extraction cache keeps 1 GB, or the number of megabytes `SUSS_CACHE_MAX_MB` says. When a write takes it past that, suss removes what the checkouts used longest ago stored, and a file two checkouts share stays as long as one of them does.

The checkout that is writing keeps what it stored however large it is. What a removed worktree stored goes at the next write.

## Memory

suss picks a V8 heap limit from the memory of the machine, or of the container when that has less. Node's own limit is about 4 GB on a 16 GB machine. A large project can need more than that, and under Node's limit such a run stops partway with "JavaScript heap out of memory".

A bare `check` or `map` reads a project in several processes at once, and they share the memory. When one of the reads has 8 MB of source or more, suss may run fewer at once and give each one a larger heap:

| Machine or container | One read | Three reads, all under 8 MB | Three reads, one of them larger |
|---|---|---|---|
| 8 GB | 5 GB | one at a time, 5 GB each | one at a time, 5 GB each |
| 16 GB | 11 GB | one at a time, 11 GB each | one at a time, 11 GB each |
| 24 GB | 16 GB | two at a time, 8 GB each | two at a time, 8 GB each |
| 32 GB | 16 GB | three at a time, 7 GB each | two at a time, 11 GB each |
| 64 GB | 16 GB | three at a time, 15 GB each | three at a time, 15 GB each |

The reads together stay under three quarters of the memory, counting the 1 GB or so each process uses beside its heap. suss can't see what other programs use, so several suss commands at once can still run a machine out of memory.

To choose the size yourself, put it in `NODE_OPTIONS`. suss uses a size set there as it is, for every read:

```bash
NODE_OPTIONS=--max-old-space-size=12288 suss extract
```

On `check` and `map`, `--read-memory` does the same and wins over `NODE_OPTIONS`.

### Memory cost

The limit is a ceiling on growth. A small project doesn't use more memory than it would under Node's default.

A large one uses more, because V8 lets the heap grow before it collects garbage instead of collecting over and over near a lower limit. On a NestJS service of about 7,000 units with eleven packs, peak memory went from 4.7 GB to 6.2 GB, and the run got faster.

If memory matters more than time on a large project, set a lower size as shown above.

### Raising the limit

suss raises the limit by starting itself again with `--max-old-space-size`, before it loads anything else. The MCP server, `suss-mcp`, does the same.

| Where it runs | What happens |
|---|---|
| Node 22.15 and later | The new process replaces the first one and keeps its process id. |
| Older versions of Node, and Windows | The first process stays as a parent: it passes on `SIGINT`, `SIGTERM` and `SIGHUP`, and exits with the child's exit code. |

With that parent in place, a debugger started with `node --inspect` attaches to the parent, which only waits for the child. To debug a run there, put a size in `NODE_OPTIONS` so suss doesn't start itself again.

## stdout and stderr

| Stream | What arrives there |
|---|---|
| stdout | Summary JSON from `extract` and `contract`, the report from `inspect`, `check` and `ask`, and the JSON those write under `--json` |
| stderr | "Wrote N summaries to PATH", extraction warnings, the commands a run without arguments chose, error messages |

A run without `-o` puts only JSON on stdout, so `suss extract ... | jq` works. `-o PATH` moves that JSON into the file; `extract` and `contract` then write one acknowledgement line to stderr.

[Exit codes](/reference/cli/exit-codes) lists what every command returns to the shell.
