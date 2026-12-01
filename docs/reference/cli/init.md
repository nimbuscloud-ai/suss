---
title: suss init
description: Work out which packs a project needs, install them, and write suss.json so later commands need no flags.
---

# `suss init`

`suss init` looks at a project, works out which packs it needs, and offers to install them and write the configuration. Run it once when you add suss to a repository, so the later commands need no flags.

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

   It exits non-zero on an error, so these commands work as a CI step.
   A finding you accept goes in .sussignore, and check prints the rule to paste.
```

Run the commands it prints. In a terminal, `suss init` with no flag asks before it installs or writes anything. A coding agent runs `suss init --write`, which writes `suss.json` without asking.

For several projects, such as the packages of a monorepo, the report lists each project on one line with the packs it needs. Then it gives the steps once, with every project's commands in step 2. `--json` has the reason each pack was picked.

## Flags

```
suss init [<directory>] [--plain | --json | --write [--overwrite]]
```

| Argument or flag | What it does | Default |
|---|---|---|
| `<directory>` | Where to look. | the current directory |
| `--plain` | Print the commands instead of asking. Piped output and CI print either way. | off |
| `--json` | Print everything `init` found as JSON and write nothing: each project with its packs, why each was picked, the config each takes and where its values came from, the commands, and everything it could not read. | off |
| `--write` | Print the commands, then write `suss.json` and each pack's config file without asking. A coding agent has no terminal to answer the questions in, so this is how it finishes setting a project up. When a `suss.json` is already there, `init` leaves it alone and says so. | off |
| `--overwrite` | With `--write`, replace a `suss.json` that is already there with what `init` found. | off |
| `--cache-dir <path>` | Where any extraction `init` runs keeps its cache. See [Where suss writes](/reference/cli/#where-suss-writes). | `.suss/cache` under the project, or `SUSS_CACHE_DIR` |

`init` refuses `--overwrite` without `--write`. It also refuses `--json` together with `--write`, since `--json` writes nothing; run them one after the other.

## What it reads

It reads `package.json`, the Python manifests and the Gemfile for dependencies, and the directory for schemas and deploy templates.

An OpenAPI document is found by its name, `openapi.yaml` or `swagger.json`, or by the version line at its top.

At a monorepo root it also reads the workspace declaration, from `package.json` workspaces, `pnpm-workspace.yaml`, `lerna.json` or `turbo.json`, and asks which packages to set up.

### What the report leaves out, and why

`init` prints a command only when the command has something to read. The report lists what it left out under these headings:

| Heading in the report | What is under it |
|---|---|
| Contracts with nothing to read | A file or folder whose contract reader found nothing it can read there, such as a folder of stories whose default export has no `component`, with the reason. |
| Contracts another file already declares | A file whose boundaries are all in another file read by the same reader. |
| Code with nothing to read | An extract that would have no file to read, such as one for a folder whose nearest tsconfig is above it and leaves it out. |
| Contracts for services your code may call | An OpenAPI document that a checked-in client was generated from, with the folder the client is in. |
| Source suss does not read | A folder with source in it that no printed command will read, with the reasons. |

### Contracts with nothing to read

Before it prints a `contract` command, `init` runs that contract's reader on the file or folder. It leaves the command out when the reader finds nothing it can read there.

### Contracts another file already declares

Some files declare the same boundaries as another file read by the same reader, such as a bundled spec built from a split source, or one tag group of a larger spec. When every boundary in one file is also in another, `init` prints a command for the larger file only, so a finding is not reported once per copy.

Of two files with the same boundaries, it keeps the one nearer the top of the project. At the same depth it keeps the smaller one, which is usually the source rather than a bundle.

### Contracts for services your code may call

`init` finds a generated client by the `.openapi-generator` folder OpenAPI Generator writes, including one in `vendor` that the Gemfile loads by path. It matches the client to the document whose title its files start with.

Each document still gets its `contract` command. Whether the code serves a document is something only the check can tell. When nothing in the code serves or calls one, the check says so in a [`contractUnpaired`](/reference/findings#contractunpaired) note instead of reporting each operation as unimplemented.

### Projects in folders below the root

Every folder below the root with its own `package.json`, `pyproject.toml` or `Gemfile` is a project of its own, whether or not a workspace file lists it. So a server folder and a client folder side by side each get their commands.

A folder below the root is shown when a pack matched there, or when its own manifest could not be read and it has source of its own. A Gemfile that only drives a mobile build, for example, does not get a section.

The commands for a project in a folder below the root name that folder with `--dir` and start every path from the root, so you can paste them where you ran `init`. Each writes its own file in one `summaries/` folder, and a folder with more than one language gets `--lang` on every extract.

### Shared workspace packages

A service in a workspace usually depends on sibling packages, such as `packages/db` with the database helpers every service calls. The service's read follows its calls into the sibling's code.

So `init` gives that read the packs that recognise calls, such as a database or AWS pack, that the sibling's dependencies match, at any depth. The report says where each one came from, as in `pg  pg in dependencies of @shop/db`.

| Left out | Why |
|---|---|
| A framework pack a sibling's dependency matches | A read finds routes and handlers only in its own files. |
| A sibling's dev dependencies | None of them run in the service. |

`init` finds a sibling through the `node_modules` link npm, yarn or pnpm writes, or, before an install, through the workspace declaration.

A workspace package whose packs only read calls made elsewhere gets no extract of its own, because it has no framework to find a route, a handler or a component in. On its own it would come back empty.

Its section lists the packages whose reads follow calls into it instead. When no package that suss reads depends on it, the section says that nothing reaches it. A contract in it, such as a Prisma schema, still gets its command.

```
  Shared code
    TypeScript       read through apps/api and apps/web, which depend on it
                     no extract of its own, since its packs (pg, node) don't find a route or handler in it to start from
```

### Packs for what the language ships

fetch and Net::HTTP come with the language, so no manifest lists them. Their packs alone set a project up only once a file in the project's own source calls the library, and the report says which file.

For TypeScript and JavaScript, the project's own source is what its tsconfig includes. For a folder without one, it is what the nearest tsconfig above it includes there. Without a tsconfig, as in a Rails app's `app/javascript`, every file in the project counts.

In every language, these don't count as the project's own source:

- files under a scripts, tools, config, test, `public`, `node_modules`, `vendor`, `dist`, `build` or `coverage` directory,
- `*.config.*` files and tests,
- minified and bundled files.

### Frameworks suss has no pack for

When the project depends on a framework suss knows and has no pack for, such as Django, tRPC or Grape, the report says so, including when other packs matched.

### Source suss does not read

At the end, under "Source suss does not read", the report lists each folder with source in it that no command it prints will read, with the reasons:

```
  ! Source suss does not read
    client/web
      init does not look for projects this deep, and axios would read it; run `suss init client/web`
      212 Vue single-file components, a format suss does not read
```

A folder is listed in two cases:

- It has a manifest and source of its own more than three folders down, where `init` does not look for projects, and its dependencies match packs that would read it.
- It has Vue or Svelte components, which no adapter reads.

A folder that another project's read covers is not listed.

## What it writes

| Run | What it writes |
|---|---|
| `suss init` in a terminal | It asks four things: whether to install the packs, whether to write what it found to `suss.json`, whether to run the first extract and check, and whether to write a `.sussignore` and a CI workflow. Nothing reaches disk unless you accept it. |
| `suss init --write` | It asks nothing. It prints the same commands `--plain` prints, then writes `suss.json` for every project it found packs for, the same selection the interactive form starts with. It leaves the install, the `.sussignore` and the CI workflow to the interactive form. |

`suss.json` is what [`extract`](/reference/cli/extract) reads when it is given no `-f`, and what [`inspect`](/reference/cli/inspect), [`check`](/reference/cli/check) and the MCP server read when they are given nothing. Without the file, those commands pick the same packs `init` would have picked, and print their choice on stderr.

### Pack config files

Either way, writing `suss.json` also writes the config file for each pack that takes one, such as `suss.graphql-ruby.json`. `suss.json` lists the pack with its file, as in `graphql-ruby=suss.graphql-ruby.json`.

The file gets the values a project the library's own generator made has, or the values the project already states elsewhere, and the report says where each came from. A config file that is already there is kept as it is.

Every command `init` prints runs as printed once the report above it is followed: a command passes a pack its config file only when the file is there or the report says what to write to it.

### Which database a pack reads

The database packs, activerecord, sqlalchemy, sqlmodel, typeorm and drizzle, need to know which database is behind the connection. `init` takes it from the first of these it finds:

1. What the library's own settings say: the development adapter in `config/database.yml`, or in the `database.yml.sample` an app checks in instead, for activerecord, and the `type` a TypeORM connection is made with.
2. The scheme of a `DATABASE_URL` in `.env.example`, `.env.sample`, `.env.template`, `.env.dist` or `.env`, in the project or a folder above it in the repository.
3. A driver the project depends on, such as `sqlite3` or `pg` in `Gemfile.lock`, `psycopg` or `asyncpg` in `pyproject.toml`, or `better-sqlite3` or `mysql2` in `package.json`.

When the project declares more than one, such as `sqlite3` for development and `pg` for production, `init` takes the first and prints a line saying which it took over which.

When a pack needs a value that `init` can't work out at all, `suss.json` still lists the pack, so every run reports that it reads nothing until the value is set, and `init` says what to write.

### Paths in suss.json

Every path in `suss.json` starts from the folder the file is in. In a monorepo, each package gets its own read, with the package's folder as `dir` and its tsconfig as `project`, such as `"dir": "apps/web", "project": "apps/web/tsconfig.json"`.

suss 0.34.0 left `dir` out and wrote each tsconfig path from inside its package. A command that reads a file like that gives each read the folder of the package `init` finds with the same packs, and says so on stderr. `suss init --write --overwrite` writes the folders into the file.

## Exit code

| Code | When |
|---|---|
| `0` | Every run that got past its flags, including a `--write` run that left an existing `suss.json` alone. Declining every question, cancelling, and a failed install all end the same way; a failed install prints what npm said and leaves you the command to retry. |
| `1` | A flag `init` does not take, `--overwrite` without `--write`, or `--json` with `--write`. |

[Exit codes](/reference/cli/exit-codes) has the rest.
