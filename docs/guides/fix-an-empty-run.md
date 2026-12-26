---
title: Troubleshooting
description: What each empty-run message means when extract didn't write any summaries, when check didn't compare anything, when suss couldn't find a pack for the project, and when a pack read your code and didn't recognize any of it.
---

# Troubleshooting

Read the message first. A command that comes up empty prints the stage where it stopped, and that stage is where the fix goes.

| What the run prints | What to do |
|---|---|
| `That tsconfig doesn't match any source files.` | [Pass the tsconfig that covers your source.](#wrong-tsconfig) |
| `... leaves out 340 JavaScript files` | [Change what the tsconfig says, or pass another one.](#javascript-left-out) |
| `... leaves out 3 files of src/routes that src/app.ts loads` | [Make the tsconfig include them.](#loaded-files-left-out) |
| `... but that package is not installed here.` | [Install the project's dependencies.](#missing-dependency) |
| `The project's files don't import anything <pack> looks for.` | [Run `init` to see which packs match.](#wrong-pack) |
| `no-config` under Pack health | [Write the option the pack needs to a JSON file.](#missing-pack-option) |
| `no-path` under Pack health | [Use an absolute path, or keep the config file in the project.](#broken-path-in-a-pack-config) |
| `no-output`, `no-files` or `no-units` under Pack health | [Find out what the pack couldn't match.](#pack-health) |
| `suss didn't compare anything.`, exit `3` | [Extract the other side into the same folder.](#unpaired-boundaries) |
| `noPackMatched`, exit `4` | [Run `init`, then name the pack with `-f`.](#no-matching-pack) |
| `suss does not cover ...`, exit `0` | [Nothing. suss doesn't read any language the repository is written in.](#unsupported-language) |

Run the command again with `--explain` to see the count at every stage, pack by pack:

```bash
npx @suss/cli extract -p tsconfig.json -f hono --explain
```

## Wrong tsconfig

```
No summaries to write in 0.00s.
  That tsconfig doesn't match any source files.
  Check its `include` and `files` patterns against where your source actually lives.

  Where it stopped:
    0  files in the tsconfig
    0  files read
    0  files importing hono and @hono/zod-openapi
    0  boundaries recognized by hono
    0  summaries from hono
    0  of those, summaries saying what hono does
```

suss took the nearest `tsconfig.json`, and that one doesn't cover any source. In an Nx or Angular layout the root config is often `"files": []`, with the app's own config next to it. Pass the one that covers your source:

```bash
npx @suss/cli extract -p tsconfig.app.json -f express -o summaries/code.json
```

suss follows a solution-style root without being told to. That's a root with `"files": []` and a `references` array, and suss reads every file the referenced configs list. This message comes from a root that has neither files nor references.

## JavaScript left out

TypeScript leaves JavaScript out unless the tsconfig sets `allowJs`. In an app that is mostly JavaScript, the tsconfig can include a small part of the code. suss reads the app's JavaScript too, and says so:

```
suss reads 340 JavaScript files that tsconfig.json doesn't include, such as server.js, which package.json points to. To leave them out, add their folder to the `exclude` in that tsconfig, or set its `allowJs` to false.
```

Adding to `exclude` doesn't change what TypeScript compiles, because it leaves these files out already. If your tsconfig sets `allowJs` to true now, setting it to false does change that.

When the tsconfig says to leave JavaScript out, suss does that and tells you how many files it was:

```
Pack health (1):
  left-out  typescript  tsconfig.json includes 12 files here and leaves out 340 JavaScript files, such as server.js, which package.json points to, because it sets `allowJs` to false. To read JavaScript too, take that out of the tsconfig, or pass `suss extract` another one with -p.
```

To leave your own tsconfig alone, add one for suss next to it:

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": { "allowJs": true },
  "include": ["**/*"]
}
```

```bash
npx @suss/cli extract -p tsconfig.suss.json -f express -o summaries/code.json
```

A bare `suss check` uses it when the read in `suss.json` has `"project": "tsconfig.suss.json"`.

### Which JavaScript counts

suss reads the JavaScript a tsconfig doesn't include in three cases: package.json points to one of the files, there are more than 20 of them, or the tsconfig doesn't include any file. A single launcher listed under `bin` isn't enough.

A few scripts outside the tsconfig aren't read. When one of them serves requests, suss prints that it left them out. Otherwise their count is only in [the note beside the summaries](/reference/cli/extract#incomplete-reads) and in `check --json`. Tests, tooling, bundles and compiled code don't count at all.

suss also leaves out a file that a bundler or a minifier wrote, whatever its name is. It looks at the text of the file for that, and prints a second line:

```
suss leaves out 3 more JavaScript files, such as assets/main-BorGl0DA.js, because a build tool wrote them. To read them, pass them to `suss extract` with --files.
```

When suss doesn't read any other JavaScript there, it doesn't mention built files, unless package.json points to one of them. Then the app itself may be missing from the run, and the pack health block has this line:

```
tsconfig.json includes 5 files here and leaves out 1 JavaScript file, server.min.js, which package.json points to, because a build tool wrote it. To read a built file, pass it to `suss extract` with --files.
```

When your own code imports a built file, suss still follows the import into it.

Without a tsconfig, suss reads all of a project's JavaScript.

## Loaded files left out

```
Pack health (1):
  left-out  typescript  tsconfig.json leaves out 3 files of src/routes that src/app.ts loads, such as src/routes/orders.ts. To read them too, make that tsconfig include them, or pass `suss extract` another one with -p.
```

The app lists a folder and loads every file in it, and the tsconfig doesn't include those files:

```ts
for (const file of fs.readdirSync(routes)) {
  app.use((await import(path.join(routes, file))).default);
}
```

TypeScript doesn't follow a path that's put together when the app runs, so it leaves the files out unless `include` has them. suss doesn't read them either, and their routes are missing from the summaries. Until the tsconfig includes them, `check` lists a call to a route it can't find as not checked, because the route may be in one of those files.

## Missing dependency

```
No summaries to write in 0.43s.
  1 file imports @hono/zod-openapi, but that package is not installed here.
  suss cannot see what a call does without the package behind it.
  Install this project's dependencies, then run the command again.
```

Several packs need the installed package to resolve symbols through the library's own types. Install the project's dependencies and run it again.

Packs that read a file instead of a symbol work without an install, including the AWS pack reading your SAM template.

## Wrong pack

```
No summaries to write in 0.02s.
  The project's files don't import anything hono looks for.

  Where it stopped:
    1  files in the tsconfig
    0  files read
    0  files importing hono and @hono/zod-openapi
```

The tsconfig is right and the pack is wrong for this project. Re-run `init` to see which packs match your dependencies:

```bash
npx @suss/cli init --plain
```

suss reads through a module in your project that wraps the framework. Because that module imports the framework itself, it counts in the line above, and suss follows the app object through it. A route written inside `registerHealth(app)` still comes out as a route.

When the framework import is inside a package suss can't read at all, write a [dependency stub](/guides/teach-a-dependency) for that package.

## Missing pack option

```
Pack health (1):
  no-config  graphql-ruby  doesn't read anything until root is set, for example {"root":"app/graphql"}. Write that to a JSON file and pass -f graphql-ruby=<config.json>.
```

Four packs can't find anything until the project says one thing about itself:

| Pack | Option | What it says |
|---|---|---|
| `graphql-ruby` | `root` | The directory its classes are looked up under. |
| `activerecord`, `sqlalchemy`, `sqlmodel` | `storageSystem` | Which database is behind the connection. |

When you name the pack with a bare `-f` and don't give it a config file, suss leaves the pack out of the run and prints this line. When the other packs in the run didn't produce any summaries either, the run exits non-zero. Otherwise it succeeds with the pack's boundaries missing, which is why the line prints either way. `suss check` and the MCP server's `suss_status` list it under "Not read".

`suss init` writes `storageSystem` for you whenever the project declares its database, in `database.yml`, a driver dependency or a `DATABASE_URL`. So when you see this line for one of the database packs, `init` didn't find any of them.

Write the example into a file and name it:

```bash
echo '{"root":"app/graphql"}' > suss.graphql-ruby.json
npx @suss/cli extract --lang ruby -f rails -f graphql-ruby=suss.graphql-ruby.json -o summaries/code.json
```

`suss init --write` writes this file for you. `--fail-on-pack-error` turns the line into a failure even when other packs found something.

The same warning reaches `suss check --json` as a `packNeedsConfig` entry under `run`, from the note `extract -o` leaves beside the summaries. A check over summaries written without the option doesn't look complete.

## Broken path in a pack config

```
Pack health (1):
  no-path  graphql-ruby  root is app/graphql in /configs/suss.graphql-ruby.json, and there is nothing at /configs/app/graphql. A relative path is read against the config file, not the project. Set root to /work/shop/app/graphql in the config file, or move the config file into the project.
```

A relative path in a pack config is read against the folder the config file is in. That keeps a run working from any directory. A config kept outside the project, as when the checkout is read-only, then points the pack at a folder that doesn't exist.

The pack still runs, and every lookup under that path comes back empty. The summaries say a wired field's class wasn't read when it's sitting in the project. When the same relative path does exist under the project, the line prints the absolute path to use.

Use an absolute path in a config file kept elsewhere, or keep the file in the project. `--fail-on-pack-error` turns the line into a failure, and `suss check --json` reports it as a `packPathMissing` entry under `run`.

## Pack health

A run can write summaries, exit 0, and still have a pack in it that read your code and didn't match anything. The pack health block reports that:

```
Wrote 1 summary to summaries/code.json in 0.57s

Pack health (1):
  no-output  prisma  1 unit bodies -> 0 effects
```

Each line has three columns: a code for what happened, the pack, and the counts. The codes are a fixed list. `grep no-output` over a CI log finds every one, with its counts on the same line.

### Untyped Prisma client

The `prisma` pack matches a call by the type of the thing it's called on. It classifies `db.user.findUnique(...)` only when `db` resolves to the generated `PrismaClient` with a `user` model on it. Two things break that resolution and give you this line:

- **The `@prisma/client` your code imports has no model types in it.** `npx prisma generate` hasn't run. The package is still the stub a fresh install ships, where `PrismaClient` is `any`. Generate, then extract again:

  ```bash
  npx prisma generate
  npx @suss/cli extract -p tsconfig.json -f hono -f prisma -o summaries/code.json
  ```

- **A cast on the receiver.** The cast in `(db as any).user.findUnique(...)` hides the client's type. The pack can't match the call, even with the client generated.

### Prisma client in a custom location

Check separately for a client generated somewhere else, because that goes wrong more quietly. The pack treats a type as Prisma's when the file declaring it is under `@prisma/client/` or `.prisma/client/`, and it only looks at files that import `@prisma/client` in the first place.

A generated client imported by a bare path through `baseUrl` or `paths` in the tsconfig counts as `@prisma/client`. A generator block that sets `output`, imported by relative path, doesn't. In that case the pack reports `no-files`:

```
Pack health (1):
  no-files  prisma  @prisma/client, .prisma/client is installed and this run has no file that imports it, directly or through a module of the project's own. Either this code does not use the library, or it reaches it some way the import gate does not follow.
```

The run succeeds, and the calls come back as plain calls without a table under them:

```
       -> 200 { user }
         + c.req.param
         + Number
         + db.user.findUnique
```

When the pack does match, it adds `+ reads postgresql:User` under that call. That's the line to look for.

### Missing framework pack

The other line you'll often see comes from running a recognizer pack without a framework pack:

```
Pack health (1):
  no-units  prisma  1 gated files, and this run has no pack that discovered a unit in them. prisma reads calls inside units another pack finds, so add the pack that finds this project's handlers (-f express, -f fastify, ...), or run suss init to work out which.
```

A recognizer pack labels the calls inside boundaries that another pack discovers. Without that pack it has nothing to look at. Add the framework pack for this project.

### Health codes

Seven codes describe the run in front of you and always print. The other four are for whoever wrote the pack, and they print only with `--explain`.

| Code | Prints | What it means |
|---|---|---|
| `threw` | always | A pack's hook threw on a file, and suss skipped that file. Every count for the pack is a lower bound. |
| `no-output` | always | A pack got as far as one stage and didn't produce anything at the next. |
| `no-files` | always | The pack's library is installed, but the files in the run don't import it, either directly or through the project's own modules. |
| `no-units` | always | A recognizer pack had nothing to look inside, because the run doesn't include a pack that discovers units. |
| `no-helper` | always | A registration helper the pack read didn't match any call in the run. Whatever it registers is missing. |
| `no-config` | always | A pack was left out because it needs an option you didn't give. The line has the option and an example value. |
| `no-path` | always | A path in a pack's config file points at something that doesn't exist. The line has the path suss looked at, and the one to use when it exists under the project. |
| `no-version` | `--explain` | The pack doesn't declare a version. After you edit the pack, a re-run can return what the old build produced, from the cache. |
| `fn-link` | `--explain` | A declared pack wrote a link as a function instead of data. Only the TypeScript adapter can run a function. |
| `ast-link` | `--explain` | A declared pack reaches into the syntax tree, with the same consequence. |
| `no-example` | `--explain` | A declaration doesn't ship with anything that runs when it stops matching. |

`no-output` prints a pair of counts with an arrow, and the arrow shows where the pack stopped:

| Detail | Meaning |
|---|---|
| `N source files -> 0 units` | Its import gate selected files, and it didn't recognize anything in them. |
| `N unit bodies -> 0 effects` | A recognizer pack looked inside bodies and didn't match any calls. |
| `N units -> 0 summaries` | It recognized units and didn't bind any of them to a boundary. |
| `N summaries -> 0 transitions` | It wrote summaries and didn't record a transition in any of them. |

Usually a `no-output` means your code uses the library in a way the pack doesn't cover, or in a version the pack predates. `threw` and `no-helper` point at bugs in the pack. Open an issue with the code that triggered them.

suss leaves a pack whose library isn't installed out of this block. The empty run already says the dependencies are missing, and a second message would look like a second problem.

## Unpaired boundaries

```
suss didn't compare anything.

  These summaries cover 1 boundary on the provider side and none on the client side, so there was no other side to compare against.
  Extract both sides of the boundary into the same folder, then check them together:
    suss extract -p <tsconfig> -f <pack> -o summaries/<name>.json
    suss check --dir summaries/

error: nothingPaired
  Read 1 summary and didn't pair anything. Every boundary in this run was missing a provider or a consumer. suss didn't compare anything.
  Check that both sides of at least one boundary are in the directory. A provider extracted from code needs its consumer extracted too, or its contract read with `suss contract`. `suss inspect --dir` over the same files lists the boundaries each side claims, and two spellings of one boundary is the usual cause.
```

This run exits `3`, a code findings never use. A CI job can check for it to catch an empty run. `--json` has the same `nothingPaired` entry under `run`. Pass `--allow-empty` when you expect only one side.

`check` needs both sides of a boundary to compare anything. If you have Express routes and no `fetch` or axios call site next to them, the callers were never extracted. Either they live in another repository, or the pack that reads them was left off the command.

Extract the other side into the same folder:

```bash
npx @suss/cli extract -p apps/web/tsconfig.json -f fetch -o summaries/web.json
npx @suss/cli check --dir summaries/
```

When the other side is a schema or a spec instead of code, `contract` reads it and writes the same format. A Prisma schema becomes the provider for your query call sites, and an OpenAPI document becomes the provider for your client:

```bash
npx @suss/cli contract --from prisma prisma/schema.prisma -o summaries/prisma.json
npx @suss/cli check --dir summaries/
```

If the other side is in another repository, extract it there and copy its summary file in. [Work across services](/guides/work-across-services) shows how.

## No matching pack

```
error: noPackMatched
  suss didn't find anything in /work/orders that matches a pack. There is nothing to read or compare.
  Run `suss init` to see what suss looked for, name a pack yourself with `suss extract -f`, or pass a summaries file.
```

A bare `suss check` found TypeScript, JavaScript, Python, Ruby, Go or Rust source, but the project's dependencies and files didn't tell it which pack reads that source. It exits `4`. Run `init` to see what it looked for, then name the pack with `-f`:

```bash
npx @suss/cli init --plain
npx @suss/cli extract -f express -o summaries/code.json
```

## Unsupported language

```
suss does not cover /work/warehouse. It has no TypeScript, JavaScript, Python, Ruby, Go or Rust source, so there is nothing to compare.
```

The repository has no source in a language suss reads. A dbt project of SQL and YAML is the usual case, and a `package.json` that's only there for a formatter doesn't change it.

The run exits `0`, so a shared CI job doesn't fail in a repository suss was never meant to read. `--json` writes a `notCovered` entry under `run`.

## See also

- [Read Python or Ruby](/guides/python-and-ruby), where the empty-run messages point at a directory instead of a tsconfig
- [Write a pack](/packs/write-a-pack), for the declared form the last four health codes are measured against
