# Dogfooding: suss on suss

We run suss against its own source to see what a user sees. The question is the one a user starts with: "I have a TypeScript codebase and I want summaries. What happens?"

Below is what worked, what didn't, and what the run shows about the pack interface. The script that reproduces it is [`scripts/dogfood.mjs`](https://github.com/nimbuscloud-ai/suss/blob/main/scripts/dogfood.mjs). Run it with `node scripts/dogfood.mjs` after `npm run build`.

## Setup

The script goes through every `@suss/*` package and runs the adapter twice on each:

- **`packageExports`** produces `library`-kind provider summaries for the package's public API. It starts from the `package.json` entry points and follows barrel re-exports through `ts-morph`.
- **`packageImport`** produces `caller`-kind consumer summaries for every function in the package that calls into another `@suss/*` package.

Both sides are written to `<pkg>/.suss/suss-summaries.json`, in the format that the "Publishing summaries" section of `docs/reference/summary-format.md` proposes. A package that wants to publish its contract writes that file into `dist/` next to its build. This run only analyses the repo locally, so the file goes next to the extraction cache instead, where git and npm already ignore it. The combined report (`scripts/dogfood-report.json`) has a `pairing` section. We run `pairSummaries` over the union of all packages and record every matched provider↔consumer edge under `fn:<package>::<exportPath>`.

## What the run produces

The run writes its counts to `scripts/dogfood-counts.json`: for each package, its export, internal and consumer summaries and the calls the walk could not follow, and for the whole run, the number of cross-package edges paired and the finding errors. The totals are the sums of the package counts. The file is gitignored, and CI runs the script on every pull request. [What CI enforces](#what-ci-enforces) explains what happens when a number moves. The script also prints the most consumed exports, which is the quickest way to see which packages the rest of the monorepo depends on most.

We count library summaries on two lines because the two change for different reasons.

The export summaries describe what the packages promise their callers. Each one has a package and an export path, and we build a pairing key from those. The path is either one a manifest declares or a method you reach through one. This number only changes when a package's public surface changes.

The internal summaries come from the transitive-closure pass. Every helper that a recognised entry point reaches through a static call chain gets its own summary, marked `recognition: "reachable"`. A helper found this way is inside a package, away from its edge, so it has no export path and cannot pair. `pairSummaries` reports every one of them under `unmatched.noBinding`. This number changes when extraction changes, and also when someone adds or removes a private helper.

When both were one number, each hid changes in the other. `@suss/cli` declares ten exports. Adding one module with five module-private helpers moved the old provider count from 70 to 75. That looked like the package's API growing, but no caller could reach any of the five.

Every edge pairs two behaviours. The provider summary describes what the called function does, branch by branch, with its conditions and outputs. The consumer summary describes what the enclosing function does around the call. The checker's existing pairing code does the matching. We added no new pairing rule, only a new `boundaryKey` branch for `function-call` semantics that uses `package` and `exportPath`.

## What the output looks like

### Library provider

`@suss/checker::predicatesMatch` is a typical mid-sized example. It is a 4-branch dispatch that returns a string literal from each branch:

```
@suss/checker::predicatesMatch
  package-exports:@suss/checker library | packages/checker/src/predicates.ts:12

    if  predicateContainsOpaque(a) || predicateContainsOpaque(b)
      -> return "unknown"
    elif  predicateContainsUnresolved(a) || predicateContainsUnresolved(b)
      -> return "unknown"
    elif  a.type !== b.type
      -> return "nomatch"
    else
      -> return "match" | "nomatch"
```

The header means "package `@suss/checker`, export `predicatesMatch`". The provenance line says the `package-exports:@suss/checker` pack produced a `library`-kind unit that starts at `predicates.ts:12`. Each branch shows the predicate that decides it and the literal value that path returns. None of the conditions are opaque.

### Consumer (caller)

`checkDir` in `@suss/cli` consumes `@suss/checker::checkAll`:

```
checkDir → @suss/checker::checkAll
  package-exports:@suss/cli caller | packages/cli/src/check.ts:104

    if  !(fs.existsSync(path.resolve())) || !(fs.statSync(resolved).isDirectory())
      -> throw Error
    elif  fs.readdirSync(resolved).filter().length === 0
      -> throw Error
    else
      -> return { findings, hasErrors, result }
```

The header is written as `caller → target`. `checkDir` is the enclosing function that contains the call, and `@suss/checker::checkAll` is what it consumes. Its own decision tree has three branches: two throws that validate the input, and a return on the success path with the record we expect.

### Pairing

When you run the checker over the union of all summaries, that consumer summary pairs with the provider summary for `@suss/checker::checkAll` through the key `fn:@suss/checker::checkAll`. The REST checker has paired HTTP boundaries with the same code from the start. The only difference is that this key comes from `function-call` semantics instead of from `method + path`.

For the full guide to reading the output (header formats, how branches render, gap annotations), see [`suss inspect`: Reading the output](../../docs/reference/cli/inspect.md#reading-the-output).

## What this exercises

- **`packageExports` discovery** resolves the `types`, `default` and `import` conditions on `exports`. When `exports` isn't set it falls back to `types`, `main` and `module`. It rewrites `dist/*.d.ts` → `src/*.ts` and follows barrel re-exports.
- **`packageImport` discovery** walks the named and default imports from the packages it targets, records call expressions on a bare identifier, and deduplicates by (enclosing function × consumed binding).
- **The `library` and `caller` `CodeUnitKind`s** are the provider side and the consumer side of the in-process `function-call` boundary. Both fit into `BOUNDARY_ROLE` correctly.
- **Per-package contracts**: the generated `.suss/suss-summaries.json` files now contain both sides together. Anyone who consumes a published package can run `suss check` with their own summaries against the contract it ships.

## Where the unmatched summaries come from

The run leaves some providers and consumers unpaired, plus a large group with no binding. Each group has a known cause.

**The 753 with no binding are expected.** All of them have `recognition: "reachable"` and `kind: "library"`. They are the internal helpers the transitive-closure pass picks up, and `@suss/adapter-typescript` alone contributes 342 of them, from functions like `nodeKey` and `locationKey` in `resolve/`. A helper that nothing outside its file calls is not on a boundary. It has no package or export path, so `pairSummaries` cannot build a key for it. The name of the group is misleading. These summaries do have a `function-call` binding, and they only lack the package and export path a pairing key needs. If you want the number smaller, change how `pairSummaries` reports it. The adapter is seeing the right thing.

**Of the 154 unmatched providers, 23 point at something suss should be recognizing.**

- **17 are the `default` export of a package that the CLI only loads through a dynamic `import()`.** `loadFramework` only reads `mod.default`, so treating one of those thunks as a consumer edge would recover the default and nothing else. Those nineteen packages have 39 unmatched providers between them. The other 22 are named exports, and they are unmatched for the ordinary reason described below. The dynamic import is not the cause. `fastifyFramework` and `honoFramework` are two of the 22: nobody imports them by name, so the dynamic `import()` is not what hides them.
- **6 are `@suss/ir-core` exports that `@suss/behavioral-ir` re-exports**, including `graphqlResolverBinding` and `messageBusBinding`. A consumer's boundary key uses the specifier the consumer wrote. So it pairs with the barrel's copy of the provider and leaves the original in `ir-core` unmatched. Both providers describe the same function. Following a re-export back to the package that declares it would merge them into one.

The remaining 131 are ordinary. They are exports whose only callers are inside their own package or in tests, and the run does not scan those. Twenty of them are methods that `factorySurface` now finds on a builder function in the same file, such as `storageCalls` and `sqlStatements` in `@suss/recognize`, plus a few discovery-context factories in the TypeScript adapter. Each of those methods exists and would pair if something called it, but today nothing outside its package does.

**The 22 unmatched consumers call a method that only exists on a value's declared return type.**

- `SuppressionFileSchema.safeParse(...)` and `IntentDocSchema.safeParse(...)` both call a method zod puts on every schema object. The method comes from the imported `ZodType` type. Nothing in the schema's own file builds it.
- `evaluate(...).facts(relation)`, in `@suss/resolution`'s tests, calls a method that `@suss/datalog`'s `Database` class declares. `evaluate` returns the `Database` instance its caller passed in and does not build one. So when suss traces the value back, it arrives at a function parameter. To find the method it would need to arrive at an object literal that a factory built.
- `callerLiteralReads` and `forwardedParameter` in `@suss/runtime-node` each call `findEnclosingFunction(node).getParameters()`. `findEnclosingFunction` returns whichever function-like ancestor it reached, and `getParameters` is a method ts-morph declares on that node's type. The adapter's own code does not build it.
- `forwardedParameter` also calls `symbolBehind(reference)?.getValueDeclaration()`, and so does `directEnvRead`, since it stopped matching a parameter by its spelling and started comparing declarations. This is the same pattern one call further in. `symbolBehind` returns a ts-morph symbol, and `getValueDeclaration` is a method on that symbol.
- `functionCalled`, `maybeOnRouter`, `entriesInFull` and `callersOf` in `@suss/adapter-go` each call a method on what `factValueOps(...)` returns, `function` in the first two, `items` in the third and `callers` in the last. `namesIn` in `@suss/adapter-ruby` calls `items` and `interpolated` on one. `ValueOps` declares all four methods. `factValueOps` returns either its own object or the one the adapter put around it, so its body doesn't say which class the methods are on.
- The remaining six are the same thing in three more packs. `propertyOf(...).getText()` and `propertyValueOf(...).getText()` are in `@suss/contract-storybook`. `writtenNodeOf(...).getExpression()`, `writtenNodeOf(...).getArguments()` and `arrayLiteralOf(...).getElements()` are in `@suss/framework-drizzle`. `climbSyntax(...).getParent()` is in `@suss/framework-aws-sqs`, and it appeared when that pack stopped climbing past casts and parentheses by itself.
- The TypeScript adapter calls `openGroup(...).derive()`, `openGroup(...).leadsOf(...)` and `openGroup(...).walk(...)`, which are methods of the `QuestionGroup` class in `@suss/resolution`. `openGroup` returns either the group it kept in a map or a new one, so its body doesn't always build what it returns.

To find the method, every one of these needs suss to read a declared or inferred type. `factorySurface` does not do that. It reads what a function's own body returns and never asks the type checker what that return value is. The count goes up each time another pack drops its own reader and calls the adapter's resolvers instead, since every one of those resolvers returns a ts-morph node.

The `returnsClass` fact does not help with any of them. An adapter emits it only for a function whose body returns no value of its own, and every function above does return something. `evaluate` returns the database it was given, and the rest return a node they walked to. For those functions the adapter never reads the annotation.

A method the language declares on every value used to show up here too, and those entries were noise. `readSqlAccess(...).map(...)` asked for `@suss/sql::readSqlAccess.map`, and the count went up by one for every pack that called a shared reader. Now a call through a method declared in TypeScript's own lib files produces no consumer at all. When the value under it came from a call, suss records that call separately. When the value is an exported constant, as in `ROOT_CLASS_NAMES.join(", ")`, nothing in the package was called. A method that somebody declared still goes through, and that keeps `client.send(...)` on an SDK client working. The first half of that change took the count from eleven to seven. The second took it from twenty to twelve without changing the pairs.

## What CI enforces

CI checks two things, and they fail for different reasons.

**The invariants** are in `scripts/dogfoodInvariants.mjs`, and `npm run dogfood` checks them on every run. They use no baseline and no git ref:

1. Every function a package declares as a callable export has a provider summary. The declared set comes from each manifest's `exports` map, read through the TypeScript compiler, so it is a second opinion that nothing in suss produced. The export count reads the same set from the same place, so the count and the invariant always agree on what a package exposes.
2. Every summary a pack recognised has the package and export path we build a pairing key from. The transitive closure is the exception, since a helper it reached is not on a boundary.
3. No more consumers go unpaired while their provider is in the same run than `KNOWN_UNPAIRED_CONSUMERS` allows, which is 22.

These stay true however the source changes. Move an export between packages and both sides still balance. Delete one and there is nothing left to require. Strip a package back to types and it requires nothing at all.

**The counts** are compared with the counts of the commit the branch left main at, its merge base with `origin/main`. `npm run check:dogfood` does the comparison. The only difference between the two trees is the branch's own commits, so a count can only move because of the branch. A number going up is fine and needs nothing. Nothing is committed, so two branches never conflict over a count, and nothing on main has to catch up after a merge.

The check gets the base's counts from the first of three places that has them:

1. `refs/dogfood/<tree>` on origin. When a pull request passes CI, the `ci` job records the counts the behaviour job measured under the tree they were measured on. A branch that was up to date when it merged leaves main with that same tree, so the next branch finds its base's counts there. After every merge the `dogfood-counts` workflow fills in the other commits, such as a branch merged while it was behind, or a change to docs only, which CI doesn't measure. When dogfood reads the same files in a recent commit, the workflow copies that commit's counts. Otherwise it measures the new commit. Dogfood reads test files too, so a change to a test is measured. The check fetches the record into `FETCH_HEAD`, so it adds no ref to the local repository.
2. The `dogfood-baseline.json` files a commit from before the counts left git committed. Those are what the check compared against until then.
3. A build of the base, in the worktree under the temp directory that the byte check and the perf check also use, and the base's own dogfood run over its own source. This happens in the minutes after a merge, before the workflow has measured it. In CI it adds the base's install, build and dogfood to the behaviour job, several minutes, and the `ci` job records those counts too, so each main commit is built at most once.

A branch that moves a count on purpose says so in a commit message or in the pull request text, with a line the failing check prints for it:

```
Dogfood: @suss/cli internal -12
Dogfood: unfollowedCalls +3
```

A count is named the way the check prints it: a package name and a field, or a field alone for the totals. `-12` lets a count fall by up to 12, `+3` lets a ceiling rise by up to 3, and `gone` accepts a count the run no longer produces. Lines for one count add up across commits. The pull request text states the whole change from the base, so repeated lines in the text never add up, and when both a commit message and the pull request text declare the same count, the larger allowance wins. After editing the pull request text, `gh run rerun <run> --failed` rechecks it without pushing again. A count that moves further than its lines allow still fails, so a recognizer that stops firing shows up even beside a deletion someone declared.

We keep the counts because the invariants cannot see a recognizer that stops firing at some call sites and keeps firing at others. Every declared export still has its summary and every boundary still has its key. The only thing that changed is how much of the closure suss reached. The closure makes up most of the library summaries (the internal count is several times the export count), so without a guard on it, most of the run would have no guard. The internal line is where such a change shows up. If the closure stops expanding, the internal count drops to nothing while every export and every invariant still passes.

A refactor moves the internal line too, which is why it is its own line and not part of the export count. Pulling a helper out of a function raises it, and inlining one lowers it. A reviewer who reads "internal fell, exports held" knows to ask which of the two happened. When both counts were one number, there was nothing to ask.

`unfollowedCalls` is the one count that runs the other way. It counts each distinct pair of function and callee the closure couldn't resolve. A function with several caller summaries counts each unfollowed call once. `check:dogfood` fails when it rises, not when it drops. Better resolution brings it down. New code that reaches something through indirection pushes it up, and a `Dogfood:` line declares that. The classifier that decides which unfollowed calls are counted and which are background noise is documented in `packages/adapter/typescript/src/resolve/README.md`.

### Running it for the packages you changed

A complete run takes minutes on every core. While you work on one package, run dogfood for that package alone, and repeat the option for each further one:

```sh
node scripts/dogfood.mjs --package @suss/checker --package packages/adapter/ruby
npm run check:dogfood
```

A package is given by its name or its directory. The counts of the packages it reads are the same as in a complete run, because it still looks for calls into every `@suss/*` package. It doesn't pair the summaries or run the checker over them, since the other side of most pairs is in a package it didn't read, and it leaves out the third invariant for the same reason. `check:self` needs a complete run.

The counts file lists the packages the run was asked for. `check:dogfood` then compares only those, leaves out the totals, and says so. It fails when a package it was asked for has counts at the base and none in this run. The counts of a partial run are never recorded under `refs/dogfood`.

A change to an adapter or a pack can move the counts of packages it doesn't touch. CI makes the complete run on every pull request that changes code, and compares everything.

### What this blocks, and what to do about it

A count going down fails the build. We want that, and it means the ordinary changes below fail until you act on them:

| What you did | What to do |
|---|---|
| Deleted an export or folded two helpers into one | Add the `Dogfood:` lines the check prints to a commit message or to the pull request text |
| Inlined a private helper, or moved one behind a call the closure cannot follow | Same. The internal line drops and the export line stays put |
| Moved an export from one package to another | Same, for the losing package. The gaining package's line rises and needs nothing |
| Narrowed a recognizer that was over-firing | Same. Be careful with this case, since the numbers look identical to a regression |
| Renamed a package in place | Nothing. Packages are keyed by directory, so the rename looks like one package whose name changed |
| Moved a package to a different directory | Declare what the totals lose, if anything. The old path leaves and the new one enters, and the totals catch what the move lost |
| Added code that calls a method on an interface nothing wires up | Same, and this one raises `unfollowedCalls` instead of lowering a count. Check the new gaps look the way you expect before you declare them |

The `Dogfood:` lines show up in the pull request's commits or text, and that is where a reviewer reads them. A drop nobody can explain is the warning sign. Only a line in a commit on the branch or in the pull request text lets a count fall, so a drop cannot get through without someone seeing it.

### Its relationship to `check:self`

`scripts/checkSelf.mjs` is the other place suss runs on itself, and the two check different things. The dogfood run measures how much of its own source suss can see at all, across every package in this repo. `check:self` reads the summaries the dogfood run wrote and runs the CLI's `check --intent` against the documents under `intent/`, to see whether the exports those documents describe still do what they say. Both fail the build. `check:self` goes deep on the exports someone wrote intent for, and the dogfood run covers the whole workspace in breadth. Because `check:self` reads the dogfood output, it runs after the dogfood run, in the same CI job.

## What's still out of scope

- **Dynamic `import()`.** The CLI reaches nineteen packages only through `BUILTIN_FRAMEWORKS`, a record of `() => import("@suss/framework-…")` thunks. `packageImport` walks static named and default imports, so none of those loads becomes a consumer edge.
- **Re-export provenance.** `@suss/behavioral-ir` re-exports six `@suss/ir-core` exports. A consumer's boundary key uses the specifier it imported from, so the barrel's copy of the provider pairs and the original in `ir-core` does not.
- **Namespace imports.** We don't track `import * as X from "pkg"` on the consumer side yet.
- **Declarative-data packs.** The framework packs (ts-rest, Express, Fastify, React, React Router, Apollo) each export a single factory that returns a `PatternPack` data structure. Their public API is small by design: one summary per pack, each with a minimal body. That is correct, because a pack is data and has little behaviour. The package count counts them as analysed, not as substantive.

## The in-process API holds up

You feed two discovery variants from one pack into the adapter, and paired provider and consumer summaries come out. The original three-experiment dogfood showed the same thing. One friction is left. `PatternPack` still requires `languages`, `terminals` and `inputMapping`, even for a pack that doesn't use several of them. Defaults on the type would cut that boilerplate for one-off use.

## Follow-ups tracked

These are on the backlog and not part of this work:

1. Treat a dynamic `import()` as a consumer-side edge, so that suss can see a plugin registry of import thunks as a dependency.
2. Follow a re-export back to the package that declares the function, so a barrel does not hide the original provider.
3. Namespace imports (`import * as X`) and pattern exports (`./utils/*`).
4. Defaults on `PatternPack` to reduce scaffolding friction.
