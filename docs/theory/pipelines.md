---
title: Pipelines
description: Trace extract, contract, check and ask end to end, with a run at each stage to compare your own output against.
---

# Pipelines

Say a run gave you something you didn't expect: a summary without any branches in it, or a route that didn't pair with anything. Nearly always, one step between your files and the output is the cause, and you should be able to find that step without reading the source.

Each command below is traced end to end, with a run at every stage for you to compare yours against:

| Command | What it does | Section |
|---|---|---|
| `suss extract` | turns a project into `BehavioralSummary[]` | [`suss extract`](#suss-extract) |
| `suss inspect` | renders summaries for people to read | [`suss inspect`](#suss-inspect) |
| `suss check` | pairs providers with consumers and emits findings | [`suss check`](#suss-check) |
| `suss contract --from openapi` | turns an OpenAPI 3.x document into summaries | [`suss contract --from openapi`](#suss-contract-from-openapi) |
| `suss contract --from cloudformation` | turns a CloudFormation or SAM template into summaries | [`suss contract --from cloudformation`](#suss-contract-from-cloudformation) |

[Architecture](/theory/architecture) has the static package picture, and [Cross-boundary checking](/why/cross-boundary-checking) explains what a finding means.

## `suss extract`

`suss extract` turns a project into `BehavioralSummary[]`.

### How it works

The CLI parses the flags and hands off. `@suss/adapter-typescript` builds a ts-morph `Project` from the given `tsconfig`, walks the source files, and looks for discovery matches from each pack it was given. A discovery match identifies one code unit: a handler, a client call site, a loader.

Each matched unit then goes through the five extraction steps in [Extraction algorithm](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/extraction-algorithm.md). The adapter finds the terminals, enumerates the paths that reach each one, reads the conditions along each path, turns those conditions into predicates, and assembles a branch. It reads the contract too, when the pack declares one.

What comes out per unit is a `RawCodeStructure`: plain data without AST references, ready to be serialized or tested against a fixture.

`@suss/extractor.assembleSummary` then normalizes each `RawCodeStructure` into a `BehavioralSummary`. It wraps un-decomposed conditions as `opaque`, and records a gap wherever the contract and the code disagree, or wherever a return didn't match any terminal pattern. Then it assesses confidence and assembles the summary.

The CLI collects the array, parses it back through the IR validator as a sanity check, and writes it to disk.

Python, Ruby, Go and Rust take the same route through `@suss/adapter-python`, `@suss/adapter-ruby`, `@suss/adapter-go` and `@suss/adapter-rust`. They parse with tree-sitter instead of ts-morph, and emit the same `RawCodeStructure`. `--lang` says which one to use, and when you leave the flag off, suss works it out from what the directory contains.

### A run with `--explain`

<!-- suss:unchecked it runs against gothinkster/node-express-realworld-example-app, which this repository does not check in -->

Here it is over an Express and Prisma API, [gothinkster/node-express-realworld-example-app](https://github.com/gothinkster/node-express-realworld-example-app), with `--explain` to print the counts behind the total:

```bash
suss extract -p tsconfig.app.json -f express -f axios -f prisma --explain -o summaries/code.json
```

```
  Where these came from:
    26  files in the tsconfig
    13  files read
     7  files importing express
    21  boundaries recognized by express
    21  summaries from express
    21  of those, summaries saying what express does
     0  files importing axios
     0  boundaries recognized by axios
     0  summaries from axios
     0  of those, summaries saying what axios does
    12  files importing @prisma/client
    21  unit bodies prisma could look inside
    79  effects prisma recognized

Pack health (1):
  no-files  axios  axios is installed and this run has no file that imports it, directly or through a module of the project's own. Either this code does not use the library, or it reaches it some way the import gate does not follow.
```

Above that, `extract` prints one success line, `Wrote 52 summaries to <path> in 1.48s`, with the absolute path of the file it wrote and an elapsed time that moves from run to run.

Read the funnel from the top. 26 files were in the tsconfig, and 13 survived the pre-filter, which skips a file when it doesn't import anything a pack is looking for. Seven of those import express, and express found 21 routes in them.

The axios column is all zeroes because this repository lists axios in its `package.json` and never calls it. Any pack that doesn't find anything prints a column like that. Pack health says the same thing in one line.

Prisma doesn't discover any boundaries itself, because it's made of recognizers. It looked inside the 21 units express found, and recognized 79 database calls in them.

### Timing

`--timing` shows where the time went, one row per phase, ordered by cost. The milliseconds differ on every run, and the rows below a millisecond swap places. Read the shares rather than the numbers:

```
Timing:
     360ms   41.6%  preFilter
     355ms   41.1%  extract per-file
      82ms    9.5%  expandReachableClosure
      34ms    3.9%  loadImportGraphs
      16ms    1.9%  lazyProjectInit
       6ms    0.7%  mountPrefix
       5ms    0.6%  enrichRethrows
       2ms    0.2%  readTsconfigFileList
       2ms    0.2%  stampGraphqlClientRefs
       1ms    0.2%  deriveBoundaryEffects
       1ms    0.1%  stampModuleImports
       0ms    0.0%  synthesizeSubUnits
       0ms    0.0%  liftSchemasOntoDocuments
       0ms    0.0%  expandWrapperCallers
       0ms    0.0%  project.getSourceFiles
       0ms    0.0%  cache.merge
       0ms    0.0%  cache.write
       0ms    0.0%  emitLibraryEnvReadMarkers
       0ms    0.0%  warmExportChains
       0ms    0.0%  cache.lookup
     865ms  100.0%  total
  cache: miss (no-manifest)
```

In this run, deciding which files a pack could match costs about as much as extracting from the files that pass. The pre-filter reads the imports of all 26 files.

When a file's own imports don't mention anything a pack looks for, the pre-filter also follows that file's re-export chains, because a local barrel file can re-export the package a pack is looking for.

The last line says whether the run reused a previous one. `--no-cache` forces the miss shown here.

### Flow diagram

The same run as a sketch, from the command down to the file it writes:

```
User
 │  suss extract -p tsconfig.json -f ts-rest -o out.json
 ▼
@suss/cli
 │
 ▼
@suss/adapter-typescript
 │  build ts-morph Project from tsconfig
 │
 │  for each source file:
 │    for each pack (ts-rest, axios, …):
 │      discovery.patterns → matched code units
 │      for each unit:
 │        run the 5 extraction steps (terminals, paths, conditions,
 │                                    predicates, assembly)
 │        produce RawCodeStructure
 │        │
 │        ▼
 │      @suss/extractor.assembleSummary(raw)
 │        wraps opaque predicates, detects gaps, assesses confidence
 │        ▼
 │      BehavioralSummary
 │
 ▼
BehavioralSummary[] → write out.json
```

The whole pipeline depends on the split between the two. The adapter does everything that touches the AST, and the extractor never sees a node.

Adding a language means writing a new adapter that emits `RawCodeStructure`, and the extractor doesn't change. Python, Ruby, Go and Rust were added that way.

## `suss inspect`

`suss inspect` renders summaries for people to read.

`suss inspect summaries.json` loads the file and runs it through `safeParseSummaries`. Malformed JSON fails there with a path-pointed error, before anything renders. Then it formats each summary as a tree of transitions with their conditions, outputs and gaps.

Here is one summary out of a three-summary file, with the other two cut:

```
src/handler.ts
└─ GET /invoices/{id}  (ts-rest handler | line 8)
     Contract: 200, 404, 500
       if  !findInvoice()
         -> 404 { error }
           + src/db.findInvoice →
       elif  findInvoice().voidedAt
         -> 200 { id, total, state }
           + src/db.findInvoice →
       else
         -> 200 { id, total, state }
           + src/db.findInvoice →

       !! Declared response 500 is never produced by the handler
```

### Notation

Three things in that block are notation, and they appear in every rendering:

| Notation | What it is |
|---|---|
| a line starting `+` | an **effect**: something the branch does besides producing its output |
| a **Reaches** block | what a handler touches through something it calls: a store, a bus or another service |
| a line starting `!!` | a **gap**: something suss couldn't work out, written down where you can see it |

`+ src/db.findInvoice →` says each branch calls `findInvoice`, since the call runs before the handler decides which one to take. The arrow says that callee has a separate summary in the same run.

The name has a path in front when the callee is in another file, as in `src/db.findInvoice` instead of plain `findInvoice`. A query the branch runs itself prints the same way, as `+ reads postgresql:invoices`.

A **Reaches** block appears under a handler when something it calls touches a store, a bus or another service. `reads postgresql:invoices  through findInvoice` says the read happens inside `findInvoice`. You see what a request touches without reading down the chain of calls.

The gap in this block is the contract promising a 500 that the handler never produces. Gaps separate "there is nothing here" from "suss couldn't tell". An empty answer is an all-clear only when it doesn't come with a gap.

### Comparing two runs

`suss inspect --diff before.json after.json` and `suss inspect --dir summaries/` are variants over the same load-and-parse plumbing:

| Command | Built on | What it shows |
|---|---|---|
| `suss inspect --diff before.json after.json` | `diffSummaries` | added, removed and changed transitions per summary pair |
| `suss inspect --dir summaries/` | `pairSummaries` | which summaries face which, and which ones didn't match anything |

<!-- suss:unchecked the two summary files it compares are a sketch, so there is nothing on disk to run it over -->

Use `--diff` on a pull request. Add one branch to an Express route so admins get an extra field, read the route again into `after/api.json`, then compare it against the file from before the change:

```bash
suss inspect --diff before/api.json after/api.json
```

```
1 boundary changed: 2 outcomes.

~ serves GET /users/{id}  src/routes/users.ts::get  (2 outcomes)
  outcomes
    + responds 200 { id, name, role, admin }  when  db.findById() && db.findById().role === "admin"
    ~ was  responds 200 { id, name, role }  when  db.findById()
      now  responds 200 { id, name, role }  when  db.findById() && !(db.findById().role === "admin")

Changes by file

src/routes/users.ts
  ~ get
```

One added `if` made two changes. The admin case is new, and the plain 200 is the same response under a narrower condition: it's now the case where the user exists and isn't an admin.

A `~` line is a path that moved. When the status and the test stayed the same, it prints as one line, with a marker on each field of the body that moved:

| Marker | Field |
|---|---|
| `-` | a field that went |
| `+` and its type | a field that arrived |
| `~` with both types | a field whose type changed |

Anything else prints as a `was` line and a `now` line.

### Diff report layout

The report is organized by boundary. It opens with how many boundaries moved and how many of their outcomes and effects went with them, then gives one block per route, queue consumer or Lambda.

Inside a block, `outcomes` is what it returns and under what test, and `effects` is what a request touches on its way through. A line such as `+ reads postgresql:users  through loadUser` means this route now gets to a table it didn't before, whichever function down the chain does the reading.

The files with units that moved come last. A unit's own lines are written out when there are a few of them, and counted when there are more.

A handler is paired with the one before it by its route. So a renamed handler on the same route pairs, and a route that moved to another path prints as removed and added.

A client is paired by its own name under the route it calls, since several callers share one route. Its key reads `client:GET /pet/{petId}::getPetById`.

### Parse errors

All three modes share one failure path. If `safeParseSummaries` reports issues, the CLI prints `Invalid summary file <path>: <issue paths>`, exits non-zero, and doesn't render anything.

## `suss check`

`suss check` pairs providers with consumers and emits findings.

<svg class="suss-diagram" viewBox="0 0 660 356" role="img" aria-labelledby="check-title check-desc">
  <title id="check-title">How a folder of summaries becomes findings</title>
  <desc id="check-desc">Every summary in the folder is grouped by its boundary key and by whether it provides or consumes. Groups holding both sides become pairs, which run through seven independent checks. Groups holding one side are reported as waiting for a counterpart.</desc>

  <defs>
    <marker id="check-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path class="arrow-head" d="M0,1 L7,4 L0,7 Z" />
    </marker>
  </defs>

  <text class="axis" x="330" y="14" text-anchor="middle">summaries/</text>
  <rect class="box-data" x="150" y="24" width="80" height="30" rx="5" />
  <text class="label-mono" x="190" y="43" text-anchor="middle">api.json</text>
  <rect class="box-data" x="240" y="24" width="80" height="30" rx="5" />
  <text class="label-mono" x="280" y="43" text-anchor="middle">web.json</text>
  <rect class="box-data" x="330" y="24" width="90" height="30" rx="5" />
  <text class="label-mono" x="375" y="43" text-anchor="middle">stripe.json</text>
  <rect class="box-data" x="430" y="24" width="80" height="30" rx="5" />
  <text class="note" x="470" y="43" text-anchor="middle">and so on</text>

  <line class="arrow" x1="330" y1="54" x2="330" y2="76" marker-end="url(#check-arrow)" />

  <rect class="box" x="140" y="82" width="380" height="56" rx="6" />
  <text class="label" x="330" y="102" text-anchor="middle">Group every summary by the boundary it describes</text>
  <text class="note" x="330" y="119" text-anchor="middle">the key is (method, path) for HTTP, and each summary is</text>
  <text class="note" x="330" y="133" text-anchor="middle">either the side that provides it or the side that calls it</text>

  <line class="arrow" x1="260" y1="138" x2="220" y2="176" marker-end="url(#check-arrow)" />
  <line class="arrow" x1="400" y1="138" x2="490" y2="176" marker-end="url(#check-arrow)" />

  <rect class="box" x="30" y="182" width="380" height="40" rx="6" />
  <text class="label" x="220" y="200" text-anchor="middle">Both sides present</text>
  <text class="note" x="220" y="215" text-anchor="middle">one pair per group</text>

  <rect class="box" x="430" y="182" width="210" height="40" rx="6" />
  <text class="label" x="535" y="200" text-anchor="middle">One side only</text>
  <text class="note" x="535" y="215" text-anchor="middle">reported, not compared</text>

  <line class="arrow" x1="220" y1="222" x2="220" y2="244" marker-end="url(#check-arrow)" />

  <rect class="box" x="30" y="250" width="380" height="70" rx="6" />
  <text class="label" x="220" y="269" text-anchor="middle">Seven checks, each reading only this pair</text>
  <text class="note" x="220" y="286" text-anchor="middle">statuses in both directions, sub-cases within a status, body</text>
  <text class="note" x="220" y="300" text-anchor="middle">fields, misread fields, the contract, and semantic bridging</text>
  <text class="note" x="220" y="314" text-anchor="middle">they don't see each other's findings</text>

  <line class="arrow" x1="220" y1="320" x2="220" y2="340" marker-end="url(#check-arrow)" />
  <text class="label" x="220" y="352" text-anchor="middle">Findings</text>
</svg>

The CLI loads the files through `safeParseSummaries`, the same validation path `inspect` uses, then calls `checkPair(provider, consumer)`. That runs seven independent check functions one after another and concatenates their findings.

### The seven checks

| Check | What it asks |
|---|---|
| `checkProviderCoverage` | Does the consumer handle every status code the provider produces? It also looks at sub-cases within one status, where the provider's branches are told apart by a predicate the consumer never tests. |
| `checkResponseMisread` | Does a consumer path read a body field off a response that doesn't include it, without anything on that path to tell that response apart from the one that does? The read comes back undefined and doesn't throw. |
| `checkConsumerSatisfaction` | Does the consumer handle status codes the provider never produces? Those are dead branches. |
| `checkContractConsistency` | Is the handler's behavior consistent with the contract attached to it, a ts-rest `responses` block or an OpenAPI schema? |
| `checkConsumerContract` | Does the consumer read fields the declared contract never promised? |
| `checkBodyCompatibility` | Do the consumer's body-field reads line up with the bodies the provider produces, per status? |
| `checkSemanticBridging` | Does the provider produce a distinguishing literal or a field-presence discriminator that the consumer collapses into one branch? |

Each check is pure over `(provider, consumer)`, emits `Finding[]`, and runs without reference to the other six. The findings are then rendered, human-readable or JSON, and the exit code comes from `--fail-on`: `error`, `warning`, `info` or `none`.

### A folder of summaries

`suss check --dir summaries/` is the same flow with a step in front. `pairSummaries` groups every summary by its boundary key, and by its role from `BOUNDARY_ROLE[kind]`.

It produces matched pairs, plus buckets of unmatched providers, unmatched consumers, and summaries that didn't take part. `checkPair` runs on each matched pair.

<!-- suss:unchecked it runs against gothinkster/node-express-realworld-example-app, which this repository does not check in -->

Over the same Express and Prisma API, with the schema read into the same folder by `suss contract --from prisma src/prisma/schema.prisma -o summaries/prisma.json`:

```bash
suss check --dir summaries/
```

```
Compared 7 of 37 boundaries.

  20 provider-side boundaries have no client to compare against.
  10 boundaries didn't have anything to pair with. suss didn't check anything across them.
  Run the same command with --all to list them.

1 other summary is internal code without a boundary. It doesn't pair with anything.

────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  Comment declares "articleId" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "articleId" off a record it already fetched.
  provider: src/prisma/schema.prisma::Comment (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::Comment (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  Comment declares "authorId" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "authorId" off a record it already fetched.
  provider: src/prisma/schema.prisma::Comment (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::Comment (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  _ArticleToTag declares "A" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "A" off a record it already fetched.
  provider: src/prisma/schema.prisma::_ArticleToTag (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::_ArticleToTag (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  _ArticleToTag declares "B" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "B" off a record it already fetched.
  provider: src/prisma/schema.prisma::_ArticleToTag (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::_ArticleToTag (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  _UserFavorites declares "A" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "A" off a record it already fetched.
  provider: src/prisma/schema.prisma::_UserFavorites (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::_UserFavorites (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  _UserFavorites declares "B" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "B" off a record it already fetched.
  provider: src/prisma/schema.prisma::_UserFavorites (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::_UserFavorites (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  _UserFollows declares "A" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "A" off a record it already fetched.
  provider: src/prisma/schema.prisma::_UserFollows (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::_UserFollows (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  _UserFollows declares "B" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "B" off a record it already fetched.
  provider: src/prisma/schema.prisma::_UserFollows (src/prisma/schema.prisma:1)
  consumer: src/prisma/schema.prisma::_UserFollows (src/prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
8 findings: 0 error, 8 warning, 0 info

suss met a call it could not follow in 19 units, of 59, so those are described in part. `suss inspect` says which calls.
```

### Reading the output

The seven boundaries compared are the four Prisma models and the three tables Prisma adds for many-to-many relations, each against every query that reads or writes it.

The 20 uncompared providers are the HTTP routes. Their callers are in the front end for this API, in another repository.

Nine of the ten that didn't pair with anything are `function-call:reachable` helpers: functions that a route or the seed script reaches but that aren't imported anywhere. They don't have a boundary key to pair by. The tenth is the `app.use` call in `main.ts`.

Each of those lines gives a different reason suss didn't compare anything, and the run reports each one separately. The eight warnings are foreign-key columns that code writes but never selects or filters on.

### Stores, queues and configuration

`pairSummaries` pairs a queue the way it pairs a route, by the key its semantics declares: the bus and the channel for a queue, the path for a route. A store and a runtime's configuration don't declare a key. They come back from `pairSummaries` as `unnamedBoundary`.

Stores and runtime configuration each have a separate pass. Each pass records what it compared into the same `pairs` list. The message-bus pass reports a queue that didn't pair as an orphan finding.

`checkAll` then drops what those passes compared or reported from the unmatched lists. One table is never reported as compared and unpaired in the same run.

### Pairing rules

A boundary's **semantics** is what kind of meeting point it is: a REST route, a GraphQL field, a queue subject, a database table. Each kind declares two things: the key its two sides pair by, and what counts as those two sides agreeing.

The pairing code gets both from the semantics and doesn't branch on the protocol. Adding a kind of boundary never touches it. See [Boundary semantics](/theory/boundary-semantics).

## `suss contract --from openapi`

`suss contract --from openapi` turns an OpenAPI 3.x document into `BehavioralSummary[]` marked `confidence.source: "derived"`. The output is in the same form `suss extract` produces, and it pairs with extracted consumers.

`@suss/contract-openapi` walks every `(path, operation)` in the document. For each operation it emits one handler summary with one transition per declared response. Each transition has the status code, plus the body schema converted to a `TypeShape`.

The summary gets two markings:

| Marking | Why |
|---|---|
| `metadata.http.declaredContract` | so `checkContractConsistency` can cross-check a provider you extract later |
| `confidence.source: "derived"` | so a downstream reader can tell where it came from |

<!-- suss:unchecked the command that writes the file it reads is in the prose above rather than in a block, so there is nothing to run first -->

Over the Petstore document in `examples/petstore-axios-openapi`, `suss contract --from openapi openapi.json -o out/provider.json` writes 19 summaries, one per operation. Reading them back:

```bash
suss inspect out/provider.json
```

The first two of the nineteen, with the rest cut:

```
openapi:examples/petstore-axios-openapi/openapi.json
├─ PUT /api/v3/pet  (openapi handler | line 40)
│    Contract: 200, 400, 404, 422, default
│      -> 200 { id, name, category, photoUrls, ... }
│      -> 400
│      -> 404
│      -> 422
│      -> default
│
├─ POST /api/v3/pet  (openapi handler | line 79)
│    Contract: 200, 400, 422, default
│      -> 200 { id, name, category, photoUrls, ... }
│      -> 400
│      -> 422
│      -> default
```

The run ends with `19 summaries.` When a route goes missing, compare that number against the operation count in your own document.

### Reading the output

The lines without a shape after the status are the responses Petstore declares without a schema. They still become transitions, because a caller has to handle a 400 whether or not anybody wrote down what's in it.

Each path starts with `/api/v3`, the path of the document's `servers` URL, because a client calls the operation under that prefix.

The summaries came out of a document rather than out of source. So the line is the line in `openapi.json` where the operation is declared, and the label in front gives the document's path from the top of the repository.

The CLI writes the result to disk after round-tripping it through `safeParseSummaries`, to catch any drift in the structure.

## `suss contract --from cloudformation`

This is the most layered of the contract readers, because one physical API can be written several ways in CloudFormation, and all of them should produce the same summaries. It has three layers, kept separate on purpose:

| Layer | Package | What it does |
|---|---|---|
| Parsing | `@suss/manifest-aws` | turns the raw template, a file on disk, into plain data, and resolves CloudFormation's intrinsic YAML tags. It is shared with the manifest-driven framework packs. |
| Manifest reader | `@suss/contract-cloudformation` | walks the parsed tree and builds normalized `RestApiConfig` and `HttpApiConfig` values. It is pure grouping. |
| Resource semantics | `@suss/contract-aws-apigateway` | turns each normalized config into `BehavioralSummary[]`, with the transitions the platform injects |

### The manifest reader

The **manifest-reader** layer works out which API this is, which endpoints, which authorizer, and the CORS, throttle and integration config. That happens in `buildRestApiConfigs`, `buildHttpApiConfigs`, `readSamApiEvents`, `readSamHttpApiEvents` and `readCors`.

It handles these ways of writing an API:

- `AWS::ApiGateway::RestApi` plus `AWS::ApiGateway::Method`
- `AWS::ApiGatewayV2::Api` plus `Route` plus `Integration`
- the SAM `AWS::Serverless::Api` and `AWS::Serverless::HttpApi` shorthand
- SAM `Events.Api` and `Events.HttpApi` blocks
- an inline OpenAPI body on a RestApi

### The resource-semantics layer

The **resource-semantics** layer adds the transitions the platform injects:

| Comes from | Transition |
|---|---|
| an authorizer | 401 and 403 |
| an API key | 403 |
| a request validator | 400 |
| a throttle | 429 |
| the integration | 502 and 504 |
| CORS | an OPTIONS preflight |

That logic is `restApiToSummaries` and `httpApiToSummaries` in `@suss/contract-aws-apigateway`, which you can use without the CloudFormation reader. So a hand-authored API Gateway path without any CloudFormation involved would go straight into the semantics layer.

When the manifest has an inline OpenAPI body, the CloudFormation reader hands that part to `@suss/contract-openapi` instead.

### A run over a SAM template

Over the SAM template in `fixtures/aws-lambda`:

<!-- suss:example fixtures=aws-lambda -->

```bash
suss contract --from cloudformation fixtures/aws-lambda/template.yaml -o cfn.json
suss inspect cfn.json
```

That template gives 31 summaries, and `inspect` prints all of them, about a hundred lines. Six are routes, and each looks like this:

<!-- suss:excerpt -->

```
cloudformation:fixtures/aws-lambda/template.yaml:ListWidgetsFunction:List
└─ GET /widgets  (apigateway handler | line 0)
     Contract:
       if  aws:apigateway:status-504
         -> 504  !! undeclared
       elif  aws:apigateway:status-502
         -> 502  !! undeclared
```

Neither status is in the Lambda. API Gateway produces the 504 on an integration timeout and the 502 on an integration failure, and a caller receives both the same as any other response. The template is the only place they're written down, and this reader exists to read them from there.

`Contract:` is empty because this route doesn't declare any responses. `!! undeclared` on each line says the same thing from the other side: the declaration never mentions the status.

The other 25 are the template's own resources, printed as one tree under the template's name. Here is where that tree starts:

<!-- suss:excerpt -->

```
cloudformation:fixtures/aws-lambda/template.yaml
├─ runtime-config:ConfirmTokenFunction  (cloudformation library | line 17)
│
├─ runtime-config:ListWidgetsFunction  (cloudformation library | line 28)
│
├─ runtime-config:WidgetItemFunction  (cloudformation library | line 40)
```

and where it ends:

<!-- suss:excerpt -->

```
├─ MixedTriggerFunction.Drain → aws_sqs JobsQueue  (cloudformation consumer | line 162)
│
└─ MixedTriggerFunction.Sweep → eventbridge schedule:MixedTriggerFunction.Sweep  (cloudformation consumer | line 162)

31 summaries.
```

A Lambda becomes a `library` summary for the environment the template gives it, printed as `runtime-config:<function>`, and a queue becomes one too. The wiring between them becomes a `consumer` summary that says which function reads which queue.

One of those reads `OrderIndexerFunction.Orders → aws_sqs default#order.placed`. The template routes that EventBridge subject into a queue, and that queue feeds that Lambda. The reader followed the rule to the queue and on to the function.

The rule's delivery into each queue is a separate summary, `OrderPlacedRule.indexer#order.placed`, which `writes bus:aws_sqs OrderIndexerQueue`.

Each summary's line is the line its resource starts on. The `31 summaries.` line at the end is the count to check when a resource you expected goes missing.

### Layer design

The three layers, and why each one is separate:

<svg class="suss-diagram" viewBox="0 0 660 316" role="img" aria-labelledby="cfn-title cfn-desc">
  <title id="cfn-title">The three layers of the CloudFormation reader</title>
  <desc id="cfn-desc">A template is parsed once into plain data, grouped into normalized API configurations, then turned into summaries with the statuses API Gateway itself produces. Each layer lives in its own package so the layer above it can be reached without the layers below.</desc>

  <defs>
    <marker id="cfn-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path class="arrow-head" d="M0,1 L7,4 L0,7 Z" />
    </marker>
  </defs>

  <rect class="box-data" x="215" y="8" width="230" height="30" rx="6" />
  <text class="label-mono" x="330" y="27" text-anchor="middle">template.yaml</text>
  <line class="arrow" x1="330" y1="38" x2="330" y2="58" marker-end="url(#cfn-arrow)" />

  <rect class="box" x="120" y="64" width="420" height="56" rx="6" />
  <text class="label" x="330" y="84" text-anchor="middle">Parse the template</text>
  <text class="note" x="330" y="101" text-anchor="middle">a file becomes plain data, resolving CloudFormation's own tags</text>
  <text class="label-mono" x="330" y="116" text-anchor="middle">@suss/manifest-aws</text>
  <line class="arrow" x1="330" y1="120" x2="330" y2="140" marker-end="url(#cfn-arrow)" />

  <rect class="box" x="120" y="146" width="420" height="70" rx="6" />
  <text class="label" x="330" y="166" text-anchor="middle">Group it into one shape per API</text>
  <text class="note" x="330" y="183" text-anchor="middle">a REST API, an HTTP API, and the SAM shorthand for either</text>
  <text class="note" x="330" y="198" text-anchor="middle">each normalizes to the same config</text>
  <text class="label-mono" x="330" y="213" text-anchor="middle">@suss/contract-cloudformation</text>
  <line class="arrow" x1="330" y1="216" x2="330" y2="236" marker-end="url(#cfn-arrow)" />

  <rect class="box" x="120" y="242" width="420" height="70" rx="6" />
  <text class="label" x="330" y="262" text-anchor="middle">Say what the gateway returns</text>
  <text class="note" x="330" y="279" text-anchor="middle">401 and 403 from an authorizer, 429 from a throttle, 504 on timeout:</text>
  <text class="note" x="330" y="294" text-anchor="middle">statuses your handler never writes and your caller still receives</text>
  <text class="label-mono" x="330" y="309" text-anchor="middle">@suss/contract-aws-apigateway</text>

  <line class="seam" x1="548" y1="242" x2="652" y2="242" />
  <text class="note" x="652" y="233" text-anchor="end">usable alone,</text>
  <text class="note" x="652" y="261" text-anchor="end">without a template</text>
</svg>

See [Contract sources](/packs/contract-sources) for the reasoning behind this split and the opaque-predicate naming convention for transcribed external contracts.

## Internal: `RawCodeStructure` → `BehavioralSummary`

`assembleSummary` runs one level below `suss extract`. It reads the raw branches and produces one `Transition` per branch.

Structured predicates pass through. A condition it couldn't take apart is wrapped as `opaque`, which keeps the source text and marks the branch as one suss read but didn't understand.

Each transition gets an ID built from `(function, terminal kind, status, conditionHash)`. Because the condition is hashed into the ID, reordering two branches doesn't change anything, and rewriting one condition counts as a change. The `--diff` in the `suss inspect` section shows that behaviour.

### Gaps and confidence

Then it looks for gaps, and there are two kinds:

| Gap | What it means | What it describes | The checker reports it as |
|---|---|---|---|
| `unhandledCase` | The contract and the code disagree, in either direction: a declared response the handler never produces, or a produced response the contract never declared. | the code | error |
| `unreadOutcome` | A `return` didn't match any of the pack's terminal patterns. suss couldn't tell what that path produces. | what suss could read | info |

An `unreadOutcome` gap forces confidence to `low`. The checker reports it as info, because failing a build over what the analyzer couldn't read would punish working code.

Without an `unreadOutcome` gap, confidence comes from the ratio of opaque predicates to structured ones. Finally it assembles the summary object, nesting any HTTP-scoped metadata under `metadata.http.*` per the [boundary-semantics](/theory/boundary-semantics) namespacing convention.

Every step here is pure over `RawCodeStructure` and testable by itself. The extractor test suite runs in milliseconds and doesn't depend on the compiler.

## Internal: cross-boundary pairing

Before `suss check --dir` runs `checkPair`, it has to work out which summaries face each other. `pairSummaries` does that in three passes.

1. **Bucket each summary.** `pairingKey(binding)` gives the bucket, and `BOUNDARY_ROLE[summary.kind]` then says which side it's on. A summary that can't be bucketed goes to `unmatched.unpairable`, with a reason.
2. **Within a bucket, decide the rest.** Sharing a key isn't enough: two REST sides can share a normalized path and use different methods, and two message-bus sides can share a subject and use different buses. `semanticsAgree` decides that, per semantics variant.
3. **Collect what's left.** A key that has providers and no consumers populates `unmatched.providers`, and the other way round for `unmatched.consumers`.

`BOUNDARY_ROLE` puts each kind of summary on one side:

| Side | Summary kinds |
|---|---|
| provider | handler, loader, action, middleware, resolver, worker, component, hook |
| consumer | client, consumer |

The reasons a summary goes to `unmatched.unpairable`:

| Reason | When |
|---|---|
| `noBoundary` | the summary has no boundary binding at all |
| `unnamedBoundary` | the binding's semantics doesn't declare a key |
| `unknownMethods` | the call is on what a package's function returns, as in `openGroup(..).walk()`, or on the function itself, and suss doesn't know the methods of that value |
| `unknownKind` | the summary's kind isn't one `BOUNDARY_ROLE` knows. That guard stays until the zod IR migration makes it unreachable. |

A consumer that several services all serve produces an `ambiguousProvider` finding instead of a pair, because pairing it with one of them would compare a caller against a handler it may never reach.

The result is `{ pairs, unmatched }`. `checkPair` runs on each pair, and the unmatched lists reach the CLI output. That's where the "20 provider-side boundaries have no client" line in the `suss check` run comes from.

The key function and the agreement check both come from the binding's semantics variant, imported from `@suss/ir-core`. REST buckets by path and decides the method inside the bucket, GraphQL pairs by the parent type name plus the field, and message-bus pairs by the channel's subject. See [Boundary semantics](/theory/boundary-semantics).
