---
title: Facts and rules
description: How suss's whole-program analyses are written, as Datalog rules over a shared fact database that any language adapter can fill.
---

# Facts and rules

Extraction's whole-program analyses are Datalog rules over a shared fact database. The work is split into three layers that stay apart, so you can review each analysis on its own.

A rule in source looks like this (transitive reachability from the closure pass):

```ts
rule(
  "reachable",
  [variable("callee")],
  [lit("reachable", variable("caller")), lit("calls", variable("caller"), variable("callee"))],
)
```

Read it as: `reachable(callee) :- reachable(caller), calls(caller, callee).`

Value resolution is the largest rule set over this engine and has a page of its own. [How suss follows a value](/theory/resolving-values) describes the fact vocabulary, the closure the rules build over it, and the proof `suss ask why` prints.

## Why rules

Every whole-program analysis in extraction works the same way underneath. It starts from some seed facts, applies a step repeatedly, and stops when nothing new appears. Reachability and re-throw resolution both do that. Writing it as rules states the pattern once and gives you four properties:

| Property | Where it comes from |
|---|---|
| Termination comes from the engine. | The evaluator (`@suss/datalog`) runs semi-naive fixpoint iteration. Every analysis written in it terminates by construction, because there are finitely many possible facts and rules only add. |
| Negation is sound. | Rules are stratified before evaluation, and a cycle through negation is a hard error at evaluation time. |
| The logic is data. | A rule is a plain object you can print, test and review on its own, so what you review is the facts a pass emits and the rules it runs. |
| The analyses are language-independent. | A rule joins kinds of fact (`calls`, `entry`, `throwsDirect`, and so on) rather than AST nodes, so a second language adapter that emits the same facts gets every analysis without writing one. The facts are a second IR, below the summaries. |

## The three layers

```
Layer 1: extraction   walks the AST, EMITS FACTS. TypeScript-specific.
Layer 2: rules        derive new facts from facts. No AST, no ts-morph.
Layer 3: assembly     reads derived facts, stamps results onto summaries.
```

Three boundary rules keep the layers apart:

1. **Only Layer 1 touches the AST.** A rule never gets a node, a `Project`, or anything from ts-morph. If a rule needs information, Layer 1 emits it as a fact.
2. **One owner per relation.** Exactly one pass writes each relation name (see the table below). Other passes join against it and never add to it.
3. **Derived facts land as additive metadata.** Layer 3 stamps results onto summaries (the resolved sources on a re-throw transition, say) without rewriting what any transition itself claims. A rules pass can add knowledge, but it can never edit what extraction reported.

## The engine: `@suss/datalog`

`@suss/datalog` is a published package with no dependencies and a small API:

| Export | What it does |
|---|---|
| `Database` | a set of facts, keyed by relation name. `add`, `has`, `facts`, `size`. |
| `rule(head, headTerms, body)` with `lit` / `notLit` / `variable` / `constant` | rules as plain data |
| `evaluate(db, rules)` | stratifies, then runs semi-naive fixpoint per stratum. Each round joins only against the facts new in the previous round, so work is proportional to what changed. Negated literals must be fully bound by the positive literals before them. |
| `stratify(rules)` | throws on negation cycles ("not stratifiable") |

The reachability rule at the top of this page is written with these.

## Worked derivations

The shipping rule sets are small enough to trace by hand. Here are three walks, each over facts an extraction run emits.

### Reachability, round by round

Take a handler that calls an orchestrator, which calls two helpers:

```
entry(handler)
calls(handler, orchestrate)
calls(orchestrate, validate)
calls(orchestrate, persist)
```

The closure rules:

```
reachable(f) :- entry(f).
reachable(g) :- reachable(f), calls(f, g).
```

Evaluation is semi-naive. The seed round applies every rule to the whole database, and each later round joins only against the facts that were new in the round before, so work is proportional to what changed.

| Round | New facts | How |
|---|---|---|
| seed | `reachable(handler)` | rule 1 matches `entry(handler)` |
| 1 | `reachable(orchestrate)` | rule 2 joins new `reachable(handler)` with `calls(handler, orchestrate)` |
| 2 | `reachable(validate)`, `reachable(persist)` | rule 2 joins new `reachable(orchestrate)` with its two `calls` edges |
| 3 | none | the round-2 facts have no outgoing `calls` edges, so the fixpoint is reached |

The pass is demand-driven on top of this. After each evaluation it scans the newly reachable units for call edges, emits the `calls` facts, and evaluates again. So round 2 only happens after `orchestrate`'s body has actually been read.

#### Two hops down

What an entry point reaches two hops down is not derived here. The closure writes each reachable function's effects onto that function's own summary. The CLI walks the invocation effects across summaries when `inspect`, `inspect --diff`, or `ask` needs the transitive answer.

Every adapter writes those effects, so the walk comes out the same for Python and Ruby without a second derivation per language.

### Re-throw contribution: a chain of catches

Handler `A` calls `B` inside a try block and re-throws from its catch. `B` does the same around a call to `C`, and `C` throws `new NotFoundError("missing pet")`. The pass emits:

```
throwsDirect(C, "missing pet")
rethrowSite(B, siteB)   siteCalls(siteB, C)
rethrowSite(A, siteA)   siteCalls(siteA, B)
```

The rules:

```
contributes(u, s) :- throwsDirect(u, s).
contributes(u, s) :- rethrowSite(u, site), siteCalls(site, c), contributes(c, s).
```

| Round | New facts | How |
|---|---|---|
| seed | `contributes(C, "missing pet")` | rule 1 |
| 1 | `contributes(B, "missing pet")` | rule 2: `siteB` calls `C`, and `C` contributes the message |
| 2 | `contributes(A, "missing pet")` | rule 2 again, one level up |

The chain resolves bottom-up in as many rounds as it is deep, and `A`'s re-throw transition ends up with the literal message that was thrown three frames away.

The `siteCalls` relation scopes each hop to one rethrow site's try block, so a call `A` makes outside that try contributes nothing.

### Negation, when it arrives

No production rule uses negation yet, but the engine supports it, and here is what the pattern looks like. Take a hypothetical "handlers with no test coverage" analysis:

```
untested(u) :- entry(u), not covered(u).
```

Two requirements apply:

1. A positive literal (`entry`) must bind the variable `u` before the negated literal uses it, so the rule only asks about units it has already found.
2. The rule set must stratify. Every rule that derives `covered` must run before any rule that reads its absence. The evaluator enforces that by running strata in order, and rejecting rule sets where negation forms a cycle.

#### Where value resolution would use it

One rule in value resolution would be written this way if it could be. Take a name written in several places with nothing ordering the writes.

The rule should step to each write, but only where the adapter managed to read a value out of every one of them. The natural way to say that is the absence of `writesUnstated`.

Two things get in the way:

- `deriveOnDemand` rejects a negated literal outright. A relation derived only where somebody asked for it is smaller than the one `not p(x)` was written against, so the literal matches where it should not.
- Any negation in a rule set makes the evaluator retract what it derived and start again from the base facts on every pass. The resolution store runs a pass once per wave of files.

So the adapter states `writesAllStated` outright, and the rule joins on that instead.

## The shared fact store

Each `extractAll` run creates **one** fact database and threads it through the passes (`ClosureFacts` in `resolve/reachableClosure.ts`):

```ts
interface ClosureFacts {
  db: Database;
  unitKeyBySummary: Map<BehavioralSummary, string>;
  filesByKey?: Map<string, Set<string>>;
}
```

- **Unit keys** identify functions in fact space: `${filePath}:${startOffset}-${endOffset}`. Offsets rather than line numbers, because offsets stay stable under the same parse and are unique within a file.
- `unitKeyBySummary` connects fact space to summary space. Layer 1 registers a summary when it seeds or reaches it, and Layer 3 uses the map to find each summary's derived facts.

### Who fills it

The reachable-closure pass fills the store as it expands. It is demand-driven: scan the unscanned reachable frontier for call edges, emit `calls` facts, re-evaluate, repeat.

That is the lazy variant of pure evaluation, so files that nothing reachable calls are never parsed. Passes after it get the call graph for free.

Re-throw enrichment writes into the same store and identifies units with the same keys. It falls back to line-based keys only when the closure didn't run, for example with `includeReachable: false`.

Its `siteCalls` relation differs from the closure's `calls` on purpose. `calls(u, v)` means "u statically calls v anywhere", while `siteCalls(site, v)` scopes the call to one rethrow site's try block. Collapsing the two would spread throw sources through calls outside the try.

## Relations in production

| Relation | Arity | Emitted by (owner) | Meaning |
|----------|-------|--------------------|---------|
| `entry` | 1 | reachable closure | unit is a pack-discovered entry point |
| `calls` | 2 | reachable closure | unit statically calls unit |
| `reachable` | 1 | derived (closure rules) | unit is reachable from some entry |
| `throwsDirect` | 2 | rethrow enrichment | unit has a throw terminal with this source |
| `rethrowSite` | 2 | rethrow enrichment | unit re-throws from a catch at this site |
| `siteCalls` | 2 | rethrow enrichment | that rethrow site's try block calls this unit |
| `contributes` | 2 | derived (rethrow rules) | a throw source reaches this unit's re-throw |

Users see derived results as:

- `library` summaries with `recognition: "reachable"` (from `reachable`);
- resolved messages on re-throw transitions' metadata (from `contributes`).

## Adding an analysis

1. **Write the question down as relations.** What facts would make the answer a join? Keep each relation's tuple flat: strings and numbers, no objects.
2. **Emit facts from Layer 1.** Find the pass that already walks what you need (usually the closure pass) and add `db.add(...)` calls there, or write a small emitter that walks summaries. Walking summaries beats walking the AST when the information is already in the IR.
3. **Write the rules as data** next to the pass, as a `const RULES = [...]` the tests can import. If a rule uses negation, make sure a positive literal binds every variable in the negated literal first, and expect `stratify` to reject cycles.
4. **Stamp results in Layer 3** as additive metadata on summaries, sorted for stable output.
5. **Test at two levels.** Write unit tests on the rules with a hand-built database (no ts-morph anywhere in the test). Then add one adapter-level test proving the end-to-end stamp (see the rethrow enrichment tests in `adapter.test.ts` for the pattern).

### What stays out of the rules

Two kinds of work do not belong here:

- Per-function local analysis stays in the path engine, which handles a single function's control flow directly. Because that work is local, the fixpoint machinery buys nothing.
- Anything that needs to ask the type checker a question part way through a derivation should resolve first and emit facts after.

## Where this is going

- **CFG edges as facts.** What the path engine enumerates is what a query over the lowered control-flow graph would return. Put `cfgEdge` facts into the shared store, and a path-sensitive analysis becomes a rule rather than a new traversal. Two examples are `mayThrow` through plain calls and path-scoped effect attribution.
- **Cascade checking.** `inspect --diff` already walks what each boundary reaches. Joining that against the other boundaries' identities would tell you which boundary's promises depend on which other boundary. The checker-side join is unwritten.
- **A second language.** A new adapter has to discover units, emit summaries, and emit these facts. Layers 2 and 3 then work unchanged.
