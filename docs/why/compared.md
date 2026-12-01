---
title: Compared to other tools
description: What a type checker, a linter, an OpenAPI validator, a contract test, an AI reviewer and grep each see, and what suss sees that they don't.
---

# Compared to other tools

suss reads each unit of code and works out what it produces on every path it can take, then compares that against the code, the specs and the deploy templates on the other side of each boundary. Most of the tools below answer a different question, and you would keep running them alongside suss.

| Tool | What it sees that suss doesn't | What suss sees that it doesn't |
|---|---|---|
| Type checkers (TypeScript, mypy, Sorbet) | Every expression in the program, and whether the types line up everywhere | Which branch produced a value, and under what condition |
| Linters and pattern matchers (ESLint, RuboCop, Semgrep, CodeQL) | Syntactic patterns anywhere in the file, including in code that isn't reachable from any entry point | What one function produces, compared against what another function expects of it |
| OpenAPI and schema validators (Spectral, ajv, Zod) | Whether a document or a payload is well-formed against a schema | Whether the handler behind the document produces the responses it declares, and whether a caller reads fields it doesn't declare |
| Contract testing (Pact, Spring Cloud Contract) | Requests and responses that ran, including everything at run time that a static reader can't see | Every reachable case, including the ones without a written interaction |
| AI review (a model reading the diff) | Naming, intent, taste, and a judgment about whether the change is a good idea | The same answer on every run, with a file and a line on both sides of each disagreement |
| grep and ripgrep | Every occurrence of a string, in any file, in any language, in milliseconds | Which of those occurrences is the one a value comes from, after imports, re-exports and factories |

## Type checkers

A type checker covers the whole program. suss doesn't. It reads the units a pack recognizes, plus everything reachable from them.

A type checker decides whether the structure lines up. `User` is still `User` whether the account is active or soft-deleted, and `Response<200, User>` type-checks the same whichever branch of the handler built it.

suss records which branch produced what and under what condition. Two 200s with different bodies come out as two separate cases. You run both. suss reads type information through the compiler API and never reports a type error itself.

## Linters and pattern matchers

A linter matches syntax, such as a forbidden call or a missing `await`. CodeQL and Semgrep go further and query a whole-program database of the code, and both of them see files that aren't reachable from any entry point. suss skips those.

They don't model what a function produces under what conditions. They can't compare one side of a call against the other.

A suss finding points at one path on the provider side that disagrees with one path on the consumer side, and gives you a file and a line for each.

suss also has no opinions about style. A linter prints warnings, and suss produces structured data.

## OpenAPI and schema validators

Spectral checks that a document is well-formed, and ajv or Zod check that a payload matches a schema at run time. Both of those check against the document.

Neither one reads the handler. Both of them pass a document that declares a 500 the handler never produces, and a handler that returns a 418 the document never mentions.

`suss contract --from openapi` turns the document into summaries in the same form `extract` produces, and `check` compares them against the handler and against every call site. [Check against OpenAPI](/guides/check-against-openapi) walks through that.

## Contract testing

Pact records an interaction that actually ran. The consumer states what it expects, the provider is replayed against it, and both sides execute.

That catches run-time behavior a static reader can't see, including serialization and middleware. It covers only the interactions somebody wrote.

suss works the cases out from the source. A branch that wasn't recorded in any test still shows up, and suss doesn't need a test harness on either side. If you run both, you get the run-time check from Pact and the full set of cases from suss.

## AI review

A model reading a diff can judge naming, intent and whether the change was a good idea, and suss has no opinion about any of that. The model also gives you a different answer each time you ask, and it's reading the same diff the human reviewer has.

suss produces the same output for the same source on every run. Every finding comes with a file and a line on both sides, so you can go and look.

On a pull request you can use both: the model reasons about the change, and suss reports what the change did to every boundary it touched. [Read a pull request](/start/read-a-pull-request) sets that up, and [Use suss with your coding agent](/start/use-with-your-agent) gives the agent the same facts before it writes anything.

## grep

grep finds every occurrence of a string in any file in any language, much faster than suss can load a project.

To answer "what calls this" with grep, you read the hits and decide which ones matter. That gets harder the more indirection the codebase has, such as a barrel re-export or a client built by a factory.

suss follows the value through those hops and works out which function a name comes down to, and `suss ask why` prints the chain it followed, one reason per hop. [Value resolution](/theory/resolving-values) explains how that works.

## Related

- [Kinds of contract](/why/kinds-of-contract#three-kinds-of-truth) sorts specifications, observations and derivations, and explains why findings come from comparing two of those kinds against each other.
- [The FAQ](/reference/faq) answers the shorter versions of these questions.
