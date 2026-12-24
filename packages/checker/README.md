# @suss/checker

Part of [suss](https://github.com/nimbuscloud-ai/suss), which reads both sides of every call in a repository and says where the two disagree.

The checker compares two sides of a boundary. Given two `BehavioralSummary` objects, one provider and one consumer, it returns a list of `Finding`s that describe where they disagree.

## What this package is

`@suss/checker` implements the algorithm specified in [`docs/why/cross-boundary-checking.md`](../../docs/why/cross-boundary-checking.md). It has two entry points:

```ts
import { checkPair, checkAll } from "@suss/checker";

// Pairwise: compare one provider against one consumer
const findings = checkPair(provider, consumer);

// Automatic pairing: match all summaries by (method, path), check each pair
const result = checkAll(summaries);
// result.findings, result.pairs, result.unmatched
```

The checker does no I/O and writes nothing to disk. It does not care where the summaries came from: hand-authored JSON, extractor output and pinned baselines all have the same structure.

## Where it fits in suss

The checker depends only on `@suss/behavioral-ir`. The extractor, adapters and framework packs produce the summaries it consumes, but the checker has no runtime dependency on them. It works on the serialized IR and never sees the AST or compiler state. See [`docs/theory/architecture.md`](../../docs/theory/architecture.md).

## A handler for every method

A Next.js API route or an Express `app.all` serves every method and tests `req.method` itself, so its summary has the responses for all of them. `checkPair` settles those tests for the method the client sends, in `servedTo`, and compares the client with the paths left. A test suss can't decide keeps its path.

A Lambda with an event for each route has a summary for each of them, and its code tests `event.httpMethod` or `event.routeKey`. The route a summary is for settles those tests the same way.

Two things still look at every path. A declared contract covers the whole handler, and a status the handler sends for another method is one it produces, so the client's branch for it isn't reported as dead.

A HEAD client is compared with the paths for HEAD, because Express's `app.all` and a Next.js API route both leave `HEAD` in `req.method`. A GET route whose `alsoServes` lists HEAD is the exception, and there the paths for GET count too. When no response is left for the client's method, `checkAll` lists the call under `unchecked.routes`.

## Flow reachability

Working out which unit a request reaches happens in two stages. The split between them follows from what a datalog engine can and cannot do.

The engine stores rows of data and joins two facts by lining them up on a column where the values are equal. That is the only way it combines facts. Choosing which of a router's rules takes a request needs something else. Each rule's condition has to run against the request, in whatever language that router writes its conditions in, and then one winner has to be picked from the rules that match. Neither step is an equality comparison, so neither can be written as a datalog rule. Both run in TypeScript first, once per router, using the selector for that router's condition language. By the time the engine sees anything, the choice is made and the engine is looking at a plain list of edges.

Walking those edges is a job the engine does well. You follow an edge to a node, then follow the edges out of that node, and keep going until nothing new shows up. That is ordinary recursion, so it is written as rules. It finishes even when the routing graph has a cycle. Each round can only produce pairs built from nodes already in the data, and a pair is never removed once it is derived. A set that only grows, drawn from a fixed pool, has to stop growing eventually. A load balancer that routes back to something upstream of it produces pairs that already exist, adds nothing new that round, and the evaluation stops.

## Call reach

`readCallFacts` turns the calls a set of summaries records into one-hop datalog facts. From those facts it works out which functions end up calling into a target and which ones a function ends up calling, with the best call path for each. `suss ask` runs its reach questions on these facts, and `inspect` walks the edges they give with `functionsFrom`, because it asks about every route at once. They live here so a check that needs to know what reaches what can use them without going through the CLI. Working out which functions a typed spelling means stays in the CLI, next to the resolver `--at` uses.

A call such as `HANDLERS[kind](x)` may run the function at the end of a path, or it may run another one. When there is a path without such a call, the function surely runs, and that is the path to show even if it is longer. `compareChains` puts the path with fewer of these calls first, then the one with fewer calls in all, then the one whose callees sort first.

It counts them for a reason. Both searches keep one path per function and add calls to it as they go, which finds the best path only when adding the same call to two paths can't change which of them is better. If it asked only whether a path has such a call, a short path with one of them could lose to a longer certain path, and then win again once both had one. The answer would depend on the order the calls were read in.

## How a construct is used

`constructUsage` takes a helper the team wrote, or a boundary, and gives back every call into it, grouped by what each call passes into the boundary, with the callers and the entry points that reach them. `suss ask "how is <unit> used"` prints it. The reach helpers ask uses, such as `ownBoundariesOf` and `surestFirst`, live here too, so the map and MCP get the answer the CLI gives. `src/constructs/README.md` explains how calls are grouped.

## Confidence and causes

`checkAll` settles each finding before it returns it, in `settleFindings`. Every finding gets a confidence, high or low, with the reasons. A pass marks a finding low when something the finding rests on went unread: a consumer it read in part, a path that depends on something other code sets first, an outcome the provider may never send, a value it could not evaluate against an enum. Then the low confidence of either side the finding cites is added, with the reason the extract recorded beside the summary's level. A file the run skipped, because suss threw an error on it or couldn't open it, also lowers every finding that says something is missing, unless it's a missing route in another service. The severity never changes. A pass that used to hold a finding back, or report a `lowConfidence` note in its place, because a side was read in part now makes the finding at its own severity and marks it low. A `lowConfidence` note is left only where the pass has no finding to make, such as a status it could not read at all.

A cause is one fact that explains a finding. The body comparison gives one per place the code's shape and the declared shape part, keyed on the declared object the field is in, the field, and the two shapes there. The storage pass gives one to the fields of a store that no query reads, when there are several. `withRunCauses` adds the two that need the whole run: where a provider outcome is written, from what composition recorded on the transition, and the client helper a call goes through, from `derivedFromWrapper`.

`groupBySharedCause` puts the findings one fact explains together, so a report prints them once. Two findings group only when they are the same kind at the same severity and confidence, with the same suppression, and they reach two boundaries or more between them. A body finding is explained by all of its places together, so it groups only with findings that differ at exactly the same places. Any other finding joins the group of whichever of its causes the most findings share. A `.sussignore` rule with that cause's key accepts the whole group.

`countFindings` and `countCompared` are the only counts. Every surface that shows how many findings a run has, or how much it compared, calls them.

## What each comparison assumes about the protocol

Comparing two sides of a boundary means assuming something about how the protocol behaves. Reporting an unhandled 404 assumes the status the handler wrote is the status the caller receives, and a middleware or a gateway can make that false. [`docs/theory/protocol-assumptions.md`](../../docs/theory/protocol-assumptions.md) lists every such assumption per protocol. It explains what a finding means once an assumption stops being true, and links the test that pins today's behaviour.

## Status

`checkPair` runs seven checks on each pair: provider coverage (with sub-case analysis), response misreads (a field read off a response whose body lacks it), consumer satisfaction, contract consistency (status and body shapes), the consumer against the declared contract, body compatibility (field presence), and semantic condition bridging (Level 5). It pairs boundaries automatically through `checkAll` / `pairSummaries`, and normalizes paths as it goes (`:id` ↔ `{id}`). See [`design/status.md`](../../design/status.md).

## More

- [Documentation](https://suss.sh/)
- [Every package and pack suss ships](https://suss.sh/packs/catalog)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

## Coverage

![coverage](../../.github/badges/coverage-checker.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../LICENSE).

---

For the checker's algorithm and finding semantics, see [`docs/why/cross-boundary-checking.md`](../../docs/why/cross-boundary-checking.md).
