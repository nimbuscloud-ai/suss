---
title: Prior art
description: What suss takes from Design by Contract, compiler design, formal verification, Datalog program analysis and Daniel Jackson's concept design, and where it parts company with each.
---

# Prior art

| Source | What suss takes from it | Where suss parts company |
|---|---|---|
| [Design by Contract](#design-by-contract) | an agreement between a caller and a callee, written down next to the code | suss derives the agreement instead of having a person write it |
| [Compiler design](#compiler-design) | a front end that reads an AST, resolves symbols and enumerates control-flow paths | suss doesn't build a control-flow graph or run data-flow analysis |
| [Formal verification](#formal-verification) | preconditions, postconditions, and stating what a program guarantees | suss doesn't prove anything, and derives its description again on every run |
| [Datalog program analysis](#datalog-program-analysis) | semi-naive evaluation, magic sets and provenance semirings | the engine doesn't refer to the IR or an AST. An adapter for another language gets every analysis unchanged. |
| [Concept design](#concept-design) | concepts, actions and synchronizations | suss works bottom-up from code, and leaves what it can't classify unclassified |

## Design by Contract

Bertrand Meyer's [Design by Contract (1986)](https://en.wikipedia.org/wiki/Design_by_contract) is the idea suss extends: a caller and a callee have an agreement, and the agreement can be written down next to the code. suss keeps that idea and changes three things about how the agreement is produced:

| | Design by Contract | suss |
|---|---|---|
| Who writes the agreement | Meyer's preconditions and postconditions are written by hand. They drift away from the code. | suss derives them from the implementation. A summary can't disagree with the code it describes. |
| Where the two sides run | DbC assertions live inside one process, where caller and callee share a runtime. | A `BehavioralSummary` is JSON without anything language-specific in it. The two sides can be an Express route in TypeScript and a queue consumer in Python. |
| What an assertion can say | A DbC assertion is either true or false. | suss also records what it couldn't decide. Opaque predicates, confidence levels and gaps are all top-level output, and the checker still compares a low-confidence summary. |

## Compiler design

The adapter is a compiler front end with a narrow job. It reads an AST, resolves symbols through the type checker, enumerates control-flow paths through the structured statements, and walks expression trees. All of that is standard.

suss stops short of two things a compiler would do: it doesn't build a control-flow graph, and it doesn't run data-flow analysis. It finds the places a function produces observable output, works out the conditions that gate each one, and pairs them into transitions.

A CFG would capture more, but it would cost orders of magnitude more to build and maintain, and the checker's comparison only needs the cases. [Extraction algorithm](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/extraction-algorithm.md) goes through the five steps in detail.

## Formal verification

Preconditions, postconditions and the habit of stating what a program guarantees all come from formal verification. suss is deliberately less rigorous than any of it.

A predicate can be opaque and a subject can go unresolved, and the tool still produces something useful when coverage is incomplete. suss doesn't try to prove anything about a behavioral summary, which is a structured description for downstream tools to reason over.

Formal methods such as TLA+, Alloy and Design by Contract's own assertion language need a specification written by hand, and it goes stale the moment somebody forgets to update it. suss derives its description, and derives it again on every run.

## Datalog program analysis

There's a long line of work on expressing a whole-program analysis in Datalog: bddbddb for points-to analysis, Doop for Java, and Soufflé as the general engine. suss follows it with `@suss/datalog`, a small semi-naive evaluator with stratified negation, where rules are plain data.

Three pieces come straight out of that literature:

| Piece | Where it comes from | What it does in suss |
|---|---|---|
| Semi-naive evaluation | the Datalog literature | joins each round only against the facts that were new in the round before |
| The on-demand rewrite in `deriveOnDemand` | magic sets (Bancilhon, Maier, Sagiv and Ullman, 1986) | Each derived relation gets a companion relation listing the rows somebody is waiting on, and a relation is derived only when something asks for it. |
| The tag algebra | a provenance semiring (Green, Karvounarakis and Tannen, 2007) | It lets `suss ask why` rebuild a proof by walking stored derivations backward, the way Soufflé's provenance mode does, without running a rule again. |

suss differs in scope. The engine doesn't refer to the IR or to any AST. An adapter for a second language emits the same facts and gets every analysis unchanged. The two rule sets that ship are described in [Facts and rules](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/facts-and-rules.md) and [Value resolution](/theory/resolving-values).

## Concept design

Daniel Jackson's concept design describes software as independent concepts. Each concept has one purpose, private state, and a set of actions that make up its whole interface. Synchronizations connect concepts by firing one action when another fires.

suss lines up with that at the coarse level. A code unit plays the part of an action, and a transition is one case of that action. A cluster of units whose subjects trace back to the same state is a candidate concept.

suss already emits the three things a sync is built from:

- a transition whose effects invoke another unit
- the boundary binding that says where the call site is
- a condition on that transition whose subject traces back to a second concept's state

### Differences from concept design

suss differs on direction and on completeness. Jackson designs top-down from declared purposes. suss derives bottom-up from code. A purpose is implicit there, and a `contractDisagreement` finding is the nearest thing to "purpose violated".

Jackson's model is closed and rules infrastructure out by fiat. suss leaves code unclassified and labels what it couldn't resolve, and it can't rule infrastructure out, because infrastructure is part of the repository it reads.

Naming those clusters and chaining syncs into workflows isn't built. The full mapping is in a design record, [Concept design as the theoretical ground](https://github.com/nimbuscloud-ai/suss/blob/main/design/concept-design.md). It also covers the ways deriving concepts from code goes wrong, and what a PRD looks like when read as a concept declaration.

## Design principles

1. **Inference over authoring.** Contracts are extracted from code. The extraction is the product.
2. **Staged degradation.** Where the extractor can't decompose a condition, it falls back to opaque, keeps the source text and lowers confidence. It never fails and never fabricates.
3. **Opacity is data.** An opaque predicate or an unresolved subject stays in the summary, labeled for what it is. Later passes decompose what earlier ones couldn't, and the design aims to reduce opacity over time.
4. **Language-agnostic output.** A summary has the same structure whether it came from TypeScript, Python, Ruby, Go or Rust, and downstream tools don't need to know which.
5. **Boundaries come apart into three layers.** Every summary is attached to a `BoundaryBinding` with separate transport, semantics and recognition. A new protocol adds a semantics variant, and the other two layers don't change.
6. **Declarative over imperative.** Framework support is data. Adding a framework should be about a hundred lines of `PatternPack` configuration.
7. **Layered coupling.** The IR has zero dependencies, the extractor depends only on the IR, and the adapter depends on the extractor and the compiler API. Each layer can be replaced without touching the others.

## References

- Bertrand Meyer, [Design by Contract](https://en.wikipedia.org/wiki/Design_by_contract) (1986).
- François Bancilhon, David Maier, Yehoshua Sagiv and Jeffrey Ullman, *Magic Sets and Other Strange Ways to Implement Logic Programs* (PODS, 1986).
- Todd Green, Grigoris Karvounarakis and Val Tannen, *Provenance Semirings* (PODS, 2007).
- Martin Bravenboer and Yannis Smaragdakis, *Strictly Declarative Specification of Sophisticated Points-to Analyses* (OOPSLA, 2009), the Doop system; and [Soufflé](https://souffle-lang.github.io/) for the engine design.
- Daniel Jackson, [*The Essence of Software: Why Concepts Matter for Great Design*](https://essenceofsoftware.com/) (Princeton University Press, 2021).
- Daniel Jackson, [*Concept Design Moves*](https://people.csail.mit.edu/dnj/publications/nfm-design-moves-22.pdf) (NASA Formal Methods, 2022).
- Eagon Meng and Daniel Jackson, [*What You See Is What It Does: A Structural Pattern for Legible Software*](https://arxiv.org/abs/2508.14511) (SPLASH Onward!, 2025). Its framing, where concepts are independent and a sync is a separate rule, is the one suss follows most closely.
- The [MIT Software Design Group](https://sdg.csail.mit.edu/project/conceptual/) for the wider publication list.
