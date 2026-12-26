---
title: suss init
description: Work out which packs a project needs, install them, and write suss.json so later commands don't need flags.
---

# `suss init`

`suss init` looks at a project, works out which packs it needs, and offers to install them and write the configuration. Run it once when you add suss to a repository. After that, the other commands don't need any flags.

```bash
$ suss init --plain
```

```
✓ Found 4 things to read in /home/dana/petstore

  Your code
    axios            axios in dependencies
    fetch            TypeScript sources, and fetch reads what the language itself ships

  What your code reaches
    node             TypeScript sources, and node reads what the language itself ships

  Declared contracts
    openapi          an OpenAPI document at openapi.json

1. Install suss

   npm install --save-dev @suss/cli

2. Read each side into one folder

   suss extract -f axios -f fetch -f node -o summaries/code.json
   suss contract --from openapi openapi.json -o summaries/openapi.json

3. Compare them

   suss check --dir summaries/

   It exits non-zero on an error. These commands work as a CI step.
   A finding you accept goes in .sussignore, and check prints the rule to paste.
```

Run the commands it prints. In a terminal, `suss init` without a flag asks before it installs or writes anything. A coding agent runs `suss init --write`, which writes `suss.json` without asking.

For several projects, such as the packages of a monorepo, the report lists each project on one line with the packs it needs. Then it gives the steps once, with every project's commands in step 2. `--json` has the reason each pack was picked.

## Flags

```
suss init [<directory>] [--plain | --json | --write [--overwrite]]
```

| Argument or flag | What it does | Default |
|---|---|---|
| `<directory>` | Where to look. | the current directory |
| `--plain` | Print the commands instead of asking. Piped output and CI print either way. | off |
| `--json` | Print everything `init` found as JSON, without writing anything: each project with its packs, why each was picked, the config each takes and where its values came from, the commands, and everything it couldn't read. | off |
| `--write` | Print the commands, then write `suss.json`, each pack's config file, and the suss section in coding-agent instruction files without asking. A coding agent doesn't have a terminal to answer the questions in. When a `suss.json` is already there, `init` leaves `suss.json` alone, points you at `--overwrite`, and still refreshes the agent instruction block. | off |
| `--overwrite` | With `--write`, replace a `suss.json` that is already there with what `init` found. | off |
| `--cache-dir <path>` | Where any extraction `init` runs keeps its cache. See [Cache and files](/reference/cli/#where-suss-writes). | `.suss/cache` under the project, or `SUSS_CACHE_DIR` |

`init` refuses `--overwrite` without `--write`. It also refuses `--json` together with `--write`, since `--json` doesn't write anything; run them one after the other.

## Input

It reads `package.json`, the Python manifests, the Gemfile, `go.mod` and `Cargo.toml` for dependencies, and the directory for schemas and deploy templates.

An OpenAPI document is found by its name, `openapi.yaml` or `swagger.json`, or by the version line at its top.

At a monorepo root it also reads the workspace declaration, from `package.json` workspaces, `pnpm-workspace.yaml`, `lerna.json` or `turbo.json`, and asks which packages to set up.

### Report omissions

`init` prints a command only when the command has something to read. The report lists what it left out under these headings:

| Heading in the report | What is under it |
|---|---|
| Contracts left out | A file or folder where the contract reader didn't find anything it can read, such as a folder of stories whose default export has no `component`, with the reason. |
| Contracts another file already declares | A file whose boundaries are all in another file read by the same reader. |
| Code left out | An extract that would have no file to read, such as one for a folder whose nearest tsconfig is above it and leaves it out. |
| JavaScript outside the tsconfig | How many JavaScript files the commands read although the tsconfig doesn't include them, and how to leave them out. |
| JavaScript left out | How many JavaScript files the tsconfig keeps out of the read, and [how to read them](/guides/fix-an-empty-run#javascript-left-out). |
| Contracts for services your code may call | An OpenAPI document that a checked-in client was generated from, with the folder the client is in. |
| Unread source | A folder with source in it that the printed commands won't read, with the reasons. |

### Empty contracts

Before it prints a `contract` command, `init` runs that contract's reader on the file or folder. It leaves the command out when the reader doesn't find anything it can read there.

### Duplicate contracts

Some files declare the same boundaries as another file read by the same reader, such as a bundled spec built from a split source, or one tag group of a larger spec. When every boundary in one file is also in another, `init` prints a command for the larger file only.

Of two files with the same boundaries, it keeps the one nearer the top of the project. At the same depth it keeps the smaller one, which is usually the source rather than a bundle.

### Generated clients

`init` finds a generated client by the `.openapi-generator` folder OpenAPI Generator writes, including one in `vendor` that the Gemfile loads by path. It matches the client to the document whose title its files start with.

Each document still gets its `contract` command. Whether the code serves a document is something only the check can tell. When the code doesn't serve or call one, the check reports a [`contractUnpaired`](/reference/findings/meta-and-runs#contractunpaired) note about the document, instead of reporting each operation as unimplemented.

### Nested projects

Every folder below the root with its own `package.json`, `pyproject.toml` or `Gemfile` is a separate project, whether or not a workspace file lists it. A server folder and a client folder side by side each get their own commands.

Go and Rust are different, because one run reads every module or crate under a folder. Below a folder with a `go.mod` or a `go.work`, another `go.mod` doesn't start a separate project, and neither does a `Cargo.toml` below another one.

A folder below the root is shown when a pack matched there, or when its own manifest couldn't be read and it has its own source. A Gemfile that only drives a mobile build, for example, doesn't get a section.

The commands for a project in a folder below the root name that folder with `--dir` and start every path from the root. Paste them where you ran `init`. Each writes its own file in one `summaries/` folder, and a folder with more than one language gets `--lang` on every extract.

### A manifest beside the source

Some projects keep their only manifest in a folder of its own, such as `install/package.json`, with the app in `src`. When a file outside that folder imports a library the manifest lists, `init` sets up the root as the project and takes its packs from that manifest. One read then covers both folders. The same goes for `requirements.txt`, `pyproject.toml` and `Gemfile`.

The root is set up this way only when it has more source of its own than all the folders with a manifest together. Two services with some code beside them stay two projects. The report then has a "Source left out" note about the code beside them, when it serves requests or is more than 20 files.

### Shared workspace packages

A service in a workspace usually depends on sibling packages, such as `packages/db` with the database helpers every service calls. The service's read follows its calls into the sibling's code.

`init` gives that read the packs that recognise calls, such as a database or AWS pack, that the sibling's dependencies match, at any depth. The report says where each one came from, as in `pg  pg in dependencies of @shop/db`.

| Left out | Why |
|---|---|
| A framework pack a sibling's dependency matches | A read finds routes and handlers only in its own files. |
| A sibling's dev dependencies | They don't run in the service. |

`init` finds a sibling through the `node_modules` link npm, yarn or pnpm writes, or, before an install, through the workspace declaration.

A workspace package whose packs only read calls made elsewhere doesn't get a separate extract, because it has no framework to find a route, a handler or a component in. Read by itself, it would come back empty.

Its section lists the packages whose reads follow calls into it instead, or says it isn't a dependency of any package suss reads. A contract in it, such as a Prisma schema, still gets its command.

```
  Shared code
    TypeScript       read through apps/api and apps/web, which depend on it
                     without a separate extract, since its packs (pg, node) don't find a route or handler in it to start from
```

### Standard library packs

fetch and Net::HTTP come with the language. Manifests don't list them. Their packs alone set a project up only once a file in the project's own source calls the library, and the report says which file.

For TypeScript and JavaScript, the project's own source is what an extract reads through its tsconfig. For a folder without one, it is what an extract reads there through the nearest tsconfig above it. Without a tsconfig, as in a Rails app's `app/javascript`, every file in the project counts.

In every language, these don't count as the project's own source:

- files under a scripts, tools, config, test, `public`, `node_modules`, `vendor`, `dist`, `build` or `coverage` directory,
- `*.config.*` files and tests,
- minified and bundled files.

### Unsupported frameworks

When the project depends on a framework suss knows and has no pack for, such as Django, tRPC or Grape, the report says the code built on it isn't read, including when other packs matched.

### Unread source

At the end, under "Unread source", the report lists each folder with source in it that the commands it prints won't read, with the reasons:

```
  ! Unread source
    client/web
      init does not look for projects this deep, and axios would read it; run `suss init client/web`
      212 Vue single-file components, a format suss does not read
```

A folder is listed in three cases:

- It has its own manifest and source more than three folders down, where `init` doesn't look for projects, and its dependencies match packs that would read it.
- It has Vue or Svelte components, which suss doesn't have an adapter for.
- The system doesn't let suss list it, and git doesn't ignore it.

A folder that another project's read covers isn't listed.

## Output

| Run | What it writes |
|---|---|
| `suss init` in a terminal | It asks whether to install `@suss/cli`, which includes the packs, run the first extract and check, write `.sussignore` and a CI workflow, write `suss.json`, and write the suss section into agent instruction files. It doesn't write anything to disk unless you accept it. |
| `suss init --write` | It doesn't ask anything. It prints the same commands `--plain` prints, then writes `suss.json` for every project it found packs for and writes or refreshes the suss section in the repository's coding-agent instruction files. It leaves the install, `.sussignore` and the CI workflow to the interactive form. |

`suss.json` is what [`extract`](/reference/cli/extract) reads when it isn't given `-f`, and what [`inspect`](/reference/cli/inspect), [`check`](/reference/cli/check) and the MCP server read when they aren't given any arguments. Without the file, those commands pick the same packs `init` would have picked, and print their choice on stderr.

`init` leaves a file alone when it, or a folder it is in, is a link that leads out of the repository, and says which one. It writes through a link that stays in the repository. It also leaves a file alone when it can't open the folder.

When `suss.json` lists a pack by a path or a URL, `init` stops with the same error [`extract`](/reference/cli/extract#custom-packs) gives. `suss init --write --overwrite` replaces the file.

### Agent instruction files

`suss init --write` writes a marked block (`<!-- suss:start -->` to `<!-- suss:end -->`) into the project instruction files coding agents read. The interactive form asks before writing them.

| File | When `init` writes it |
|---|---|
| `AGENTS.md` | When it exists, or as the default when none of the files below exist. |
| `CLAUDE.md` | When it exists and isn't a symlink or pointer to `AGENTS.md`. |
| `.cursor/rules/suss.mdc` | When `.cursor/` exists (with `alwaysApply: true` front matter). |
| `.github/copilot-instructions.md` | When it exists. |
| `GEMINI.md` | When it exists and isn't a symlink or pointer to `AGENTS.md`. |
| `.windsurfrules` | When it exists. |
| `.agents/plugins/suss/rules/AGENTS.md` | When `.agents/plugins/suss/` exists. |

The block starts with the suss usage instructions, followed by a map of the folders, packs and contracts suss reads here, any folder or library suss doesn't read with a short reason, and three `npx @suss/cli ask` commands that work without an MCP server. Counts of routes or tables are left out because `init` doesn't extract and numbers go stale.

Rerunning `suss init --write` refreshes only the text between the markers and doesn't change any byte outside them, even when `suss.json` is already there and left alone.

### Pack config files

Either way, writing `suss.json` also writes the config file for each pack that takes one, such as `suss.graphql-ruby.json`. `suss.json` lists the pack with its file, as in `graphql-ruby=suss.graphql-ruby.json`.

The file gets the values a project the library's own generator made has, or the values the project already states elsewhere, and the report says where each came from. A config file that is already there is kept as it is.

Every command `init` prints runs as printed once the report above it is followed: a command passes a pack its config file only when the file is there or the report says what to write to it.

### Database detection

The database packs, activerecord, sqlalchemy, sqlmodel, typeorm, drizzle and database-sql, need to know which database is behind the connection. `init` takes it from the first of these it finds:

1. What the library's own settings say: the development adapter in `config/database.yml`, or in the `database.yml.sample` an app checks in instead, for activerecord, and the `type` a TypeORM connection is made with.
2. The scheme of a `DATABASE_URL` in `.env.example`, `.env.sample`, `.env.template`, `.env.dist` or `.env`, in the project or a folder above it in the repository.
3. A driver the project depends on, such as `sqlite3` or `pg` in `Gemfile.lock`, `psycopg` or `asyncpg` in `pyproject.toml`, `better-sqlite3` or `mysql2` in `package.json`, or `github.com/lib/pq` in `go.mod`.

When the project declares more than one, such as `sqlite3` for development and `pg` for production, `init` takes the first and prints a line saying which it took over which.

When a pack needs a value that `init` can't work out at all, `suss.json` still lists the pack, and `init` says what to write. Until the value is set, every run reports that the pack doesn't read anything.

A project that lists both `sqlmodel` and `sqlalchemy` gets the sqlmodel pack alone, because [it includes the other one](/reference/cli/extract#packs-that-include-another).

### Paths in suss.json

Every path in `suss.json` starts from the folder the file is in. In a monorepo, each package gets its own read, with the package's folder as `dir` and its tsconfig as `project`, such as `"dir": "apps/web", "project": "apps/web/tsconfig.json"`.

A path can also lead out of that folder. A Python or Ruby read of a project beside it needs a `dir`, such as `"dir": "../shop"`. For TypeScript, `"project": "../shop/tsconfig.json"` is enough, and suss reads `../shop`. If that tsconfig includes files from the folder `suss.json` is in, a read without a `dir` covers those files and leaves out the rest.

A pack is listed by its package name. `packs` [doesn't take a path](/reference/cli/extract#custom-packs).

suss 0.34.0 left `dir` out and wrote each tsconfig path from inside its package. A command that reads a file like that gives each read the folder of the package `init` finds with the same packs. It prints a note on stderr suggesting `suss init --write --overwrite`. That command writes the folders into the file.

## Exit code

| Code | When |
|---|---|
| `0` | Every run that got past its flags, including a `--write` run that left an existing `suss.json` alone. Declining every question, cancelling, and a failed install all end the same way; a failed install prints what npm said and leaves you the command to retry. |
| `1` | A flag `init` doesn't take, `--overwrite` without `--write`, or `--json` with `--write`. |

[Exit codes](/reference/cli/exit-codes) has the rest.
