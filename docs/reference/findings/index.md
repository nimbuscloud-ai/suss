---
title: Findings catalog
description: Every finding suss can report, what it means, and what to do about it.
---

# Findings catalog

Look up the kind a run reported, then open its entry to decide whether it's a bug. A run puts each finding in one of three lists, and a parser that reads only `findings` misses the other two.

If a finding is wrong for your code, run `npx @suss/cli feedback wrong-finding` or see [Report a problem](/guides/report-a-problem).

## Every kind

### The `findings` list

Two sides of a boundary disagree.

| Kind | Severity | What it means |
|---|---|---|
| [`boundaryFieldUnknown`](/reference/findings/generic#boundaryfieldunknown) | error or warning | Code reads or writes a field the other side doesn't declare. |
| [`boundaryFieldUnused`](/reference/findings/generic#boundaryfieldunused) | warning or info | A side declares a field that isn't read anywhere. |
| [`boundaryShapeMismatch`](/reference/findings/generic#boundaryshapemismatch) | error or warning | Both sides declare a value and disagree about its type or form. |
| [`boundarySelectorMismatch`](/reference/findings/generic#boundaryselectormismatch) | error | A query picks items by something the store doesn't key on. |
| [`unhandledProviderCase`](/reference/findings/rest#unhandledprovidercase) | warning or info | The provider sends a status the consumer doesn't tell apart from the others. |
| [`misreadProviderResponse`](/reference/findings/rest#misreadproviderresponse) | error or warning | A consumer reads a field the response it runs on doesn't include. |
| [`deadConsumerBranch`](/reference/findings/rest#deadconsumerbranch) | warning | The consumer handles a status the provider never sends. |
| [`providerContractViolation`](/reference/findings/rest#providercontractviolation) | error or warning | The handler sends a status or body its contract doesn't declare. |
| [`consumerContractViolation`](/reference/findings/rest#consumercontractviolation) | warning or info | The consumer's statuses or body reads disagree with the contract. |
| [`contractDisagreement`](/reference/findings/rest#contractdisagreement) | warning | Two contract sources for one boundary declare different things. |
| [`contractOperationUnimplemented`](/reference/findings/rest#contractoperationunimplemented) | warning | A contract declares an operation the code doesn't serve. |
| [`restMethodOnUnknownPath`](/reference/findings/rest#restmethodonunknownpath) | error | A client calls a path its own service doesn't serve. |
| [`graphqlUnknownFragment`](/reference/findings/protocols#graphqlunknownfragment) | error | An operation spreads a fragment that isn't defined anywhere. The query throws. |
| [`scenarioCoverageGap`](/reference/findings/protocols#scenariocoveragegap) | warning | A component branches on a prop its stories never supply. |
| [`messageBusProducerOrphan`](/reference/findings/protocols#messagebusproducerorphan) | warning | Code sends to a queue or topic that isn't declared anywhere in the run. |
| [`messageBusConsumerOrphan`](/reference/findings/protocols#messagebusconsumerorphan) | warning | A consumer receives from a channel the code never sends to. |
| [`messageBusUnused`](/reference/findings/protocols#messagebusunused) | warning | A queue or topic is declared and never used. |
| [`messageBusConsumerDisabled`](/reference/findings/protocols#messagebusconsumerdisabled) | info | A rule or subscription deploys switched off. |
| [`repeatUnsafeConsumer`](/reference/findings/protocols#repeatunsafeconsumer) | warning | A queue that can deliver a message twice feeds a handler that makes a `POST`. |
| [`unitInvocationTargetUnknown`](/reference/findings/protocols#unitinvocationtargetunknown) | warning | Code invokes a deployed unit by a name that isn't deployed anywhere in the run. |
| [`runtimeScopeUnknown`](/reference/findings/protocols#runtimescopeunknown) | info | suss couldn't tell which code a runtime runs. |
| [`lowConfidence`](/reference/findings/meta-and-runs#lowconfidence) | info | suss read something it couldn't compare. |
| [`unsupportedSemantics`](/reference/findings/meta-and-runs#unsupportedsemantics) | info | A pack found a boundary and can't work out its other side. |
| [`ambiguousProvider`](/reference/findings/meta-and-runs#ambiguousprovider) | warning | One consumer matched two providers, and at most one is right. |
| [`authPolicyMismatch`](#reserved-kinds) | error | Reserved, not reported yet. |
| [`boundaryFieldRequired`](#reserved-kinds) | error | Reserved, not reported yet. |
| [`boundaryConstraintViolation`](#reserved-kinds) | error | Reserved, not reported yet. |
| [`envVarRequiredButUnmarked`](#reserved-kinds) | warning | Reserved, not reported yet. |
| [`opaquePredicateBlocking`](#reserved-kinds) | info | Reserved, not reported yet. |
| [`rpcMethodUnknown`](#reserved-kinds) | error | Reserved, not reported yet. |

### The `intent` list

Code and an intent doc disagree. These appear when you pass `--intent`. See [Intent findings](/reference/findings/intent).

| Kind | Severity | What it means |
|---|---|---|
| [`unimplementedBoundary`](/reference/findings/intent#unimplementedboundary) | error | An intent doc declares a boundary the code doesn't produce. |
| [`uncoveredOutcome`](/reference/findings/intent#uncoveredoutcome) | error | The code never produces an outcome the intent declares. |
| [`outcomeShapeMismatch`](/reference/findings/intent#outcomeshapemismatch) | error | A branch returns a body that disagrees with the one the intent declares. |
| [`undeclaredOutcome`](/reference/findings/intent#undeclaredoutcome) | info | The code returns a status, or reaches a boundary, the intent never mentions. |
| [`renamedBoundary`](/reference/findings/intent#renamedboundary) | error | The code uses a different store of the same system than the intent declares. |
| [`pathWithoutEffect`](/reference/findings/intent#pathwithouteffect) | error | One path lacks an effect the intent says every outcome has. |
| [`valueFromElsewhere`](/reference/findings/intent#valuefromelsewhere) | error | The code takes a column's value from somewhere other than the intent says. |
| [`unreadInputField`](/reference/findings/intent#unreadinputfield) | warning or info | The unit never reads a field the intent says it receives. |
| [`undeclaredInputRead`](/reference/findings/intent#undeclaredinputread) | info | The unit reads a field the intent's `receives` block doesn't list. |
| [`unkeyableBoundary`](/reference/findings/intent#unkeyableboundary) | warning | The intent's boundary can't be keyed. suss didn't check the code against it. |
| [`unlinkedScenario`](/reference/findings/intent#unlinkedscenario) | warning | A PRD scenario has neither a link nor a covering test. |
| [`missingCoveringTest`](/reference/findings/intent#missingcoveringtest) | warning | A scenario lists a test that isn't in the summaries. |
| [`testMissesSubject`](/reference/findings/intent#testmissessubject) | warning | A scenario's test never reaches what the scenario is about, or reaches it only through a mock. |
| [`coveringTestSkipped`](/reference/findings/intent#coveringtestskipped) | warning | A scenario's test is marked to be skipped. |
| [`danglingScenarioLink`](/reference/findings/intent#danglingscenariolink) | warning | A scenario links to an intent or outcome that isn't declared anywhere. |
| [`ambiguousScenarioLink`](/reference/findings/intent#ambiguousscenariolink) | warning | A scenario links to a name two boundary intents share. |
| [`undescribedOutcome`](/reference/findings/intent#undescribedoutcome) | info | A declared outcome isn't linked from any PRD scenario. |

### The `run` list

These are about the run itself. See [Run findings](/reference/findings/meta-and-runs#run-findings).

| Kind | Severity | What it means |
|---|---|---|
| [`nothingPaired`](/reference/findings/meta-and-runs#nothingpaired) | error | suss didn't compare anything, because every boundary was missing a side. |
| [`mostlyUnpaired`](/reference/findings/meta-and-runs#mostlyunpaired) | error | More boundaries went unpaired than `--fail-on-unpaired` allows. |
| [`packNeedsConfig`](/reference/findings/meta-and-runs#packneedsconfig) | warning | An extract left a pack out because it needs an option. |
| [`packPathMissing`](/reference/findings/meta-and-runs#packpathmissing) | warning | A path in a pack config points at something that doesn't exist. |
| [`tsconfigPartlyRead`](/reference/findings/meta-and-runs#tsconfigpartlyread) | warning | TypeScript couldn't read all of a tsconfig. |
| [`readFailed`](/reference/findings/meta-and-runs#readfailed) | warning | One of the project's reads didn't finish. |
| [`contractUnpaired`](/reference/findings/meta-and-runs#contractunpaired) | info | suss didn't compare some operations of a contract document with any code. |
| [`noPackMatched`](/reference/findings/meta-and-runs#nopackmatched) | error | The project has source that doesn't match any pack. |
| [`notCovered`](/reference/findings/meta-and-runs#notcovered) | info | The project has no source in a language suss reads. |
| [`unreadableInput`](/reference/findings/meta-and-runs#unreadableinput) | error | A file in the summaries folder couldn't be read as summaries. |

`FindingKindSchema` and `RunFindingKindSchema` in [`packages/behavioral-ir/src/schemas.ts`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/behavioral-ir/src/schemas.ts), and `IntentFindingKindSchema` in [`packages/intent-ir/src/findings.ts`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/intent-ir/src/findings.ts), are the authoritative lists. `npm run check:findings` fails when these tables, the category pages and those enums disagree.

## Fields

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | Which failure mode this is, one of the values below. |
| `severity` | `error` \| `warning` \| `info` | The default. A `.sussignore` rule can downgrade it. |
| `boundary` | `BoundaryBinding` | Which boundary this is about: a REST endpoint, a table, a channel, a runtime's config, and so on. |
| `provider` | `FindingSide` | The provider's summary, as `{ summary, transitionId?, transitionIds?, field?, onlyWhen?, location }`, where `summary` reads `${file}::${name}`. `transitionIds` is set when several transitions give the one finding, such as two filters that each send a status the document leaves out, and `transitionId` is the first of them. `field` is the field the finding is about, as this side's code spells it, and is set when the finding has no transition to point at. `onlyWhen` is the condition that the filter or middleware sending the cited outcome is registered under, such as `signed_in?` for `before_action :check, if: :signed_in?`. The report prints it as `only when:`. |
| `consumer` | `FindingSide` | The consumer's summary. Always set, even where the finding is about a provider against its own contract; there the two often resolve to the same summary. |
| `description` | string | One line of human-readable text. A finding about a body says every place the two bodies part, such as `items[].courier: the code may return null, and the declared schema says an object`. |
| `confidence` | `{ level, reasons }` | `high` or `low`. A low one lists why, each reason a sentence you can check against the code. See [Confidence](#confidence). |
| `causes` | `FindingCause[]?` | What explains the finding, when suss knows. See [Causes](#causes). |
| `aspect` | `BoundaryAspect?` | Which side of the field this concerns: `read`, `write`, `send`, `receive`, `construct` or `selector`. Absent where the aspect is irrelevant or spans several. |
| `sources` | `string[]?` | Set only when the dedupe pass collapsed identical findings. It lists the providers, or, when one handler was judged against several contract documents that describe the same operation, the documents. |
| `suppressed` | `FindingSuppression?` | Set only when a `.sussignore` rule matched. See [Accept a finding](/guides/accept-a-finding). |

## Severity

Every default severity comes from one question: can you name an input and the wrong result it produces?

- **Error: the code will misread or lose data on an input the other side produces.** The claim is about behavior, both sides are in the run, and measured over the pinned corpus the kind is usually right when it fires.
- **Warning: the two sides disagree and a person has to judge it.** The disagreement is there in the files, and whether it's a defect depends on intent the repository doesn't state.
- **Info: suss is reporting on what it could read.** The finding is about confidence, coverage, or something suss couldn't read. It doesn't claim the code is wrong.

A kind where you can't name such an input and result is a warning. A kind at error whose measured precision over the pinned corpus falls under half moves down until its model improves. `unhandledProviderCase` is a warning for that reason.

## Confidence

Every finding is `high` or `low` confidence. It's low when something the finding rests on went unread, and `reasons` says what.

Confidence never changes a severity. A low finding is still reported. You decide whether it's right. `--confidence high` leaves it out when you only want the findings suss read in full.

| What went unread | Why the finding may be wrong |
|---|---|
| Part of the consumer | It may handle the status there. |
| What a middleware sets, when a path depends on it | The path may never run on this route. |
| Whether one of the provider's outcomes happens, such as a 401 from a middleware that may be registered after the route | The provider may never send what the finding is about. |
| Which values a client puts in the path, when the framework refuses one that doesn't fit the route's type | The client may never send one the framework refuses. |
| A wrapper, or a throw suss couldn't follow | It may send a status the summary doesn't show. |
| The queue or topic a send goes to, when it's a variable nothing in the run sets for that code | It may be a queue the run declares. This covers the send's own finding, and a consumer or a queue on the same bus that seems to get no messages. |
| One side of a queue, topic or other message bus | The sender or the consumer may be in another repository, or in code suss didn't read. |
| Part of a table's name, such as `archive_{table}`, when one declared table fits it | The query may be on another table that no file declares. |
| Which table or other store a query goes to | It may be the one whose column seems to be unused. |
| A value compared with an enum | It may be one of the enum's values. |
| A key of a body that suss couldn't settle, such as one an alias generator the project wrote decides | The body may send the key under another name, leave it out, or send another type. A key the body seems to leave out may be one of the keys whose name didn't settle. |
| A field only some variants of a union body have | The consumer may narrow to those variants in a way suss couldn't follow, or read the field before the guard that narrows. |
| What happens to a struct a Go client returns, stores or passes on, when no response has one of its fields | Nobody may read that field. |
| A body or object the provider allows to be null | The consumer may check for null in a way suss couldn't follow, or read the field only in a condition that checked for null first. |
| A file suss skipped, because of a bug in suss or because it couldn't open the file | The file may have the route, the query or the declaration the finding says is missing. |
| A function suss threw an error on, which is a bug in suss | The function may do what the finding says nothing does, such as send the status or read the field. |
| Part of a side the finding cites, which the extract marked low confidence | The finding repeats the reason the summary records, such as a return that didn't match anything its pack reads. |

A report prints the high-confidence findings first within each severity, and each low one with its reasons. `check`, `map`, `suss_check`, the plugin and the pull request action all take a filter that leaves the low ones out.

Where suss read a side only in part and has no finding to make, it reports a [`lowConfidence`](/reference/findings/meta-and-runs#lowconfidence) note that says which side it read in part.

## Causes

A cause is one fact that explains a finding. A report prints the findings one cause explains once, with the count, the first three boundaries, and a `.sussignore` rule that accepts them all.

| Kind | The fact | Example |
|---|---|---|
| `outcome` | A provider outcome written in one place reaches several routes. | A middleware that sends 401 on every route behind it. |
| `handling` | Calls through one client helper share its handling. | `getJson(path)` ignores 404, and every call through it does too. |
| `shape` | One place a body differs from the shape a contract declares. | The code returns null where the document marks a property optional and never null. |
| `store` | Several fields of one store have no query reading them. | A table an auth library reads where suss can't see it. |

Each cause has a `kind`, a `key` that is equal on two findings exactly when one fact explains both, a `description` in a few words, and a `location` when one place writes the fact.

### Grouping

- Two findings print together only when they are the same kind at the same severity and confidence.
- They reach two boundaries or more between them. Findings with a `store` or `shape` cause can be at one boundary, since the fields of one store or one body are.
- A body finding is explained only by every place it differs at. It groups with findings that differ at exactly the same places.
- Any other finding groups under whichever of its causes the most findings share.

A `shape` cause is one difference at one field of one declared object. Three differences share a cause wherever they appear in one document:

- a null where the document marks a property optional and never null,
- a null where the document has an object and never allows null,
- one code type where the document has one enum.

## Reserved kinds

These six are in the enum, and suss doesn't report them yet. Each is a failure mode different enough from the generic kinds to keep its own name.

- `authPolicyMismatch`: error. The provider requires authentication and the consumer's call doesn't supply it. The request is rejected whenever it runs. It needs auth-policy modeling on both sides, OpenAPI security schemes against the client's own header or interceptor patterns.
- `boundaryFieldRequired`: error. The provider declares a field as required and the consumer doesn't supply it. The provider rejects the request every time: a 4xx, or a component that fails to render. The `aspect` would point at the payload. It takes the place of `requiredHeaderMissing`, `componentRequiredPropMissing` and `graphqlRequiredArgMissing`.
- `boundaryConstraintViolation`: error. The value has the type the provider declared and breaks a value-level rule it declared, such as enum membership or a length. It takes the place of `storageEnumConstraintViolation` and `graphqlEnumValueUnknown`.
- `envVarRequiredButUnmarked`: warning. The code treats `process.env.X` as required (`if (!process.env.X) throw …`) and the runtime contract doesn't mark it required. The code doesn't misread anything while the variable is set. Tightening the contract is a judgement. Emitting it needs a required attribute on the runtime contract's env-var entries first.
- `opaquePredicateBlocking`: info. A pairing pass refused to emit substantive findings because too many predicates on the relevant transitions are opaque. It's per pair, where `lowConfidence` is per summary.
- `rpcMethodUnknown`: error. An rpc client calls a method that isn't declared by any copy of its service in the run. Every call fails on the stub, or with UNIMPLEMENTED when the stub is newer than the server. It's a separate kind because its cause and its fix differ from a field's, as `restMethodOnUnknownPath` is for REST. It needs a reader for `.proto` files and the rpc pairing pass.
