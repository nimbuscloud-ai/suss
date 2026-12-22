---
title: suss map
description: Write one HTML page that shows a project's routes, GraphQL fields, tables and env vars, what each route reaches, and where suss couldn't follow the code. The page opens from disk.
---

# `suss map`

`suss map` reads your project, checks it, and writes one HTML page that shows what the code serves and what it touches. Run it first on a project you haven't read with suss before.

```
$ suss map
suss map wrote .suss/map.html
  Routes        200 · 83 write a table
  Tables        30
  Env vars      17
  Checked       1 of 212 boundaries · 1 finding
  Not followed  143 calls in 90 functions · 200 routes affected
```

The `Checked` line counts what `check` compared and found over the same summaries: the boundaries it compared out of every one read, and every finding, with how many are low confidence.

Open the page in a browser. <a href="/examples/lobsters.html" target="_blank">See an example</a>: lobsters at a pinned commit, with every link going to that commit on GitHub. There is also <a href="/examples/full-stack-fastapi-template.html" target="_blank">the FastAPI template</a>.

## Flags

```
suss map [<directory>] [--dir <summaries>] [-o <page.html>] [--json] [--confidence high|low] [--links editor|github] [--cache-dir <path>] [--jobs <n>] [--read-timeout <minutes>] [--read-memory <MB>]
```

| Flag or argument | What it does | Default |
|---|---|---|
| `<directory>` | The project to read. | the working directory |
| `--dir <path>` | Map summaries already in this folder, instead of reading the project. The summaries can come from several repositories. | none |
| `-o`, `--out <path>` | Where to write the page. | `.suss/map.html`, or a folder for the project under `map` in the cache directory when `--cache-dir` or `SUSS_CACHE_DIR` moves it |
| `--json` | Write the map as JSON instead of a page, to `.suss/map.json` unless `-o` says where. See [The map as JSON](#the-map-as-json). | off |
| `--confidence <level>` | `high` leaves the findings suss marked low confidence off the page and out of its counts. `low` keeps every finding, and the page's Findings tab can filter by confidence either way. | `low` |
| `--links <target>` | `editor` links each line to the file on disk, in VS Code, Cursor or the browser, which the page lets you pick. `github` links to the file on GitHub at the commit that was read, and leaves this machine's folders out of the page. Use `github` for a page you publish. | `editor` |
| `--cache-dir <path>` | Where the page, the summaries and the extraction cache go. See [Cache and files](/reference/cli/#where-suss-writes). | `.suss` in the project |
| `--jobs <n>` | How many reads run at once. They split the memory, so a higher number gives each one a smaller heap. | up to 4 |
| `--read-timeout <minutes>` | How long one read may run before it is stopped. `0` turns the limit off. | `20` |
| `--read-memory <MB>` | The heap one read may grow to. | an even share of [the machine's memory](/reference/cli/#memory), at most 16384 |

An `-o` path ending in `.html` or `.htm` with `--json`, or in `.json` without it, is a usage error.

## How it works

`suss map` reads the project the way a bare [`suss check`](/reference/cli/check) does: the reads `suss.json` lists, or the ones [`suss init`](/reference/cli/init) would pick when there is no file. Each runs in its own process, with a line on stderr as it starts and ends.

A read that fails or runs past its limit is left out, and the page shows what the other reads found. See [Reading the whole project](/reference/cli/check#reading-every-read-of-a-project).

It keeps the summaries in `.suss/summaries`, so you can ask about anything on the page:

```bash
suss ask "what does app/controllers/comments_controller.rb::CommentsController.create reach" --dir .suss/summaries
```

## Page contents

The page opens from disk and doesn't load anything from the network. Its styles, script and data are inside the file.

| Part | What it shows |
|---|---|
| Tiles | Counts of the routes and GraphQL fields the code serves, the tables, the env vars, the boundaries `check` compared, and the calls suss couldn't follow. Each count opens the list filtered to it. |
| Worth knowing | Up to five cards. Each card kind has a fixed rule over the facts below, and the rule shows on hover. See [The cards](#the-cards). |
| Browse | Every route, field, GraphQL type, page, table and env var, with filters. Clicking one opens it: a route's statuses and the conditions on each, the tables and variables it reaches, its callers, and the calls on the way suss couldn't follow. |
| Findings tab | Every finding `check` reported, errors first and grouped by kind, each with the route it is on, the lines on each side, and why it's low confidence when it is. It filters by severity, confidence and kind. Past 200 of one kind, it gives the rest as a count. |
| Coverage | Each read and what it found, each spec and how much of it the code serves, what `check` compared, and the calls suss couldn't follow most often. |

Press `/` or Cmd-K to jump to anything by name.

A link to a read or a write goes to the line of the call. When a summary has no line for a call, the link goes to the start of the function that makes it, and says "in" that function.

### Equivalent commands

Every number on the page is one another command also gives:

| On the page | The same from |
|---|---|
| A route's statuses and conditions | `suss inspect <file>` |
| The tables and variables a route reaches | `suss ask "what does <unit> reach"` |
| The places that write a table | `suss ask "what writes <table>"` |
| Callers and findings | `suss check --dir <summaries> --json` |

## The cards

| Card | When it appears |
|---|---|
| Finding | `check` reported it between an entry point and code in this repo that calls it, with both sides read from source. |
| Most tables written | The entry point whose reach writes the most tables, when it writes three or more. |
| GET routes that write | GET routes whose reach writes a table. |
| Fields without a caller here | Query and Mutation fields `check` didn't pair with any operation in this repo, when at least one other field has one. |
| Most-written table | The table the most entry points write, when five or more do, with each place that writes it. |
| Shared early return | An outcome with a status of 300 or more that a middleware or filter adds to three or more entry points. |
| Not read | Entry points whose own summary records an outcome suss didn't read, when that is half of them or more. It always comes last. |

## The map as JSON

`suss map --json` writes the data the page is drawn from. The lobsters example has a copy beside its page: [lobsters.json](https://suss.sh/examples/lobsters.json).

| Key | What it has |
|---|---|
| `version` | 1. It goes up when a field changes meaning or goes away. |
| `units` | Every function, handler and spec operation the map mentions, with its file and line. |
| `boundaries` | Every table, queue and variable. |
| `entries` | The routes and GraphQL fields: method and path, the units that serve them, each outcome, what they read and write (`reach`), their callers and their findings. |
| `tables`, `envReads`, `findings`, `graphqlTypes`, `coverage`, `check` | The rest of what the page shows. |
| `cards` | The cards the page opens with. |

Elsewhere, a unit or a boundary is its place in one of those two lists. `units: [3]` on an entry means the fourth unit.

With `--links github`, the JSON leaves this machine's folders out, as the page does.

## Summaries from several repositories

Each summary records the git repository it was extracted in, its remote, and the commit. When a `--dir` folder has summaries from more than one repository:

- two routes with the same path and file in different repositories stay apart,
- a filter picks a repository,
- callers say which one they are in,
- links go to each repository's own commit on GitHub.

With one repository, the page looks the same as before.

## Exit codes

| Code | What happened |
|---|---|
| `0` | The page was written, whether or not anything paired. |
| `1` | suss didn't find a pack for the project, or a flag was wrong. |

## Rebuilding the examples

The examples come from public apps at the commits `tools/first-run/repos.json` pins. Rebuild them with each release:

```bash
npm run build
node scripts/buildMapExamples.mjs
```

The script clones each app at its pin, runs `suss init --write` and `suss map --links github`, and writes each page and its JSON to `docs/public/examples`.
