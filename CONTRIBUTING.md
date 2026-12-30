# Contributing to suss

For design conventions, see [`design/docs-internal/style.md`](./design/docs-internal/style.md).

## Getting set up

You need Node.js 22 or newer. CI runs the version in `.nvmrc`, which is 24, and the tests are faster on it than on 22.

```sh
git clone https://github.com/nimbuscloud-ai/suss.git
cd suss
npm install
npm run build
npm test
```

## Before you open a PR

```sh
npm run lint
npm run typecheck
npm test
npm run dogfood         # run suss over every package in this repo
npm run check:dogfood   # compare its counts with where your branch left main
```

`npm run dogfood` is the widest check here. It runs discovery, extraction, resolution and the checker over every package in this repo, and it fails when a package declares an export that doesn't produce a summary. It writes the counts of what it saw to `scripts/dogfood-counts.json`, which git ignores. Each package gets three counts: `exports` for the summaries that describe its declared public surface, `internal` for the ones behind that surface, and `consumers` for its calls into other packages. It also counts `unfollowedCalls`, the calls suss could not follow.

To check only the packages you changed, run `node scripts/dogfood.mjs --package @suss/checker`, with the option once for each package. `check:dogfood` then compares only those, and CI compares the rest.

`npm run check:dogfood` compares those counts with the counts of the commit your branch left `main` at, and fails when one comes out lower, or when `unfollowedCalls` comes out higher. CI runs the same check. Nothing about the counts is committed, so two branches never conflict over them, and a count that goes up needs nothing from you.

If your change deletes exports, moves them between packages, inlines a private helper, or narrows a recognizer that was firing too often, the check fails and prints one line for each count that moved, such as `Dogfood: @suss/cli internal -12`. Add those lines to a commit message on your branch or to the pull request text, where a reviewer reads them.

After editing the pull request text, `gh run rerun <run> --failed` rechecks it without pushing again. The pull request text states the whole change from the base, so repeated lines in the text do not add up, and a count in both places takes the larger allowance. A count that falls further than its line says still fails. `design/docs-internal/dogfooding.md` has the full table of what fails and what to do about it.

The check reads the base's counts from `refs/dogfood/<tree>` on origin, where CI records the counts of every tree it measured. After each merge, `.github/workflows/dogfood-counts.yml` records the commits CI didn't measure, which takes a few minutes. If the record isn't there yet, the check builds the base in a worktree under the temp directory and runs its dogfood there, which takes a few minutes the first time and is reused after that.

Line coverage is still a committed floor. Each package under the coverage gate commits a `coverage/coverage-summary.json`, and `npm run check:coverage` fails when a package comes out below the committed number. Lowering coverage on purpose means running `npm run test:badges` and committing the refreshed summaries and badges, so the drop appears in your diff.

Neither check reads `main` past the point your branch left it, so a merge landing on `main` while your branch is open cannot fail your build on a package you never opened. Your branch never needs to touch a `coverage-summary.json` or a badge unless it is lowering coverage. Once a night, `.github/workflows/regenerate.yml` reruns the test suite on `main` and commits whatever moved, so those files catch up with the source on their own. Start it from the Actions tab when a branch needs the fresh numbers sooner.

Open a pull request as a draft while it is still being reviewed or rebased. CI and the behavior diff do not run on a draft; marking it ready starts the first run. A push whose tree already passed, such as a reword or a squash of the same commits, does not run the jobs again.

The pre-push hook typechecks, runs the full test suite with coverage, rebuilds the badges, and runs the same `check:coverage` gate CI does. Don't bypass it unless you've coordinated with a maintainer.

Keep a pull request to a single intent. If you find yourself writing "and also" in the description, split it in two.

## Timing a change

`npm run bench` runs `suss extract` over the five public corpora under `dogfood-targets/` and reports wall clock, how much of that time was datalog, and the spread across repeats. `npm run bench -- --against <commit>` compares two builds, alternating between them so a busy stretch cannot fall entirely on one side. When the machine is busy it reports nothing at all, because load moves these numbers by more than most changes do. Five targets at three repeats takes about five minutes; `--subset` takes about a minute and a half over saleor-dashboard, saleor-storefront and directus/api.

`npm run check:perf` builds the last release before HEAD in a worktree of its own, or the commit `--base` gives, and measures both builds on this machine, taking turns. It compares three things. Each build's CLI extracts the same fixture targets under this checkout's `fixtures/`. Each build runs its own dogfood over its own source with four workers. And it packs every workspace package in each checkout. Wall time takes the fastest repeat and peak memory the largest. The run fails when HEAD's peak memory is more than 1.25 times the base's, its wall time more than 1.5 times, or a tarball grows by more than 15% or 250KB. The weekly Perf workflow runs it on main against the last release. Two repeats of one commit's dogfood on a CI runner have peaked as far apart as 2.8 and 3.6 GB, while the larger of two repeats came out within 2% when the same commit ran a week apart, which is why the gate reads the largest.

## Proving a change writes the same summaries

A change that should not alter what suss reports, such as a refactor or a pack moving onto `@suss/recognize`, has to write the same summaries as main, byte for byte. `npm run byte-check` checks that. It builds origin/main in a worktree of its own under the temp directory, or reuses the one it built last time. Then it extracts every input with that build and with this checkout's, both with `--no-cache`, and compares the two outputs. Each input gets a line with its summary count, each build's time and peak memory, and whether the outputs match. Under an input whose outputs differ, the script runs `suss inspect --diff` from the build under test on the two summaries and prints which units changed and how, cut at 4,000 characters. `--diff <chars>` sets that length, and `--diff off` leaves the report out. The run exits non-zero when any input differs or fails, and the summaries stay on disk for a closer look. It also fails when suss threw an error in the build under test and not in main's, even if the summaries match. That covers an error on a file, on a function and in a pack. Errors both builds threw are printed and don't fail the run. Older builds don't list the functions they threw on, so against one of those an old error looks new.

The inputs are listed in `scripts/byteCheckInputs.mjs`:

- Every directory under `fixtures/`, with the packs its tests use. The script refuses to run while a fixture has no entry, so a new fixture needs one. The Drizzle fixture is read a second time with its `node_modules` moved aside, as a clone with no dependencies installed is read. An input's `hiding` list says what to move, and the script puts it back after both builds have read the input, or at the start of the next run if one was stopped partway.
- Six of suss's own packages: `@suss/cli`, `mcp`, `checker`, `datalog`, `behavioral-ir` and `adapter-typescript`. Both builds read them from main's checkout, so a package the branch edits does not differ by its own edit. One question about `adapter-typescript` needs more rows than any question about the field apps, so a change to the rules about values can make suss slow there and nowhere else. Look at its time before you merge such a change. `--only adapter-typescript` reads it alone.
- Three field apps: cal.com's `apps/web`, dispatch and mastodon. `--quick` leaves them out. `--extra all` adds the apps that each exercise one library: Drizzle in saas-starter, Mongoose in saas, SQS with SAM in di-account-management-backend, DynamoDB in ToolJet's plugin, React Query in full-stack-fastapi-template's frontend, TypeORM in twenty's server, Prisma in a scorecard app's `apps/web`, the stream writes in another scorecard app's NestJS server, the Storybook stories in five apps, the React pack in three frontends (a desktop app, a Remix app and the largest frontend, which runs last), and `require` in six servers written in CommonJS. One of those servers is read from its source and again from its compiled output, and both should give the same routes. twenty's server runs with the packs `suss init` picks for it, because TypeORM's calls sit in NestJS services and only the NestJS packs make those into units. twenty is read with its dependencies installed the way the first run installs them, with lifecycle scripts off. The TypeORM pack matches a repository by the decorator its parameter was written with, so it needs neither library installed. The other NestJS server doesn't record a TypeORM access, because most of its queries go through an `EntityManager` that no decorator supplies, and the pack doesn't read those. The Prisma app runs without its dependencies, so each Prisma call matches by where its client was made.

The field apps are read from the first-run clones in `~/.cache/suss-first-run/repos`, at the commits in `tools/first-run/repos.json`. saas-starter, saas, di-account-management-backend and the CommonJS servers other than ghost are listed in `tools/first-run/libraryRepos.json` instead, so the first-run scorecard keeps its 30 apps. ToolJet is already a scorecard app. `npx tsx tools/first-run/src/run.ts --work <dir> --cli <suss> --only <name>` makes a clone when `<dir>/repos` points at that folder; add `--repos tools/first-run/libraryRepos.json` for a library app. A first-run checks out the parent commit partway through, so the script reads a clone only while it is at its pinned commit, and reports it as not checked otherwise.

Main's summaries of the field and extra apps are kept in `~/.cache/suss-byte-check/kept-main`, under main's build and a key that covers the input's arguments, the clone's commit, every file its git status lists, Node's version and flags, the `SUSS_` variables and the byte check scripts' own text. The next byte check against the same main build copies them instead of extracting again, so only the branch's build runs on those apps. Their time and memory are the earlier run's, marked with a `*`. `--fresh-main` extracts them again. The script keeps the eight most recently used main builds and removes the rest. Fixtures and suss's own packages always run with both builds.

Several inputs run at once, four on a machine with 12 cores. `--together <n>` sets another number. Fewer run when the memory they need adds up to more than a third of the machine's. That comes from what each input needed in an earlier run, and an input no run has measured counts as 8 GB. Two inputs of 5 GB or more never run together, and neither do two that read the same clone. The report lists the inputs in the same order either way. A time marked `~` comes from an input that ran beside others.

Several machines can share a run. Each one reads some of the inputs with `--names <a,b>` and writes to an `--out` of its own. `--names` takes complete names, where `--only prisma` also picks `prisma-nestjs`. Copy those folders into one, and `node scripts/byteCheck.mjs --join <dir> --out <dir>` writes the folder and the `report.json` that one machine would have written. Give it the `--quick`, `--extra` and `--only` of the complete run, because they say which inputs to expect. It doesn't write anything when an input is missing, when two parts read the same one, when an app had no clone, or when the parts compared different builds.

Each extract gets a V8 heap limit of 12,288 MB, whatever `NODE_OPTIONS` says, and `--heap <MB>` changes it. The first lines of the run print the limit, and an extract that reaches it is reported as out of memory.

Before you trust a result:

- After a rebase, run `npm run build` here and pass `--fetch`, so main's build is the commit you rebased onto. Building one package alone is not enough: the CLI loads each pack from `@suss/packs`, so a pack edit needs the pack, then `packages/packs`, then `packages/cli` rebuilt.
- Pass `--expect <text>` with an identifier only the branch's code has. The script refuses to start unless the branch's dist contains it and main's does not. A silent build failure once made a comparison read the branch against itself.
- For times that mean something, pass `--together 1`. Each field app then runs by itself, and waits up to five minutes for the machine to be idle first. `--no-wait` skips that wait.
- `node scripts/byteCheck.mjs --self` runs main's build against itself. A difference there means extraction is nondeterministic on that input, whatever the branch does.

## Checking that a run that reuses the cache is right

After an edit, `suss extract` reads only the files the edit can affect and takes the rest from the cache. If it reuses one file too many, the summaries are wrong and nothing says so. When you change what gets reused, or what a stored result depends on, walk an app's commits:

```bash
node scripts/partialCheck.mjs --app <clone> --commits 30 --extract="-p tsconfig.json -f express -f fetch"
```

At each commit the script extracts the app twice, once with the cache kept from the commit before and once with an empty cache, and compares the two files byte for byte. Under a commit that differs it lists the units and fields that differ, and it exits 1 if any commit does. `--extract` takes what you would give `suss extract` in that app, so for Python or Ruby it has `--lang` and `--dir`. `--touching <path>` leaves out the commits that don't change anything under a path, which helps in a monorepo.

The script works in a copy of the clone, under the temp directory, and links the packages the clone has installed. The clone needs some history, and most of the first-run clones have only a commit or two.

`packages/cli/src/partialRun.test.ts` makes the same comparison in CI, on a small generated project, for edits that change the summary of a file nobody touched. The edits suss gets wrong today are marked there as expected failures.

## Landing a branch that has gone stale

The nightly regenerate workflow refreshes the coverage summaries and the badges on `main`. So a branch that passed its checks yesterday can conflict on those files today, even though nothing is wrong with it. `npm run land` rebases the branch and regenerates those files for you:

```bash
node scripts/land.mjs 123           # the pull request number
node scripts/land.mjs 123 --dry-run
```

It rebases the branch onto `origin/main` in a temporary worktree, never in the checkout you ran it from. When a conflict lands inside the generated files, it takes main's side, then reruns the generators so the branch's own numbers go back in. It only finishes if `typecheck`, `check:dogfood` and `check:coverage` all pass. A conflict anywhere else aborts the rebase and exits non-zero, because a person has to read that change. It pushes with `--force-with-lease` against the head the run started from, and nothing here merges the pull request.

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/), with a scope for the affected package: `ir`, `extractor`, `adapter`, `cli`, `checker`, `express`, `react-router`, `ts-rest`, and so on. Omit the scope for changes that cut across the repo. [`design/docs-internal/style.md#commits`](./design/docs-internal/style.md#commits) has the rest.

## Naming

Name a thing for the job it does, and put a package in a directory that matches the name it publishes under: `@suss/framework-hono` lives in `packages/framework/hono`. [`design/docs-internal/style.md#naming`](./design/docs-internal/style.md#naming) covers package, directory, function, Datalog-relation, and concept names.

## Tests

Tests use Vitest, with each test file next to its source (`foo.ts` and `foo.test.ts`). A test that parses fixture source gets its ts-morph project from `@suss/test-project`, so every test parses with the compiler options the adapter uses for a codebase that ships no tsconfig. See [`design/docs-internal/style.md#tests`](./design/docs-internal/style.md#tests).

## Reading a value

To find out what a value is, ask the evaluator or the resolution store. Do not read the syntax at that position yourself. In the TypeScript adapter that means `discovery/resolveValue.ts`, the `ResolutionStore` in `facts/store.ts`, `resolve/functionBehind.ts`, `walk/unwrap.ts` and `discovery/importScan.ts`. In the Python and Ruby adapters it means `values/evaluator.ts`, `facts/resolve.ts` and the literal readers in `ast.ts`. A pack calls what its adapter exports.

A reader you write next to the call site handles only the spellings you had in front of you. It returns null for a path built from a template literal, or for a constant declared in another file, and the caller then reports nothing. So when the evaluator or the store cannot read a spelling, add the case to them and do not read the syntax yourself. `npm run check:readers` fails when it finds code that looks like a second reader, and the files that already fail are listed in the `readerExempt.json` at the root of the package that owns them. [`design/docs-internal/style.md#reading-a-value`](./design/docs-internal/style.md#reading-a-value) has the entry points and two before-and-after examples.

## Adding a new framework pack

You write a framework pack as configuration: a set of patterns you declare. See [`docs/packs/what-a-pack-is.md`](./docs/packs/what-a-pack-is.md) for the full guide, and copy from the packs that already exist under `packages/framework/` and `packages/client/`.

A pack may hardcode an identifier only when the library that pack is about defines it. An identifier that comes from one particular codebase belongs in per-project configuration instead. Ship it as a default and two things go wrong: everyone else gets false matches on that name, and your coverage against the codebase that name came from is overstated, because discovery matched those units on the hardcoded name instead of on the pattern you wrote. List every identifier your pack hardcodes in its `vocabulary.json`, or `npm run check:vocabulary` will fail. [`design/docs-internal/style.md#identifiers-a-pack-names`](./design/docs-internal/style.md#identifiers-a-pack-names) has the detail.

## Adding a metadata field

A field on a metadata namespace needs a writer and a reader before it does anything. Both halves are usually written weeks apart, and the test on each side passes whether or not the other side exists, so `npm run check:metadata-wiring` compares the two lists instead. A field with a writer and no reader, or a reader and no writer, fails the build. If the consumer has not been written yet, add the field to `EXEMPT` in [`scripts/checkMetadataWiring.mjs`](scripts/checkMetadataWiring.mjs) with the reason and the issue that tracks it. [`design/docs-internal/style.md#both-sides-of-a-metadata-field`](./design/docs-internal/style.md#both-sides-of-a-metadata-field) has the detail.

## Documentation that shows a command and its output

`npm run check:examples` runs the commands the pages show and compares what comes back to what the page shows. It exists because a page can promise a finding count the tool has since stopped producing, and nobody notices until a reader follows the tutorial and gets a different answer.

A command needs a project to run in, and not every page builds one, so a page opts in with HTML comments the rendered site drops:

```
<!-- suss:example -->                       run everything below this in an
                                            empty temporary directory
<!-- suss:example fixtures=aws-lambda -->   the same, with fixtures/aws-lambda
                                            copied in at that path, for a page
                                            whose commands name a fixture
<!-- suss:example install -->               the same, and also run the npm and
                                            npx lines the page shows
<!-- suss:file src/client.ts -->            write the next code fence there
<!-- suss:excerpt -->                       the next output fence shows part of
                                            the output, so look for those lines
                                            inside it
<!-- suss:unchecked <reason> -->            everything below this goes
                                            unchecked, and here is why
<!-- suss:prompt fixture=aws-lambda -->    the fences from here to the next
                                            heading are prompts an agent follows
                                            in a copy of fixtures/aws-lambda
```

Inside a run, a code fence introduced by a paragraph that starts with a backticked path and ends with a colon is written to that path. Both tutorials already write their fences that way. Use `suss:file` when the prose around a fence doesn't spell out where it goes.

Only suss commands run. `npm install express` and `mkdir` are left where they are, because extraction reads import specifiers rather than resolved packages and most of these projects need no `node_modules`. A pack that recognizes a call by its type needs the package installed, and the Prisma client needs `prisma generate` as well, so a page like that says `install` and its `npm` and `npx` lines run too. Where a bash fence has several commands in it, the output below it is compared against the last one, and timings and absolute paths are normalised out first.

A prompt has its commands in inline code. Every flag on a suss command in it has to be one `suss --help` lists for that command, and every command spelled `npx @suss/cli ...` has to exit 0 in the fixture, since that is the spelling an agent runs. A bare `suss check --since` is a mention, so it is looked up and not run. The check reads a page with its `<!--@include: -->` lines expanded, so a prompt kept in its own file is checked where the page shows it.

At the end, the check lists every output block it did not run, with the reason. Add a page to that list whenever you need to. An unchecked page on that list is better than a number that nothing verifies.

## Reporting bugs

Open an issue with one of the forms in [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/): a wrong finding, a missed bug, a crash, a slow run, or a general bug report. `suss feedback <kind>` drafts the report and prints a link that fills in the suss version and the other fields that come from suss, never from your code. To ask suss to read a library it has no pack for, search the [Ideas discussions](https://github.com/nimbuscloud-ai/suss/discussions/categories/ideas) and vote for the request, or start one. For a bug, a tsconfig plus a handful of files with made-up names is usually enough to reproduce it. [Report a problem](docs/guides/report-a-problem.md) has the details.

## Code of conduct and license

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md). Contributions are licensed under [Apache 2.0](LICENSE).
