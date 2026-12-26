---
title: Architecture
description: The pipeline from a source file to a behavioral summary, which package owns each step, and what the layering rules out.
---

# Architecture

suss extracts **behavioral summaries** from source code: structured descriptions of what each unit of code produces, under what conditions, with what side effects. The summary is the product. Everything downstream, the checkers and the query layers, reads summaries without knowing whether the source was TypeScript, Python, Ruby, Go or Rust.

Take this ts-rest handler:

```typescript
export const getUser = async ({ params }: { params: { id: string } }) => {
  const user = await db.findById(params.id);
  if (!user) {
    return { status: 404, body: { error: "not found" } };
  }
  return { status: 200, body: user };
};
```

It becomes two transitions. One returns 404 when `user` is null. The other returns 200 with a `User` body. Each transition records the condition that gates it and the output that follows, in a form the checker can compare against the contract on the other side.

The terms used here, such as code unit, terminal, transition and effect, are each defined once in the [Glossary](/reference/glossary).

## Boundaries

The example above is HTTP, and suss treats a boundary generally: anywhere code meets something whose other side might disagree with it.

A package export is a boundary too. You publish `parseConfig(input: string)`, somebody imports it, and the consumers are every call site in every package that imports it.

The machinery is the same either way. suss discovers the producer, discovers the consumers, extracts behavior from both, pairs the two sides and compares them. Because every summary comes out in one format, the comparisons compose, and the checker never has to ask which framework produced its inputs.

## Data flow

Extraction is a straight line with one intermediate data structure, `RawCodeStructure`, between the layer that touches the AST (the adapter) and the layer that assembles summaries (the extractor):

<svg class="suss-diagram" viewBox="0 0 660 412" role="img" aria-labelledby="pipeline-title pipeline-desc">
  <title id="pipeline-title">The extraction pipeline</title>
  <desc id="pipeline-desc">Source files pass through the language adapter, which produces RawCodeStructure. The assembly engine turns that into BehavioralSummary. The adapter is the only stage that touches an AST, and the extractor is the only stage that touches RawCodeStructure.</desc>

  <defs>
    <marker id="pipeline-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path class="arrow-head" d="M0,1 L7,4 L0,7 Z" />
    </marker>
  </defs>

  <rect class="box" x="210" y="8" width="240" height="34" rx="6" />
  <text class="label" x="330" y="30" text-anchor="middle">Your source files</text>
  <line class="arrow" x1="330" y1="42" x2="330" y2="66" marker-end="url(#pipeline-arrow)" />

  <rect class="box" x="130" y="72" width="400" height="86" rx="6" />
  <text class="label" x="330" y="94" text-anchor="middle">Language adapter</text>
  <text class="note" x="330" y="112" text-anchor="middle">reads the project through the compiler, one tsconfig at a time</text>
  <text class="note" x="330" y="128" text-anchor="middle">finds the units a pack describes, then their branches and outputs</text>
  <text class="label-mono" x="330" y="148" text-anchor="middle">@suss/adapter-typescript</text>
  <line class="arrow" x1="330" y1="158" x2="330" y2="182" marker-end="url(#pipeline-arrow)" />

  <rect class="box-data" x="210" y="188" width="240" height="34" rx="6" />
  <text class="label-mono" x="330" y="209" text-anchor="middle">RawCodeStructure</text>
  <line class="arrow" x1="330" y1="222" x2="330" y2="246" marker-end="url(#pipeline-arrow)" />

  <rect class="box" x="130" y="252" width="400" height="76" rx="6" />
  <text class="label" x="330" y="274" text-anchor="middle">Assembly engine</text>
  <text class="note" x="330" y="292" text-anchor="middle">normalizes conditions, finds gaps, scores confidence</text>
  <text class="label-mono" x="330" y="313" text-anchor="middle">@suss/extractor</text>
  <line class="arrow" x1="330" y1="328" x2="330" y2="352" marker-end="url(#pipeline-arrow)" />

  <rect class="box-data" x="210" y="358" width="240" height="46" rx="6" />
  <text class="label-mono" x="330" y="378" text-anchor="middle">BehavioralSummary[]</text>
  <text class="note" x="330" y="394" text-anchor="middle">JSON. Language and framework neutral.</text>

  <line class="seam" x1="20" y1="205" x2="130" y2="205" />
  <line class="seam" x1="450" y1="205" x2="644" y2="205" />
  <text class="note" x="20" y="196" text-anchor="start">only this stage</text>
  <text class="note" x="20" y="221" text-anchor="start">sees an AST</text>
  <text class="note" x="644" y="196" text-anchor="end">everything below</text>
  <text class="note" x="644" y="221" text-anchor="end">reads plain data</text>
</svg>

[Pipelines](/theory/pipelines) traces each CLI command through this end to end.

### Benefits of the split

The extractor never sees an AST node. It works on `RawCodeStructure`, which is plain data, and three things follow from that:

1. **The extractor is testable on hand-written input.** `assembleSummary(raw)` is a pure function. Its tests don't need a compiler, and they run in under 50ms.
2. **Adding a language means writing an adapter.** The new adapter produces `RawCodeStructure` and the extractor doesn't change. Python, Ruby, Go and Rust were added that way. An adapter also states facts about its source, and every pack declared with `@suss/recognize` runs on any adapter that states them.
3. **Pack authors touch neither.** A pack describes patterns and declarations as data.

## Packages

```
@suss/ir-core                shared IR primitives: TypeShape, boundary
    │                        bindings + boundaryKey, source locations,
    │                        confidence. Both IRs build on this; neither
    │                        depends on the other.
    │
    ├─ @suss/intent-ir       team-authored intent IR: IntentDoc (authoring),
    │     │                  IntentSummary (checkable form), IntentFinding.
    │     │
    │     ├─ @suss/contract-intent   *.intent / *.prd reader → IntentSummary
    │     │
    │     └─ @suss/checker-intent    intent ↔ code checker; also consumes
    │                                behavioral summaries.
    │
    ├─ @suss/values          a bounded evaluator: what the source pins down
    │                        about a value, with a hole for the rest
    │
@suss/behavioral-ir          zod schemas, types, parsers. Install this to
    │                        consume summaries.
    │
    ├─ @suss/extractor       assembly engine + PatternPack interface.
    │     │                  No AST access.
    │     │
    │     ├─ @suss/adapter-typescript    ts-morph-based extraction; runs
    │     │        │                     whole-program passes as rules
    │     │        ├─ @suss/datalog      small Datalog evaluator (facts,
    │     │        │                     rules, stratified negation)
    │     │        └─ @suss/resolution   language-neutral rules for following
    │     │                              a value to the function it comes
    │     │                              down to
    │     │
    │     ├─ @suss/adapter-python, @suss/adapter-ruby, @suss/adapter-go
    │     │                              tree-sitter parsers emitting the
    │     │                              same RawCodeStructure
    │     │
    │     ├─ @suss/recognize             what a pack declares its calls in,
    │     │                              and the ops over an adapter's facts
    │     │                              that run the declarations; @suss/sql
    │     │                              reads which tables a statement touches
    │     │
    │     └─ @suss/packs                 every framework, client and runtime
    │                                    pack in one install. The catalog is
    │                                    generated: see /packs/catalog
    │
    ├─ @suss/contract-*                  external spec → BehavioralSummary
    │                                    (openapi, graphql, cloudformation,
    │                                    appsync, serverless, terraform,
    │                                    wrangler, prisma, storybook,
    │                                    aws-apigateway)
    │
    ├─ @suss/checker         pairwise cross-boundary checker, over the
    │     │                  serialized IR
    │     │
    │  @suss/cli             the dispatch point: loads both artifact streams
    │     │                  (behavioral + intent) and sends each to its
    │     │                  checker
    │     │
    │  @suss/mcp             the same facts over MCP, for a coding agent
```

### Dependency rules

#### The IR packages

- `@suss/ir-core`: one peer dependency on `zod`. The primitives both IRs share (`TypeShape`, `BoundaryBinding` plus `boundaryKey`, `SourceLocation`, `ConfidenceInfo`) and the comparison primitives both checkers share (`bodyShapesMatch`). Intent and behavior describe boundaries the same way because they both build on this, and neither IR depends on the other.
- `@suss/behavioral-ir`: one peer dependency on `zod`. The runtime validators (`parseSummaries`, `safeParseSummaries`) and the generated JSON Schema all come from the zod schemas. This is what a downstream consumer installs.
- `@suss/intent-ir`: depends on `ir-core` only. The authoring schema (`IntentDoc`), the checkable form (`IntentSummary`), and `IntentFinding`, which is deliberately separate from the behavioral `Finding`: a behavioral finding is a two-sided peer comparison, and an intent finding is one-sided coverage.

#### Intent

- `@suss/contract-intent`: reader for `*.intent` and `*.prd` files. Unlike the other `contract-*` readers it produces `IntentSummary`. Intent is its own artifact stream, and the checker compares it against behavior.
- `@suss/checker-intent`: depends on both IRs, since it compares them, plus `ir-core`. It exposes one pure function, `checkIntentAgreement(intents, code)`, returning findings plus the checked and unchecked accounting. It's a peer of `@suss/checker` rather than a dependency of it.

#### Extraction

- `@suss/extractor`: depends only on the IR. It defines `RawCodeStructure` and `PatternPack`, and never imports ts-morph or any compiler API.
- `@suss/adapter-typescript`: depends on the IR, the extractor, ts-morph, `@suss/datalog` for its whole-program passes, `@suss/resolution` for the rules those passes join on, and `@suss/values`. It's the heaviest package.
- `@suss/datalog`: zero dependencies. A semi-naive Datalog evaluator with stratified negation, where rules are plain data. It doesn't refer to the IR or the AST. That keeps an analysis written against fact patterns independent of the language.
- `@suss/resolution`: a language-neutral list of Datalog rules, without a parser or any file access. The rules work out one thing, which function a value comes down to.

The resolution rules compose one hop at a time. A factory handing off to another factory, or a barrel re-exporting a wrapper, resolves without a rule written for that case.

An adapter reads source into facts (`binds`, `paramOf`, `callArg`, `reExports`, and a handful more), concatenates its own rules, and evaluates on `@suss/datalog`. When an answer comes back empty, suspect the facts before the rules.

`packages/resolution/DESIGN.md` has the fact vocabulary and the cases left unresolved on purpose, and [Value resolution](/theory/resolving-values) works through one example end to end.

#### Packs and manifests

- **Packs** depend on `@suss/extractor` for the `PatternPack` type, or on `@suss/adapter-python`, `@suss/adapter-ruby` or `@suss/adapter-go` for `PythonPack`, `RubyPack` and `GoPack`. A pack is data.
- A pack that declares the calls a library offers, the requests a client sends, a route table or a runner's test cases depends on `@suss/recognize`, which compiles the declarations and reads them through each adapter's facts.
- A pack whose discovery comes from a deploy manifest also depends on a `@suss/manifest-*` package.
- `@suss/manifest-*`: parse deploy manifests (SAM and CloudFormation templates, and the rest) into plain data. They don't depend on the IR or on any other `@suss` package.

Contract readers, which treat a manifest as a specification, and framework packs, which treat it as a discovery index, both read through the manifest packages. The parsing happens once, and neither side depends on the other.

#### Contracts, checking and the CLI

- `@suss/contract-*`: depend on the IR, plus on each other where they compose (`cloudformation` delegates to `openapi` and `aws-apigateway`). They produce `BehavioralSummary[]` from specs, manifests and schemas, and mark what they produce `confidence.source: "derived"`. See [Contract sources](/packs/contract-sources).
- `@suss/checker`: depends on the IR and on `@suss/datalog`. Pairwise comparison is a pure function over two `BehavioralSummary` values returning `Finding[]`. It doesn't touch extraction, the AST or packs, and it works on the serialized IR.
- `@suss/cli`: depends on everything, and imports the adapter dynamically so startup doesn't pay the ts-morph cost unless extraction runs. The two checkers don't depend on each other, because the CLI is the one place that loads both summary streams and sends each to its checker.

### Ownership rules

Where new behavior goes:

| Owner | What it owns |
|---|---|
| The adapter | the language specification, both the syntax and the runtime semantics the language itself defines (Promise and its prototype methods, Array prototype methods, async/await, generators). If TC39 specifies it, the adapter handles it. |
| Runtime packs | behavior the runtime defines: `setTimeout`, `setImmediate` and `process.*` for Node, `requestAnimationFrame` and the DOM APIs for a browser |
| Framework packs | framework patterns: how handlers are registered, what a response looks like, how inputs arrive |
| Client packs | consumer-side discovery: fetch call sites, axios calls, GraphQL clients |
| Contract packs | translating an external specification (an OpenAPI document, a GraphQL SDL, a CloudFormation template, a Prisma schema) into the IR |

Where a name exists in both runtimes, each runtime pack owns its own. There's no shared "language base" pack, and no pack whose only job is to translate the language specification. That work goes in the adapter.

#### Adapter scope

Two cases show where the line is. First, the unit-body walkers descend into nested function expressions and arrows, such as Promise executors and `.then` callbacks. Recognizers and effects inside them attach to the enclosing unit. Second, a `.then` callback's first parameter binds to the resolved value of the upstream promise.

A pack-declared sub-unit boundary is the one opt-out, where the walker stops so the sub-unit's behavior lands on a separate summary. The argument for drawing the line there is in a proposal: [Adapter owns the ECMAScript spec](https://github.com/nimbuscloud-ai/suss/blob/main/design/proposals/adapter-ecmascript-spec.md).

### `PatternPack` for client packs

`PatternPack` was designed around provider-side extraction. A client pack declares its requests with `httpRequests` under `requestRecognizers` and leaves `discovery` empty, and it still has to fill in the provider's fields:

| Field | Why it doesn't fit a client |
|---|---|
| `inputMapping` | It doesn't apply to a client, because a client doesn't receive framework-structured input. |
| `returnStatement` and `throwExpression` | They're boilerplate every client pack repeats. |
| `contractReading` | It applies only to providers, and is at the top level anyway. |

Splitting `PatternPack` into provider and client sub-interfaces, with defaults for the client terminals, is the fix. Leave it while there are three client packs for TypeScript, and split it once a fourth ships and the boilerplate has become a pattern.

## The extraction algorithm

For each code unit the adapter runs four independently testable steps, then assembles them:

1. **Terminal discovery.** Use the pack's patterns to find every AST node that produces observable output.
2. **Path enumeration.** The path engine enumerates every entry-to-terminal control-flow path over the function's structured statements (`if`/`else`, `switch`, loops, `try`/`catch`, `break`/`continue`) and produces one condition list per path. Facts that can't be decided statically, such as which loop iteration ran or which statement threw, become opaque conditions. The few shapes the engine declines degrade to enclosure conditions plus an explicit unmodeled-control-flow marker.
3. **Expression-level condition collection.** Ternaries, `&&` and `||` short-circuits, and conditions inside nested callbacks are read below the statement level and appended to each path's list.
4. **Condition expression parsing.** Decompose each condition into a structured `Predicate`, resolving subjects through the symbol table. Fall back to `opaque` where decomposition fails.

Step 5 is assembly: each entry-to-terminal path becomes one `Transition`, pairing that path's conditions with the terminal's output. [Extraction algorithm](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/extraction-algorithm.md) goes through each step.

Two mechanisms run alongside and feed effects and sub-units into the same pipeline:

- **Recognizers** fire when the walker reaches a specific call or property access inside a unit. The runtime-node pack declares `setTimeout(...)` with `callbacks` and `process.env.X` with `runtimeReads`, both from `@suss/recognize`. The declarations compile to recognizers, and they attach a scheduling effect and a config-read effect to the surrounding unit.
- **Sub-units** are new code units created inside an existing one, usually a callback passed to a host function such as `setTimeout(callback)` or a Promise executor. The walker descends into the sub-unit and runs recognizer dispatch there as well. An effect in a nested function body still gets recorded.

## Whole-program passes

Per-function extraction says what one function does. Two passes answer whole-program questions afterward, and both are Datalog rules over one shared fact database per extraction run:

- **Reachable closure**: every function statically reachable from a pack-discovered entry point becomes its own `library` summary.
- **Re-throw enrichment**: a bare `throw err` in a catch block gets the throw sources its try block's callees can raise, transitively.

What an entry point reaches transitively isn't stamped on it. When a command needs that answer, the CLI works it out by walking the invocation effects across summaries. Doing it there gives the same answer for every language.

The layering is strict. Extraction emits facts, rules derive new facts, and assembly stamps derived results onto summaries as additive metadata. Because rules never touch the AST, the analyses don't depend on the language. [Facts and rules](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/facts-and-rules.md) is the working reference, with the relation table and a checklist for adding an analysis.

## Verification: the differential fuzzer

A machine checks extraction's correctness principles on every build. A differential fuzzer (`tools/differential`, never published) generates handler programs and React components, and extracts them through the shipping pipeline. Then it executes the same code, and fails the build where a summary claims something execution disproves.

Shrunk counterexamples are pinned in a permanent corpus, and a fixed gap becomes a regression test. [The differential-fuzzing record](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/differential-fuzzing.md) has the protocol.

## Degradation

Static analysis of production code is always imperfect, and suss records where it fell short:

- **Opaque predicates.** Where the adapter can't decompose a condition, it keeps the source text and marks the predicate `opaque`. A downstream tool sees an explicit "suss couldn't tell".
- **Gaps.** There are two kinds, and they mean different things. Both go in the output as data.
  - An `unhandledCase` is about the code: the contract declares a 500 the handler never produces, or the handler produces a 418 the contract never declared.
  - An `unreadOutcome` is about how much suss could read. A `return` didn't match any of the pack's terminal patterns. suss couldn't describe what it produces.
- **Confidence levels** (`high`, `medium`, `low`). A return suss couldn't read drops the summary straight to `low`, because a function whose returns all went unread has no conditions either and would otherwise score as certain. Otherwise the level comes from the ratio of opaque to structured predicates.
- **Layered dependency resolution.** In-project code gets full extraction, a typed external dependency gets its type information, and an untyped one becomes opaque predicates. You don't need to configure any of it.

## Boundary semantics today

The IR types are mostly protocol-agnostic. Every `Output` is a typed structure and every `Predicate` operates on `ValueRef`s. Eleven semantics variants ship, each its own module under `packages/ir-core/src/semantics/`, composed by a registry:

- **`rest`**: `(method, normalizedPath)` as the identity, `"*"` as the method wildcard. Two sides pair when their paths bucket together and their methods agree. Metadata under `metadata.http.*`.
- **`graphql-resolver`**: the parent type name plus the field (`Query.user`, and also `User.posts`), with contract derivation from inline SDL. Metadata under `metadata.graphql.*`. **`graphql-operation`** describes the client side, and the contract checker pairs it rather than the key engine.
- **`message-bus`**: the key is built from the channel's subject. A template that writes `default#order.placed` and a handler that writes `order.placed` land in one bucket, and the buses have to agree inside it.
- **`function-call`**: keyed by package and export path where both are known, or by module and export name for a unit inside the repo that gives both.
- **`storage`**, **`runtime-config`**, **`metric`** and **`unit-invocation`**: each with its own identity. `storage` and `runtime-config` don't declare an identity key, and their checkers pair by container and by deployable unit instead.
- **`io`**: a stream the process writes to, keyed `io:stdout` or `io:stderr`. Only the writing side is ever in a run. An `io` boundary never pairs, and it never reports itself unpaired. The key lets a question, an intent document and a review diff all spell the stream the same way.
- **`rpc`**: a gRPC method, keyed by its package, service and method with case and underscores folded. It has no pairing key, and packs and checker passes don't use it yet.

Each variant declares its identity key, its pairing key, and how two sides agree. Adding a boundary type means adding a variant, because the pairing engine in `@suss/checker` dispatches through the registry. [Boundary semantics](/theory/boundary-semantics) describes what a variant looks like and what adding one involves.

## Out of scope

- **A full control flow graph.** suss identifies terminals and the conditions that gate them. Building a CFG and running data-flow analysis over it would capture more and cost orders of magnitude more.
- **Cross-service aggregation.** `@suss/checker` compares two summaries at a time. Aggregating across an organization, tracking boundaries over commits, and alerting on regressions are separate concerns that take pairwise findings as input. See [Cross-boundary checking](/why/cross-boundary-checking).
- **Runtime tracing.** Everything is static. suss never instruments your code and never reads anything from your running system.
- **Semantics for a dependency's calls.** Seeing `await db.findById(id)`, the extractor records that the subject is the result of `db.findById`. It doesn't record anything about what Prisma's `findById` does. Cross-boundary comparison only needs subjects to be stable. It doesn't need to know what they mean.
- **A shared adapter abstraction layer.** Three adapters ship, and each has its own analysis logic over its own parser. They share the layers above and beside them:
  - `assembleSummary` turns a `RawCodeStructure` into a summary for all three. Gap detection and confidence scoring have one implementation there.
  - `@suss/resolution` gives them one set of rules for following a value.
  - `@suss/recognize` reads a pack's declarations off the facts each adapter states. A declared pack runs on all three.

  Walking the syntax tree stays with each adapter, and a shared `@suss/adapter-core` should wait until the same walk has been written twice for a reason.
- **A linter.** A finding describes what two sides of a contract disagree on. It isn't a style rule or a code-quality opinion.
