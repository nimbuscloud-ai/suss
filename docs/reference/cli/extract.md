---
title: suss extract
description: Read TypeScript, Python, Ruby, Go or Rust source into behavioral summaries, with every flag and every built-in pack name.
---

# `suss extract`

`suss extract` reads your TypeScript, Python, Ruby, Go or Rust source and writes a behavioral summary for every code unit it finds. It is the first command you run on a project, and every other command works from the JSON it produces.

```bash
$ suss extract --dir fixtures/express -f express -o summaries/api.json
Wrote 4 summaries to /home/dana/shop/summaries/api.json in 0.61s
```

Without `-f`, `extract` reads the packs `suss.json` lists, or picks the ones [`suss init`](/reference/cli/init) would. Run [`suss inspect`](/reference/cli/inspect) on the file to read what it found, or [`suss check`](/reference/cli/check) to compare it with the other side.

## Usage

| You want | Run |
|---|---|
| The reads `suss.json` lists, into one file | `suss extract -o <output.json>` |
| One read, with the packs you pick | `suss extract --dir <directory> -f <pack> -o <output.json>` |
| Every read, each into its own file in a folder | `suss extract --out-dir <directory>` |
| Only some files | `suss extract -f <pack> --files <f1> <f2>` |

::: details Every form, with the flags each one takes

```
suss extract [-p <tsconfig> | --dir <directory>] [--lang typescript|python|ruby|go|rust]
             [-f <pack>[=<config.json>] ...] [-o <output.json>]
             [--files <f1> <f2> ...] [--gaps strict|permissive|silent]
             [--explain] [--timing] [--datalog-profile] [--no-cache]
             [--cache-dir <path>] [--allow-empty] [--fail-on-pack-error] [--intent <directory>]

suss extract --out-dir <directory> [--dir <project>] [--allow-empty]
             [--jobs <n>] [--read-timeout <minutes>] [--read-memory <MB>]
```

:::

## Flags

| Flag | What it does | Default |
|---|---|---|
| `-f`, `--framework <name>` | Which pack to read with. Repeatable. See [Pack names](#pack-names) and [Configuring a pack](#configuring-a-pack). | the packs in `suss.json`, or what `init` would pick |
| `-p`, `--project <path>` | The tsconfig covering the code to read. suss resolves types with it, the way your compiler does. When suss finds one above the directory being read, it uses the tsconfig's settings but reads only the files under the directory. | the nearest `tsconfig.json` or `jsconfig.json` at or above the directory being read |
| `--dir <path>` | Read this directory, for a project without a tsconfig, or for one package under a tsconfig that covers the whole repository. With `-p`, suss reads only the tsconfig's files under this directory. | the working directory |
| `--lang <name>` | `typescript`, `python`, `ruby`, `go` or `rust`. When suss can't work the language out for itself, it stops and asks you to pass this flag. | worked out from what the directory contains, the packs you asked for, and the nearest tsconfig |
| `-o`, `--output <path>` | Write the summary JSON to a file. Parent directories are created. When `suss.json` lists several reads, the file contains all of them. See [Bare extract](#bare-extract). | stdout |
| `--out-dir <path>` | Run every read `suss.json` lists, contracts included, and write each one to its own file in this folder. See [Output folder](#the-whole-project-into-a-folder). | none |
| `--files <f1> <f2> ...` | Read only these files, resolved against the working directory. Bare arguments without a flag in front of them mean the same thing when `--files` is absent. | every file the tsconfig or directory covers, and [the app's JavaScript](/guides/fix-an-empty-run#javascript-left-out) when the tsconfig doesn't include it |
| `--gaps <mode>` | `permissive` records in the summary the returns and declared statuses a pack couldn't account for. `strict` records the same and then exits non-zero, and it stops at a file suss throws an error on, or at a file or folder it can't open, where the others skip it and go on. It also exits non-zero when suss threw an error on a function. `silent` skips gap detection. | `permissive` |
| `--explain` | Print where the summaries came from, file by file and pack by pack. A run that didn't find anything prints it either way. | off |
| `--timing` | Print how long each phase took, to stderr. | off |
| `--datalog-profile` | Print what the Datalog evaluator spent its time on, rule by rule, with how many rows its joins read. Use it when `--timing` shows the rules phase is the slow one. | off |
| `--no-cache` | Skip the on-disk cache for this run. | off |
| `--cache-dir <path>` | Keep the cache here instead. Use it to read a checkout you may not write to. With `--out-dir`, it applies to every entry. See [Cache and files](/reference/cli/#where-suss-writes). | `.suss/cache` under the folder being read, or `SUSS_CACHE_DIR` |
| `--allow-empty` | Exit `0` even when the run didn't produce anything. By default that run fails. If an empty run exited `0`, it would look like a passing check. | off |
| `--fail-on-pack-error` | Exit non-zero when a pack throws while it reads, was left out because an option it needs wasn't given, or has a path in its config that doesn't point at anything. By default the run reports it and keeps going with the other packs. | off |
| `--jobs <n>`, `--read-timeout <minutes>`, `--read-memory <MB>` | How many reads run at once, and the time and heap limit on each, when the run has several reads. | up to 4, `20`, an even share of [the machine's memory](/reference/cli/#memory) |
| `--intent <path>` | A folder of intent documents, for `check --intent`. A test pack (`-f vitest`, `-f pytest`, `-f rspec` or `-f minitest`) reads only the test files its PRDs list under `coveredBy`, instead of every test. A pack given its own `files` in a config file keeps that list. | none |

### Flag combinations

- `--out-dir` doesn't take `-f`, `-o`, `-p`, `--lang`, `--intent` or files.
- An `--out-dir` run and a bare extract of several reads run each entry with its default settings. Both refuse `--gaps`, `--explain`, `--timing`, `--datalog-profile`, `--no-cache` and `--fail-on-pack-error`.
- `--jobs`, `--read-timeout` and `--read-memory` apply with `--out-dir`, or to a bare extract of a project with several reads. An extract of one read refuses them.
- `--fail-on-empty` is gone. A run that doesn't find anything now fails by default, and passing the old flag stops the run and points you at `--allow-empty`.

## Output

Without `-o`, only the summary JSON goes to stdout, so `suss extract ... | jq` works. With `-o`, the JSON goes to the file and one acknowledgement line goes to stderr.

### Incomplete reads

With `-o`, a run that couldn't read part of the project also writes a note beside the summaries, at `summaries.incomplete.json` next to `summaries.json`. `suss check --dir` over the folder lists each part of it under "Not read", and `suss ask` and the MCP server read it too. A run that read everything deletes a note an earlier run left.

```json
{
  "schemaVersion": 7,
  "read": { "directory": "." },
  "unread": [
    {
      "kind": "formatNotRead",
      "workspace": "@shop/web",
      "directory": ".",
      "sides": [
        { "semantics": "rest", "role": "consumer" },
        { "semantics": "graphql-operation", "role": "consumer" }
      ],
      "format": ".vue",
      "count": 3
    }
  ]
}
```

Every part says where the code is: `workspace` as the summaries spell it, `directory` relative to the folder the run read, and `files` when the part is narrower than that folder. `sides` lists the sides of a boundary the code there could be, such as a REST consumer for a Vue component. It's empty when the code couldn't be either side of any boundary.

| `kind` | What the run didn't read | `suss check --json` run finding |
|---|---|---|
| `packNeedsConfig` | What a pack would read, when it was left out because an option it needs wasn't given. | `packNeedsConfig` |
| `packPathMissing` | What a pack would read through a path in its config that doesn't exist. | `packPathMissing` |
| `tsconfigPartlyRead` | Options in a tsconfig TypeScript couldn't read, such as the ones an `extends` that doesn't resolve would give. | `tsconfigPartlyRead` |
| `javascriptLeftOut` | JavaScript the tsconfig kept out of the run, with the `count` and one `example`. `entry` is there when package.json points to that file: `bin` when only its `bin` does, and `app` otherwise. `allowJs` is `false` when the tsconfig says so, and `excluded` is how many of the files its `exclude` matches. `built` is how many a build tool wrote, when package.json points to one of those. | |
| `loadedFilesLeftOut` | Files that a loop in `files` loads from a `folder`, such as one over `fs.readdirSync("routes")`, when the tsconfig doesn't include them. `count` is how many there are, and `example` is one of them. The run prints these on stderr too. | |
| `folderLeftOut` | Everything the packs would read, when the run's tsconfig doesn't include any file in the folder it reads. `reason` says which tsconfig. | |
| `fileSkipped` | A file or folder suss skipped. With `cause` set to `threw`, a bug in suss made it throw an error on the file, and `message` has the first line of the error. With `notOpened`, suss couldn't open the file, and `message` says why, such as "permission denied". With `notListed`, suss couldn't list the folder in `directory`, such as one a database in Docker made, and there are no `files`. The next run tries again. A folder that git ignores or the tsconfig excludes isn't reported. | |
| `functionThrew` | A function in a TypeScript or JavaScript file that suss threw an error on, or one in Python with a loop that imports modules, which is a bug in suss. `missing` is `body` when suss couldn't read what the function does, and `calls` when it couldn't find what the function calls, or which files a loop in it loads. `name`, `line` and `message` say which function it is and what the error says. The next run tries again. | |
| `exportsUnread` | The exports of files whose re-export chains TypeScript couldn't follow. | |
| `packThrew` | What a pack would have read in a file where one of its hooks threw. | |
| `helperUnmatched` | What a helper the pack found registers, when the pack didn't match any call to it. | |
| `registrationUnread` | What one call adds to an app, when the pack doesn't read that kind of call, such as Fastify's `app.register`. `written` is the call, and `line` is where it is. | |
| `handlerNotFound` | A function a SAM template or a `serverless.yml` deploys that suss didn't find in the code, with the `manifest`, its `line` and the `handler` as written there. `reason` is `noFunction` when suss read the file and didn't find the function, `notRead` when the run left the file out, and `noFile` when the file isn't there. The run prints these on stderr too. | |
| `submoduleNotCheckedOut` | A submodule that isn't checked out, which any language can hit. | |
| `manifestReadInPart` | Part of a Python, Go or Rust manifest, such as a `pyproject.toml` that isn't valid TOML or a `go.mod` with no module line. | |
| `formatNotRead` | Files in a format suss doesn't read, `.vue` and `.svelte`. | |
| `testFilesNotRead` | The test files of a Go project, with how many there are. A test that calls a function isn't in the summaries. | |
| `sourceNotRead` | A Go file suss couldn't open or parse, with the reason. | |

A note an older suss wrote, with a key per reason such as `packsNeedingConfig`, is still read.

## Output folder {#the-whole-project-into-a-folder}

`--out-dir` reads the project the way a bare `suss check` does: every entry in `suss.json`, or what `init` would pick when there is no file. `suss check --dir` over the folder then compares everything the project declares.

```bash
$ suss extract --out-dir .suss/now
Reading what suss.json says.
2 reads, 2 at a time, each stopped after 20m 0s:
  suss extract --lang python -f fastapi -f httpx
  suss extract --lang typescript --dir frontend -p frontend/tsconfig.json -f axios -f fetch -f node
  started  suss extract --lang python -f fastapi -f httpx
  started  suss extract --lang typescript --dir frontend -p frontend/tsconfig.json -f axios -f fetch -f node
  [1/2] suss extract --lang typescript --dir frontend -p frontend/tsconfig.json -f axios -f fetch -f node: 2 summaries in 523ms
      Wrote 2 summaries to /home/dana/shop/.suss/now/1-extract.json in 0.00s
  [2/2] suss extract --lang python -f fastapi -f httpx: 3 summaries in 527ms
      Wrote 3 summaries to /home/dana/shop/.suss/now/0-extract.json in 0.04s
```

Each entry's summaries go to their own numbered file, `0-extract.json`, `1-contract.json` and so on, in the order `suss.json` lists them. The numbers follow that order, not the order the reads finish in.

The reads run in their own processes, several at once, with a time and heap limit on each. `--jobs`, `--read-timeout` and `--read-memory` set those the way they do for [a bare `check`](/reference/cli/check#reading-every-read-of-a-project).

### Failed reads

A read that fails leaves a `<n>-extract.incomplete.json` note in place of its file, with a `readFailed` part, which `check --dir` reports as a `readFailed` run finding.

The run first removes the files an earlier `--out-dir` run wrote in the folder, notes included. An entry that fails this time doesn't leave a stale file behind.

### Notes in the folder

Each read writes its note beside its summaries, as `<n>-extract.incomplete.json`. Its `read` has the command and the folder the read ran in, and the `directory` of each part is relative to the project root. A contract read whose reader didn't find anything in the file leaves a `contractUnread` part in its note.

The run also writes `project.incomplete.json`, for what no single read can see. suss works this out the way `suss init` looks at a project, whether or not the project has a `suss.json`:

| `kind` | What the reads didn't read |
|---|---|
| `projectNotRead` | A project deeper than `suss init` looks, with the packs that would read it. |
| `folderLeftOut` | A folder where an extract with these packs wouldn't read anything, and why. |
| `javascriptLeftOut` | JavaScript a folder's tsconfig doesn't include, when none of the reads covered the folder. |
| `projectNoPackRead` | Source in a folder suss didn't find a pack for. |
| `libraryWithoutPack` | The code that uses a library suss has no pack for, such as Koa. |
| `formatNotRead` | Files in a format suss doesn't read, outside every read's folder. |
| `manifestReadInPart` | Part of a manifest. |
| `contractUnread` | A contract file `suss init` found whose reader didn't find anything in it, when no read listed that file. |

The run exits non-zero when any entry failed, because the folder then describes only part of the project. It also exits non-zero when an extract entry didn't write a summary, the same as a single `extract` does, unless you pass `--allow-empty`.

## Bare extract

When `suss.json` lists more than one read and you don't pass any of `-f`, `-p`, `--lang`, `--intent` or files, `suss extract` runs every entry, the same reads a bare `suss check` runs.

Their summaries are merged into one array, which goes to stdout, or to the file given with `-o`. Their notes are merged too, and go beside that file. A project with a Python API at the root and a TypeScript client in `frontend/` gets both in that array. Use `--out-dir` instead to keep each read in its own file.

```bash
$ suss extract -o summaries/code.json
Reading what suss.json says.
2 reads, 2 at a time, each stopped after 20m 0s:
  started  suss extract --lang python -f fastapi -f httpx
  started  suss extract --lang typescript --dir frontend -p frontend/tsconfig.json -f axios -f fetch -f node
  [1/2] suss extract --lang python -f fastapi -f httpx: 3 summaries in 603ms
  [2/2] suss extract --lang typescript --dir frontend -p frontend/tsconfig.json -f axios -f fetch -f node: 2 summaries in 844ms
Wrote 5 summaries to /home/dana/shop/summaries/code.json
```

If one read fails, the run says which one and why on stderr: its line ends with `failed after` and how long it ran, and the reason is on the line below. It still runs the others, writes what they produced, and exits `1`. It also exits `1` when a read didn't produce any summaries, unless you pass `--allow-empty`.

The flags `--gaps`, `--explain`, `--timing`, `--datalog-profile`, `--no-cache` and `--fail-on-pack-error` apply to a single read. A bare extract of several reads refuses them. With one read in `suss.json`, a bare `extract` runs that read, in the folder its `dir` gives, with every flag available.

## Modules of one application

An application split into modules inside one package can list them in `suss.json`. Each entry has the name your team uses for the module, the folder its code is in, and optionally `public`, the file or files other modules are meant to call it through:

```json
{
  "version": 1,
  "read": [
    {
      "kind": "extract",
      "language": "typescript",
      "project": "tsconfig.json",
      "packs": ["express", "pg"]
    }
  ],
  "modules": [
    { "name": "billing", "root": "src/billing" },
    { "name": "catalog", "root": "src/catalog", "public": "src/catalog/api.ts" }
  ]
}
```

Paths are relative to the directory `suss.json` is in, and `extract` uses the nearest `suss.json` at or above the project.

When `public` is left out, the language decides which file is public:

| Language | The public file |
|---|---|
| TypeScript | `index.ts` or `index.tsx` under the root |
| Python | the root's `__init__.py` |
| Ruby | the file named for the module, inside the root or next to it, as `lib/billing.rb` is next to `lib/billing/` |

### Module summaries

With the list in place, `extract` does two things:

- It writes the module on every summary whose file is under a module's root, as `location.module`.
- It writes a `library` summary for each public export, keyed `fn:<module>::<export>`.

| Export | Key |
|---|---|
| A function | `fn:billing::chargeInvoice` |
| A class method in TypeScript or Python | `fn:billing::InvoiceService.charge` |
| A class method in Ruby | `fn:billing::Billing.charge_invoice` |
| An instance method in Ruby | `fn:billing::Billing::Invoice#total` |

A [boundary intent](/reference/intent-format#semantics-function-call) with `module` and `exportName` pairs with that summary. A PRD scenario can link to one of its outcomes.

### Module names

Boundaries are keyed by the name. Moving a module's folder doesn't rename any of them. A name can use letters, digits, `_`, `-` and `.`. A module named like a package in the workspace is refused, since both would key their exports `fn:<name>::`.

suss doesn't enforce any rule about how modules call each other. [`inspect --diff`](/reference/cli/inspect#module-lines) says when a change adds a module that writes a store, or a call that enters another module somewhere other than its public exports. [`suss ask`](/reference/cli/ask#spelling-the-subject) takes a module's name as a subject.

## Hosts {#hosts-the-project-serves}

A client call to an absolute URL records the URL's host. A call to a host that could be the project itself pairs with the project's routes:

- `localhost`, or a private address,
- a name without a dot, such as a container's service name,
- a name under `.local`, `.internal`, `.test` or the example domains.

Findings about a private address, or about a name under one of those endings, have low confidence, because another service could be running there. `localhost` and a name without a dot keep the confidence they'd have without a host.

When an OpenAPI document in the run lists a host under `servers`, a call to that host pairs with the document's operations and with the routes that serve them. A call to any other host goes to another company's API and doesn't pair with anything here.

When a client calls the project by its public name, list that host in `suss.json`, and `extract` records the call without a host so it pairs the way a relative URL does:

```json
{
  "version": 1,
  "read": [],
  "hosts": ["api.example.com"]
}
```

A listed host matches with or without a port.

## Pack names

`-f` takes these 75 names out of the box. Every one of them ships inside the CLI. The [pack catalog](/packs/catalog) describes what each one reads.

| Group | What its packs do | Names |
|---|---|---|
| Frameworks | Discover the units a run is about: a route, a resolver, a component, a deployed function. | `activejob`, `apollo`, `aws-lambda`, `aws-lambda-python`, `aws-lambda-ruby`, `axum`, `bullmq`, `celery`, `chi`, `cloudflare-workers`, `connect`, `express`, `fastapi`, `fastify`, `flask-restx`, `gin`, `go-net-http`, `gorilla-mux`, `graphql-ruby`, `grpc-js`, `grpc-ruby`, `grpcio`, `hono`, `nestjs-graphql`, `nestjs-microservices`, `nestjs-rest`, `nextjs`, `package-exports`, `rails`, `react`, `react-query`, `react-router`, `sidekiq`, `ts-rest` |
| Tests | Read the tests a PRD scenario lists under `coveredBy`, one pack per runner, and read only the listed files when the run is given `--intent`. `factory-bot` and `fabrication`, next to the Ruby ones, say what class a test's factory builds. | `vitest`, `pytest`, `rspec`, `minitest`, `factory-bot`, `fabrication` |
| Clients | Discover the calls your code makes out. | `aiohttp`, `apollo-client`, `axios`, `faraday`, `fetch`, `go-http`, `hey-api`, `httpx`, `net-http`, `openapi-fetch`, `requests`, `reqwest` |
| What your code reaches | Read the calls inside a unit another pack found. They don't discover units. Run one alongside a framework or client pack, or it comes back empty. | `activerecord`, `aws-dynamodb`, `aws-eventbridge`, `aws-s3`, `aws-secrets-manager`, `aws-sns`, `aws-sqs`, `aws-ssm`, `bigquery`, `bigquery-python`, `bigquery-ruby`, `database-sql`, `drizzle`, `gcs`, `mongoose`, `node`, `pg`, `pg-ruby`, `prisma`, `redis`, `sqlalchemy`, `sqlmodel`, `typeorm`, `zustand` |

`connect`, `grpc-js`, `grpcio` and `grpc-ruby` don't read anything yet.

### Packs for Python, Ruby, Go and Rust

Thirty-four of them read something other than TypeScript, and a run reads one language at a time. Naming one in a TypeScript run stops the run and prints the command to run it separately. See [Read Python or Ruby](/guides/python-and-ruby), [Go](/reference/compatibility#go) and [Rust](/reference/compatibility#rust).

| Language | Packs |
|---|---|
| Python | `fastapi`, `flask-restx`, `aws-lambda-python`, `celery`, `sqlalchemy`, `sqlmodel`, `bigquery-python`, `pytest`, `requests`, `httpx`, `aiohttp`, `grpcio` |
| Ruby | `rails`, `graphql-ruby`, `aws-lambda-ruby`, `activerecord`, `activejob`, `sidekiq`, `bigquery-ruby`, `pg-ruby`, `rspec`, `minitest`, `factory-bot`, `fabrication`, `faraday`, `net-http`, `grpc-ruby` |
| Go | `go-net-http`, `gin`, `chi`, `gorilla-mux`, `go-http`, `database-sql` |
| Rust | `axum`, `reqwest` |

### Packs that include another

`sqlmodel` includes everything `sqlalchemy` reads. When a run asks for both, suss leaves `sqlalchemy` out and prints a line about it, and the run goes on. The options given to `sqlmodel` apply to the whole project.

When `sqlmodel` still needs its `storageSystem`, `sqlalchemy` stays in.

### Custom packs

A name that isn't on the list gets treated as a module to import, and that is how you run your own pack.

- A name starting with `@` or containing a `/`, such as `@acme/suss-pack`, is imported exactly as written.
- Any other name is tried as `@suss/packs/<name>`, then `@suss/framework-<name>`, then `@suss/<name>`.

If all three imports fail, the run stops and prints the built-in list.

In `suss.json`, a pack has to be listed by its package name. A file inside a package works too, such as `@acme/suss-pack/rails`. When an entry gives a file path or a URL, the run stops before it loads any pack, and the error says which entry it is. Install the pack in the project and list its package name, or pass it with `-f`.

## Configuring a pack

Write `-f <pack>=<config.json>` and the file's contents go to the pack as its options.

The CLI parses the file against the pack's own schema before the pack runs. A key the pack never declared stops the run. The error gives the key you wrote and the keys that pack does take.

The options can also go in the spec itself, as JSON: `-f activerecord='{"storageSystem":"postgresql"}'`. A relative path in them is read against the directory the extract reads, as it is when there is no config file.

### Config paths

A relative config path typed after `-f` is read against the working directory.

The same spec written in `suss.json` is read against the directory `suss.json` is in, whichever directory a command or the MCP server starts from. [`suss init`](/reference/cli/init#output) writes the config file for each pack that takes one when it writes `suss.json`, and lists the pack with its file.

### Config contents

A pack config describes your own project: which database is behind a connection, or which directory your schema lives in. A fact about a package you depend on goes in a [dependency stub](/guides/teach-a-dependency) instead, and every pack in the run reads it from there.

Most packs have nothing to configure. `aws-dynamodb` takes `requiresImport`, the modules whose presence, directly or through a file the project imports, makes a file one the pack should read. `react-router` takes `errorHelpers`, the project's own helpers that turn an error into a response.

### Required options

Four packs don't read anything until they are given an option:

| Pack | Option |
|---|---|
| `graphql-ruby` | `root` |
| `activerecord`, `sqlalchemy`, `sqlmodel` | `storageSystem` |

Run without it, the pack is left out. The pack health block says which option it needs and gives an example to copy:

```
Pack health (1):
  no-config  graphql-ruby  doesn't read anything until root is set, for example {"root":"app/graphql"}. Write that to a JSON file and pass -f graphql-ruby=<config.json>.
```

When the other packs in the run didn't produce a summary either, the run fails like any other empty one. See [Missing pack option](/guides/fix-an-empty-run#missing-pack-option).

### Retired options

Five option names describe a dependency rather than your own project. They belong in a stub, and a config file may not set them. Setting one stops the run and tells you which stub kind takes it over:

| Pack | Option | Stub kind |
|---|---|---|
| `nestjs-rest`, `nestjs-graphql`, `nestjs-microservices` | `classDecorators` | `composes-decorator` |
| `aws-sqs`, `aws-eventbridge` | `producers` | `performs-call` |
| `axios` | `factories` | `performs-call` |
| `fastapi`, `flask-restx` | `wrapperModules` | `re-exports` |
| `graphql-ruby`, `rails` | `baseClassNames` | `extends-base` |

Three more described the project's own code, and suss reads those off the code itself now: `registrationHelpers` on `express`, `fastify` and `hono`, `requestFunctions` on `aws-dynamodb`, and `subjectFactories` on `aws-lambda`. A config that still sets one keeps running. suss drops the key and warns you what replaced it.

## Exit codes

| Code | When |
|---|---|
| `0` | It produced at least one summary, or ran with `--allow-empty`, and neither `--gaps strict` nor `--fail-on-pack-error` found something to fail on. |
| `1` | It didn't produce anything and `--allow-empty` wasn't passed, or any read of several failed. Also a `--gaps strict` gap, a `--fail-on-pack-error` problem, or a command line or pack config suss couldn't use. |

[Exit codes](/reference/cli/exit-codes) has every case.
