---
title: Findings catalog
description: Every finding suss can report, what it means, and what to do about it.
---

# Findings catalog

Look up the kind a run reported, then open its entry to decide whether it's a bug. A run puts each finding in one of three lists, and a parser that reads only `findings` misses the other two.

## Every kind

### The `findings` list

Two sides of a boundary disagree.

| Kind | Severity | What it means |
|---|---|---|
| [`boundaryFieldUnknown`](#boundaryfieldunknown) | error or warning | Code reads or writes a field the other side doesn't declare. |
| [`boundaryFieldUnused`](#boundaryfieldunused) | warning or info | A side declares a field that isn't read anywhere. |
| [`boundaryShapeMismatch`](#boundaryshapemismatch) | error or warning | Both sides declare a value and disagree about its type or form. |
| [`boundarySelectorMismatch`](#boundaryselectormismatch) | error | A query picks items by something the store doesn't key on. |
| [`unhandledProviderCase`](#unhandledprovidercase) | warning or info | The provider sends a status the consumer doesn't tell apart from the others. |
| [`misreadProviderResponse`](#misreadproviderresponse) | error | A consumer reads a field the response it runs on doesn't include. |
| [`deadConsumerBranch`](#deadconsumerbranch) | warning | The consumer handles a status the provider never sends. |
| [`providerContractViolation`](#providercontractviolation) | error or warning | The handler sends a status or body its contract doesn't declare. |
| [`consumerContractViolation`](#consumercontractviolation) | warning or info | The consumer's statuses or body reads disagree with the contract. |
| [`contractDisagreement`](#contractdisagreement) | warning | Two contract sources for one boundary declare different things. |
| [`contractOperationUnimplemented`](#contractoperationunimplemented) | warning | A contract declares an operation the code doesn't serve. |
| [`restMethodOnUnknownPath`](#restmethodonunknownpath) | error | A client calls a path its own service doesn't serve. |
| [`graphqlUnknownFragment`](#graphqlunknownfragment) | error | An operation spreads a fragment that isn't defined anywhere. The query throws. |
| [`scenarioCoverageGap`](#scenariocoveragegap) | warning | A component branches on a prop its stories never supply. |
| [`messageBusProducerOrphan`](#messagebusproducerorphan) | warning | Code sends to a queue or topic that isn't declared anywhere in the run. |
| [`messageBusConsumerOrphan`](#messagebusconsumerorphan) | warning | A consumer receives from a channel the code never sends to. |
| [`messageBusUnused`](#messagebusunused) | warning | A queue or topic is declared and never used. |
| [`messageBusConsumerDisabled`](#messagebusconsumerdisabled) | info | A rule or subscription deploys switched off. |
| [`repeatUnsafeConsumer`](#repeatunsafeconsumer) | warning | A queue that can deliver a message twice feeds a handler that makes a `POST`. |
| [`unitInvocationTargetUnknown`](#unitinvocationtargetunknown) | warning | Code invokes a deployed unit by a name that isn't deployed anywhere in the run. |
| [`runtimeScopeUnknown`](#runtimescopeunknown) | info | suss couldn't tell which code a runtime runs. |
| [`lowConfidence`](#lowconfidence) | info | suss read something it couldn't compare. |
| [`unsupportedSemantics`](#unsupportedsemantics) | info | A pack found a boundary and can't work out its other side. |
| [`ambiguousProvider`](#ambiguousprovider) | warning | One consumer matched two providers, and at most one is right. |
| [`authPolicyMismatch`](#reserved-kinds) | error | Reserved, not reported yet. |
| [`boundaryFieldRequired`](#reserved-kinds) | error | Reserved, not reported yet. |
| [`boundaryConstraintViolation`](#reserved-kinds) | error | Reserved, not reported yet. |
| [`envVarRequiredButUnmarked`](#reserved-kinds) | warning | Reserved, not reported yet. |
| [`opaquePredicateBlocking`](#reserved-kinds) | info | Reserved, not reported yet. |
| [`rpcMethodUnknown`](#reserved-kinds) | error | Reserved, not reported yet. |

### The `intent` list

Code and an intent doc disagree. These appear when you pass `--intent`. See [Intent findings](#intent-findings).

| Kind | Severity | What it means |
|---|---|---|
| [`unimplementedBoundary`](#unimplementedboundary) | error | An intent doc declares a boundary the code doesn't produce. |
| [`uncoveredOutcome`](#uncoveredoutcome) | error | The code never produces an outcome the intent declares. |
| [`outcomeShapeMismatch`](#outcomeshapemismatch) | error | A branch returns a body that disagrees with the one the intent declares. |
| [`undeclaredOutcome`](#undeclaredoutcome) | info | The code returns a status, or reaches a boundary, the intent never mentions. |
| [`renamedBoundary`](#renamedboundary) | error | The code uses a different store of the same system than the intent declares. |
| [`pathWithoutEffect`](#pathwithouteffect) | error | One path lacks an effect the intent says every outcome has. |
| [`valueFromElsewhere`](#valuefromelsewhere) | error | The code takes a column's value from somewhere other than the intent says. |
| [`unreadInputField`](#unreadinputfield) | warning or info | The unit never reads a field the intent says it receives. |
| [`undeclaredInputRead`](#undeclaredinputread) | info | The unit reads a field the intent's `receives` block doesn't list. |
| [`unkeyableBoundary`](#unkeyableboundary) | warning | The intent's boundary can't be keyed. suss didn't check the code against it. |
| [`unlinkedScenario`](#unlinkedscenario) | warning | A PRD scenario has neither a link nor a covering test. |
| [`missingCoveringTest`](#missingcoveringtest) | warning | A scenario lists a test that isn't in the summaries. |
| [`testMissesSubject`](#testmissessubject) | warning | A scenario's test never reaches what the scenario is about, or reaches it only through a mock. |
| [`coveringTestSkipped`](#coveringtestskipped) | warning | A scenario's test is marked to be skipped. |
| [`danglingScenarioLink`](#danglingscenariolink) | warning | A scenario links to an intent or outcome that isn't declared anywhere. |
| [`ambiguousScenarioLink`](#ambiguousscenariolink) | warning | A scenario links to a name two boundary intents share. |
| [`undescribedOutcome`](#undescribedoutcome) | info | A declared outcome isn't linked from any PRD scenario. |

### The `run` list

These are about the run itself. See [Run findings](#run-findings).

| Kind | Severity | What it means |
|---|---|---|
| [`nothingPaired`](#nothingpaired) | error | suss didn't compare anything, because every boundary was missing a side. |
| [`mostlyUnpaired`](#mostlyunpaired) | error | More boundaries went unpaired than `--fail-on-unpaired` allows. |
| [`packNeedsConfig`](#packneedsconfig) | warning | An extract left a pack out because it needs an option. |
| [`packPathMissing`](#packpathmissing) | warning | A path in a pack config points at something that doesn't exist. |
| [`tsconfigPartlyRead`](#tsconfigpartlyread) | warning | TypeScript couldn't read all of a tsconfig. |
| [`readFailed`](#readfailed) | warning | One of the project's reads didn't finish. |
| [`contractUnpaired`](#contractunpaired) | info | suss didn't read anything that serves or calls a contract document. |
| [`noPackMatched`](#nopackmatched) | error | The project has source that doesn't match any pack. |
| [`notCovered`](#notcovered) | info | The project has no source in a language suss reads. |
| [`unreadableInput`](#unreadableinput) | error | A file in the summaries folder couldn't be read as summaries. |

`FindingKindSchema` and `RunFindingKindSchema` in [`packages/behavioral-ir/src/schemas.ts`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/behavioral-ir/src/schemas.ts), and `IntentFindingKindSchema` in [`packages/intent-ir/src/findings.ts`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/intent-ir/src/findings.ts), are the authoritative lists. `npm run check:findings` fails when these tables, the entries below and those enums disagree.

## Fields

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | Which failure mode this is, one of the values below. |
| `severity` | `error` \| `warning` \| `info` | The default. A `.sussignore` rule can downgrade it. |
| `boundary` | `BoundaryBinding` | Which boundary this is about: a REST endpoint, a table, a channel, a runtime's config, and so on. |
| `provider` | `FindingSide` | The provider's summary, as `{ summary, transitionId?, transitionIds?, field?, location }`, where `summary` reads `${file}::${name}`. `transitionIds` is set when several transitions give the one finding, such as two filters that each send a status the document leaves out, and `transitionId` is the first of them. `field` is the field the finding is about, as this side's code spells it, and is set when the finding has no transition to point at. |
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
| A wrapper, or a throw suss couldn't follow | It may send a status the summary doesn't show. |
| A value compared with an enum | It may be one of the enum's values. |
| A key of a body that suss couldn't settle, such as one an alias generator the project wrote decides | The body may send the key under another name, leave it out, or send another type. A key the body seems to leave out may be one of the keys whose name didn't settle. |
| A field only some variants of a union body have | The consumer may narrow to those variants in a way suss couldn't follow, or read the field before the guard that narrows. |
| A body or object the provider allows to be null | The consumer may check for null in a way suss couldn't follow, or read the field only in a condition that checked for null first. |
| Part of a side the finding cites, which the extract marked low confidence | The finding repeats the reason the summary records, such as a return that didn't match anything its pack reads. |

A report prints the high-confidence findings first within each severity, and each low one with its reasons. `check`, `map`, `suss_check`, the plugin and the pull request action all take a filter that leaves the low ones out.

Where suss read a side only in part and has no finding to make, it reports a [`lowConfidence`](#lowconfidence) note that says which side it read in part.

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

## Generic boundary findings

These four kinds aren't tied to one protocol. The first three come out of every per-domain checker, and the fourth so far only out of the storage one.

Read `binding.semantics.name` to see which domain you are in (`storage`, `runtime-config`, `graphql-operation`, `message-bus`), and `aspect` to see which direction the failure runs in.

They replaced the per-domain enums earlier versions had, where `storageReadFieldUnknown`, `envVarUnprovided` and `graphqlSelectionFieldUnknown` were three names for one thing.

### `boundaryFieldUnknown`

**Severity:** error for a read or a write against a contract in the run, and for a column that a copy of a table and the database disagree on having. Warning for a construct or send aspect, where suss never extracted the provider, and where two declarations of a table disagree and neither is known to match the database.

The consumer references a field the provider's contract doesn't declare. A read of a missing field comes back undefined without raising an error, and the code goes on to branch on a value that was never there.

The construct and send aspects and the missing-provider case stay warnings, because they can't state that outcome.

**Legitimate when:** the provider is in a service or a contract source you haven't extracted. Suppress with `.sussignore` and `effect: mark`.

**A bug when:** a typo, an unfinished rename, or stale code reading a field that was removed. Fix the consumer, or restore the contract.

#### Runtime config

```
[ERROR] boundaryFieldUnknown
  process.env.STRIPE_API_KEY read by chargeCard is not declared in the environment of a deployment that runs it. At runtime it resolves to undefined there, changing which execution paths the code takes.
  read: src/lib/payments.ts::chargeCard (src/lib/payments.ts:14)
  not declared by: Checkout, Refund
  boundary: @suss/runtime-node (os)
  to silence this one, add to the rules in .sussignore.yml:
    - kind: boundaryFieldUnknown
      boundary: "runtime-config STRIPE_API_KEY"
      consumer: { field: "STRIPE_API_KEY" }
      deployments: ["Checkout","Refund"]
      reason: TODO say why you accept this
```

One finding covers one read, however many deployments run it without the variable.

The rule it prints accepts the variable in the deployments the finding lists, and keeps matching when the code that reads it moves to another file. A deployment the rule leaves out, including one added later, is still reported.

A deployment runs a read when a call from its handler reaches the function that makes it. So a client file every handler imports is charged only to the handlers that call into it.

A read in a file that a deployment loads but never calls into is listed under `unchecked.runtimeConfig` instead.

A read the code already copes with isn't reported. That is a read with a fallback, as in `process.env.STRIPE_API_KEY ?? ""`, or one whose value is used only after a presence test, when the path a missing value takes returns instead of throwing:

```ts
const key = process.env.STRIPE_API_KEY;
if (!key) {
  return { statusCode: 500, body: "payments are not configured" };
}
```

The summary marks such a read `defaulted: true` on its `config-read` effect, and the check leaves it out. The code already says what happens when the variable is missing.

To see the finding, read the variable where the code uses it without a test, as `chargeCard` does above.

#### GraphQL

```
[ERROR] boundaryFieldUnknown
  GraphQL operation "GetUser" selects "User.email" but the provider's schema doesn't declare that field on "User". The selection is probably left over from before a schema change.
```

The server rejects the whole operation at validation, so every operation using that selection fails outright. A selection kept in a shared fragment breaks every operation that spreads it.

#### Message bus

The consumer reads a field off the message body:

```
[WARNING] boundaryFieldUnknown
  OrderConsumer.handler reads "totalAmount" off a message on aws_sqs channel "OrdersQueue" but this run has no producer that sends "totalAmount". Either a producer renamed or removed the field, or the consumer expects a field that was never sent.
```

A queue takes a string. Neither side type-checks the payload, and the consumer throws on every message.

A producer whose body suss can't read takes the channel out of the comparison. A missing finding here doesn't mean the two sides agree.

#### Storage

A project declares a table twice, such as a Drizzle copy of the tables a Rails schema owns:

```
[ERROR] boundaryFieldUnknown
  orders.producttype: src/db/schema.ts declares the column and db/schema.rb has no such column. Every query through the copy that selects it fails.
```

A dump of the database, such as Rails' `db/schema.rb`, is the provider, and the other declaration is the copy.

| Case | Reported as |
|---|---|
| The copy declares a column the database lacks. | error |
| The copy leaves out a NOT NULL column without a default. The database refuses every insert through it. | error |
| The copy leaves out a nullable or defaulted column, which is how Drizzle and Prisma are meant to be used. | not reported |
| A column is on one side only, and neither declaration is known to match the database. | warning, since either side could be out of date |

Two declarations are compared only when their primary keys agree, as described under `boundaryShapeMismatch`. The rule suss prints for one of these keys on the store and the field, such as `boundary: "postgresql:orders"` with `consumer: { field: "productType" }`.

### `boundaryFieldUnused`

**Severity:** warning, dropping to info where suss couldn't run the check at all.

The provider declares a field the consumers never reference. You can't name an input that gives a wrong result here: an unread field doesn't break anything at runtime, and whether it's dead or reserved is intent the repository doesn't state.

```
[WARNING] boundaryFieldUnused
  Checkout declares environment variable STRIPE_KEY but its codeScope has no code that reads process.env.STRIPE_KEY.
```

**Legitimate when:** the field is reserved for something that hasn't landed, or read by code outside the extracted scope. Suppress.

**A bug when:** it's dead config from a removed feature, or a renamed field the contract still declares. Take it out of the contract, or restore the consumer.

#### The info form

The info form means the run couldn't run the check at all:

```
[INFO] boundaryFieldUnused
  cloudformation:template.yaml declares environment variables and these summaries have no environment read in them, so whether code reads them was not checked. If the code reads process.env, extract with the node pack in the framework list (-f node) so the reads are in the summaries.
```

#### Storage

suss stays quiet when any caller reads the table with a default shape (`["*"]`), because then it can't tell whether those callers use the column.

A query that asks for some columns isn't default-shape. So a Prisma call with a `select` or an `include` still leaves the check running over the columns it didn't ask for.

A column a query filters on counts as read, whether the query reads the rows it picks or writes them. For example, `deleteMany({ where: { expires: { lt: cutoff } } })` reads `expires`. An `aspect` of `read` means the field has writers but no readers.

Several unread fields of one store share a [`store` cause](#causes) and print as one group. A library that reads the table where suss can't see it, such as an auth adapter's accounts table, explains all of them, and the rule the group prints accepts them together.

### `boundaryShapeMismatch`

**Severity:** error or warning, depending on the emitter and the case.

Both sides declare the value and disagree about its form: its type, its nullability, its content type. The `aspect` says which side found the disagreement. The metric checker and the storage checker emit it.

**Legitimate when:** the consumer coerces the value before using it. For two declarations of a table, when the copy only ever reads the column and handles both forms.

**A bug when:** it doesn't. The side that reads the value will act on something other than what arrives. For two declarations of a table, change the copy to match the database, or regenerate it from the database.

This kind is where the message-bus body-shape pairing will report, along with the type-aware runtime-config and GraphQL checks. It takes the place of the per-domain shape kinds earlier versions reserved: `storageTypeMismatch`, `graphqlVariableTypeMismatch`, `requestBodyShapeMismatch` and the rest.

#### Metrics

A monitoring alert compares a series against a single number, but the resource that declares the series says its measurements are a histogram of buckets. There's no single number to compare:

```
[ERROR] boundaryShapeMismatch
  google_monitoring_alert_policy.sweep_refused_sustained#0 compares logging.googleapis.com/user/sweep-refused against a single number, and google_logging_metric.sweep_refused declares that metric's measurements as a histogram of buckets, so there is nothing for the comparison to run against unless the reading reduces each window to a single number first, by setting aggregations.per_series_aligner to one of ALIGN_PERCENTILE_99, ALIGN_PERCENTILE_95, ALIGN_PERCENTILE_50, ALIGN_PERCENTILE_05.
```

Both sides have to say what the value is. When a metric's summary has no `metadata.metricContract.values`, or a reading has no `metadata.metricReading.comparesTo`, suss doesn't compare them.

#### Storage

A project declares a table twice, and the two declarations of a column disagree:

```
[ERROR] boundaryShapeMismatch
  attachments.blob_id: db/schema.rb declares uuid and src/db/schema.ts declares bigint. The database contains uuid values the copy cannot read, and refuses the bigint it writes.

[ERROR] boundaryShapeMismatch
  attachments.created_at: src/db/schema.ts declares a database default and db/schema.rb doesn't declare one on a NOT NULL column. An insert through the copy that leaves it out is refused.
```

| Difference | Reported as |
|---|---|
| The type family differs. Lengths, precisions and enum values are ignored. `varchar` and `text` are one family, and so are `timestamp` and `timestamptz`, and `json` and `jsonb`. | error |
| Nullability differs, in either direction. | error |
| The copy declares a database default the database lacks, on a NOT NULL column, where an insert that leaves it out is refused. | error |
| The copy declares a database default the database lacks, on a nullable column, where NULL is stored silently. | warning |
| The database has a default the copy lacks. | not reported, since the copy supplies a value every time |
| A foreign key points at a different table on each side. | warning |
| A default is on one side only, and neither declaration is known to match the database. | warning, since either side could be out of date |

A type suss has no family for leaves the column unchecked.

Two declared stores are one table when the storage pass would pair them with one query: the engines agree, the scopes are equal, and a name of one agrees with a name of the other, such as a Prisma model's `@@map`.

Each column is compared under the name the database stores it by. `blobId: bigint("blob_id")` is the column `blob_id`. Relations and other derived fields are left out.

A dump of the database is the provider, then a schema with its own migrations beside it, then the file whose path sorts first. A declaration the project marks as the source outranks all three.

#### Primary keys

Columns are compared only when the two primary keys agree on their columns and families.

Two databases can each have a `users` table, such as an auth library's beside an application's own. So keys that differ give one warning for the table in place of every column finding:

```
[WARNING] boundaryShapeMismatch
  users: db/schema.rb keys it on id (uuid) and prisma/schema.prisma keys it on id (String). These may be two databases that each have a table of this name. suss didn't compare any column. If they are, give each its own scope.
```

A side that doesn't declare a primary key leaves the table unchecked.

### `boundarySelectorMismatch`

**Severity:** error.

The consumer picks items by something the provider doesn't key on. A store that accepts only its key attributes refuses the request outright. Every run of this query fails.

```
[ERROR] boundarySelectorMismatch
  InvoiceListFunction.handler picks items on InvoicesTable by "customerId", which is not one of its key attributes (invoiceId). aws.dynamodb refuses a request keyed on anything else, so this fails when it runs.
```

**Legitimate when:** never. The store refuses the query outright.

**A bug when:** always. Query by an attribute the store keys on, or add an index for the one you want.

A contract without `metadata.storageContract.identifies` isn't checked, and neither is an access without a selector.

A query through a secondary index pairs against that index's summary. It's checked against the index's key rather than the table's.

## REST findings

### `unhandledProviderCase`

**Severity:** warning, or info for several situations under one status.

The provider produces a status, or a body case within a status, and the consumer doesn't have a branch that tells it apart. The consumer hits its fall-through path, throwing, returning undefined, or ignoring the answer.

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:13)
  consumer: src/orderPanel.ts::loadOrder (src/orderPanel.ts:1)
  boundary: express (http) GET /orders/:id
```

You can't name an input and a wrong result here. The fall-through may be exactly what the author intended, and over the pinned corpus this kind was wrong far more often than right.

The narrower case, a path that will misread a response, is `misreadProviderResponse` below, and that one is an error.

**Legitimate when:** the consumer doesn't care, because it has a `try`/`catch` or because the throw path is right.

**A bug when:** the consumer ignores the status. Add a branch, such as `if (res.status === 404) return null`.

#### Handled statuses

A consumer can handle a failure by what the body says instead of by its status:

- `if (res.error) showError(res.error)` handles a 404 that sends `{ error }` when the 2xx bodies don't have an `error`.
- The `else` of `if (data.exists) { ... } else { showError() }` handles a 400 whose body has no `exists`, or sends it as `false`, when a 2xx body has one. That `else` has to do something: without an `else`, the 400 is still reported.

A provider response declared as a range, such as an OpenAPI `4XX`, is one declared response that may arrive with any status in it.

It counts as covered when the consumer covers any member, whether that's a branch on 404, a `!res.ok` guard, or a catch on a throwing client.

When the consumer doesn't cover any member of a range, the finding is reported once, saying `Provider produces statuses in the 4XX range but no consumer branch handles any of them`.

#### One status in several situations

When the provider returns one status under several conditions and the consumer has a single branch for it, the finding says `Provider returns status 200 in 3 different situations, and the consumer treats them all the same`, at info.

It appears only when suss read every one of those bodies and they differ in a field or a literal, because that difference is the only thing a client could tell them apart by.

Bodies that match, or one suss couldn't read, don't give the client anything to tell apart, and there's no finding.

#### Partly read consumer

The finding stays a warning, marked [low confidence](#confidence), when part of what it rests on went unread:

- Some of what the consumer does didn't match a pack terminal, or its read threw. The consumer may handle the status there.
- An error handler adds the status, and the run couldn't tell whether it catches what the route throws.
- The consumer may test the situation in a condition suss couldn't read.

### `misreadProviderResponse`

**Severity:** error.

The path runs on a response the provider sends, reads a field that response's body doesn't include, and doesn't test anything that tells that response apart from one that does include it. Whatever the path does with the value runs on undefined.

```
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "customerName", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: src/api.ts::get (src/api.ts:13)
  consumer: src/orderPanel.ts::loadOrder (src/orderPanel.ts:1)
  boundary: express (http) GET /orders/:id
```

`unhandledProviderCase` is about coverage. This kind is about behavior: whether the code reads something the other side never supplies, the same test the storage and GraphQL read checks make.

**Legitimate when:** the provider sends the field through a path suss couldn't read, a wrapper or a spread it flattened away. Suppress.

**A bug when:** a rename or a copy-paste left the consumer reading a field this endpoint never sends. Fix the read, or fix the provider.

#### Exceptions

It's narrow on purpose.

- A field any of the consumer's guards test is never reported. `if (res.error)` is how the consumer tells the failure body apart. `error` coming back undefined on the 200 is what it was testing for.
- A body with spreads or an opaque shape isn't checked, and a status the provider returns across several transitions fires only when every one of them lacks the field.
- A field no variant of a union body (such as an OpenAPI `oneOf`) has is reported at high confidence. A field only some variants have is covered when the branch's guards leave only variants that have it, such as after `body.kind === "link"`. Otherwise it's reported at low confidence, since the branch may read it before the guard.
- Reading a field off a body or nested object the provider allows to be null is reported at low confidence. A guard that rules the null out, such as `if (body.courier)` or `body.courier !== null`, clears it, and so does reading with `?.` every time. `body.courier !== undefined` doesn't, since a null gets past it.
- The branch has to run on the response: a status guard, a range such as `!res.ok`, or the fall-through over the 2xx class. A guard is read the way round it's written. The `else` of `res.status === 200` and the code after `if (res.ok) return` never run on a 200. A branch guarded on a body field never runs on a response whose body can't satisfy the guard.
- A response declared as a range is one response that may arrive with any status in it. A branch on 404 is judged against the `4XX` body, and the finding mentions the range.

#### Reads

A read counts whatever name the consumer gave the body on the way. Each of these reads `customerName` off the body:

::: code-group

```ts [TypeScript]
const order = await res.json();
order.customerName;

const { customerName } = await res.json();

res.json().then((order) => order.customerName);

// axios's data
const { data } = await axios.get(`/orders/${id}`);
data.customerName;

// the value a project helper returns from res.json()
const body = await readBody(res);
body.customerName;
```

```py [Python]
# directly
resp.json()["customer_name"]
resp.json().get("customer_name")

# through a name
body = resp.json()
body["customer_name"]
body.get("customer_name")
```

```rb [Ruby]
JSON.parse(response.body)["customer_name"]
JSON.parse(response.body).fetch("customer_name")
JSON.parse(response.body).dig("customer_name")
```

:::

A method called on a field, such as `order.lines.map(...)`, reads only `lines`.

### `deadConsumerBranch`

**Severity:** warning.

The consumer has a branch for a status the provider never produces. It usually comes from a consumer copy-pasted off another endpoint.

```
[WARNING] deadConsumerBranch
  Consumer expects status 410 but provider never produces it
  provider: src/api.ts::get (src/api.ts:5)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: express (http) GET /orders/:id
```

The branch never runs and doesn't cause a misread. There's no wrong result to name. Whether to delete the branch or fix the provider is a judgement.

**Fix:** delete the branch, or add the missing status to the provider's contract.

#### Exceptions

A status inside a range the provider declares (404 against an OpenAPI `4XX`) counts as produced, and a provider with a `default` response produces any status. Neither makes a branch dead.

A provider suss read only in part may send a status its summary doesn't show. A branch on one of those statuses is still reported, marked [low confidence](#confidence) with the reason:

- A route behind a wrapper suss couldn't read, such as one a library factory built, can send a redirect or a failure from it.
- A route that throws something without an error handler to catch it gets a status from the framework.

### `providerContractViolation`

**Severity:** error, and warning for a declared status the handler never produces.

The provider produces a status or a body its declared contract doesn't include. A caller built to the contract meets something the contract never told it about and takes a path written for something else.

```
[ERROR] providerContractViolation
  Handler produces status 422 which the openapi document does not declare
  provider: src/api.ts::post (src/api.ts:13)
  consumer: openapi:openapi.yaml::POST /orders (openapi:openapi.yaml:7)
  boundary: express (http) POST /orders
```

The other direction is a warning, because a document routinely declares the 401 the middleware sends or the 404 the router sends:

```
[WARNING] providerContractViolation
  The openapi document declares response 410, and the handler has no path that produces it
```

A body that doesn't match lists every place it differs:

```
[ERROR] providerContractViolation
  Handler returns a body on status 200 that does not match the declared schema: items[].courier: the code may return null, and the declared schema says an object
```

**Fix:** add the status to the contract, or take it out of the handler. For a declared status the handler never produces, suppress it when something in front of the handler sends it.

#### Contract side

Where the contract is written in the handler's own code, as with ts-rest or hono-openapi, the provider and consumer fields point at one summary. The checker skips the comparison when the contract source is derived from the implementation.

Where the contract is a separate document read with `suss contract`, the document is the consumer side.

A declared 5XX isn't reported at all. A status that several paths send, such as two filters that each refuse with 403, is reported once, and the description lists the code that sends it.

#### Partly read handler

A finding about one keeps its severity and is marked [low confidence](#confidence):

| What suss couldn't read | Findings marked low |
|---|---|
| The whole handler, part of what it returns, or one of its statuses | Every declared status it's said never to produce |
| A filter in front of it | A declared redirect or failure it's said never to produce |
| Whether an error handler catches what it throws | A declared 4xx it's said never to produce |
| What a middleware sets, when a path depends on it | A status or a body on that path |
| A value compared with an enum, such as a string the handler builds | The body, since the value may be one the enum allows |
| A key of the body, such as a model's key that an alias generator the project wrote decides | The body at that key, and a required key the body seems to leave out when the name of any key in it didn't settle |

Every `unhandledCase` gap on the provider is reported here. An `unreadOutcome` gap isn't. It comes out as `lowConfidence` at info, because the pack has no pattern for what the handler returns.

#### Two functions serving one route

When two functions serve one operation's route, such as two API versions a header picks between, an operation named after one of them is compared with that one. A generator writes such a name as `OrdersController_2024_06_11_getOrder`.

Otherwise each function is compared, and only a finding every one of them shows is reported.

### `consumerContractViolation`

**Severity:** warning, and info for a read of a field the contract declares optional.

The consumer's expected statuses or body reads disagree with the contract. It handles a status the contract doesn't declare, fails to handle one the contract requires, or reads a body field the contract doesn't promise.

```
[WARNING] consumerContractViolation
  Contract declares response 404 but consumer does not handle it
  provider: openapi:openapi.yaml::GET /orders/{id} (openapi:openapi.yaml:12)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: openapi (http) GET /orders/{id}
```

You can't state a wrong result against a contract alone: a branch for an undeclared status never runs, and a missing branch may be the intended fall-through.

**Legitimate when:** the consumer doesn't care, because a wrapper throws on the status and something above catches, or because the declared response never arrives on this caller's path.

**A bug when:** the consumer falls through to a path written for a different answer. Handle the status, or take it out of the contract if the provider doesn't serve it.

A contract's range and `default` entries widen what's declared. A branch on 404 agrees with a declared `4XX`, and every status counts as declared against a contract with a `default`. A declared range is reported once when the consumer doesn't handle any member of it.

A consumer suss read only in part is still told it leaves a declared status unhandled, marked [low confidence](#confidence).

### `contractDisagreement`

**Severity:** warning.

Two or more contract sources describe the same boundary and declare different things. `sources` lists every contributor.

```
[WARNING] contractDisagreement
  Sources disagree on status 500 at GET /pets/{id}: declared by [GetPet], not declared by [GET /pets/{id}]
    also from: openapi:public.yaml::GET /pets/{id}
  boundary: apigateway (http) GET /pets/{id}
```

At most one of them is right, and the repository doesn't say which.

**Legitimate when:** the sources describe different deployments of the same route, where one serves a status the other can't.

**A bug when:** they describe one deployment. One of them is stale and the run can't tell which. Someone who knows which document is maintained has to decide.

### `contractOperationUnimplemented`

**Severity:** warning.

A contract source declares an operation that isn't implemented by any extracted provider.

```
[WARNING] contractOperationUnimplemented
  The openapi contract declares POST /orders/{id}/refunds and there is no extracted provider that implements it.
  boundary: openapi (http) POST /orders/{id}/refunds
```

**Legitimate when:** the document describes this code and also operations another service serves, such as one spec for two services behind a gateway, or the handler is registered through a framework or a route table suss doesn't read. Suppress the operations the other service serves.

**A bug when:** the operation was removed from the code and the contract still declares it. Take it out of the contract.

#### Documents

Each document is judged separately. The finding fires only for a document the code serves at least one operation of, because a served operation is the evidence that the document describes this code.

When the code doesn't serve any operation of a document, its operations aren't reported.

The document may be the contract of a service this code calls, or of a server suss couldn't read. When the code doesn't call it either, the run gets one [`contractUnpaired`](#contractunpaired) note about it.

#### Route matching

An operation meets a route of the same shape however each side spells the parameter. `/orders/{order_id}` is served by `/orders/:pk`.

The exception is a route that describes a different resource. When the parameter names disagree, and the code serves the document's other methods for that path only at a longer path below the route, the operation is reported. `/relations/:collection/:field` does that for a document's `/relations/{id}`.

### `restMethodOnUnknownPath`

**Severity:** error.

A client calls a path its own service doesn't serve. Someone renamed or removed the route and left the client calling the old one. Every call gets a 404, or a 405 when the service serves the path under another method.

`fixtures/missing-route-nextjs` is a Next.js app whose order route was renamed from `summary` to `totals`, with the order panel still calling the old name:

```ts
// app/api/orders/[id]/totals/route.ts
export async function GET(_request: Request, context: { params: { id: string } }) {
  return NextResponse.json({ id: context.params.id, total: 42 });
}

// lib/panel.ts
export async function loadSummary(id: string) {
  const res = await fetch(`/api/orders/${id}/summary`);
  return (await res.json()).total;
}
```

<!-- suss:example fixture=missing-route-nextjs -->

```bash
suss extract -p tsconfig.json -f nextjs -f fetch -o .suss/code.json
suss check --dir .suss
```

<!-- suss:excerpt -->

```
[ERROR] restMethodOnUnknownPath
  loadSummary calls GET /api/orders/{id}/summary, and shop, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.
  consumer: lib/panel.ts::loadSummary (lib/panel.ts:4)
  service: shop, 1 route read
  boundary: fetch (http) GET /api/orders/{id}/summary
  to silence this one, add to the rules in .sussignore.yml:
    - kind: restMethodOnUnknownPath
      boundary: "GET /api/orders/{id}/summary"
      consumer: { summary: "lib/panel.ts::loadSummary" }
      reason: TODO say why you accept this
```

**Legitimate when:** something suss doesn't read serves the path: a reverse proxy or a load balancer rule in front of the app, a route a plugin adds, or a file the build copies in. Suppress the call with the rule it prints.

**A bug when:** the route was renamed or removed and the client wasn't updated, or the client has a typo in its path. Point the client at the route that serves it now, which is usually among the routes nearby.

In the JSON, `provider` repeats the consumer, since there is no route to point at.

`target` gives the service, how many routes suss read for it, and the routes nearby. Those are the ones at the same path with another method, and the ones whose path differs from the call's in one written segment, which is usually where the route moved.

#### Conditions

A call that doesn't pair with anything is reported only when suss read enough to say the route isn't there. All four of these have to be true:

1. suss knows which service the call goes to.
2. It read the whole call.
3. It read the service's whole route table.
4. The service doesn't have a route that can take the call, whatever its parameters are. A call to `/workspaces/{id}/{kind}` may reach `/workspaces/{id}/invites`.

A call that meets everything but the first goes under `unchecked.routes` in the JSON, with the reason, and the text report lists it.

That keeps "suss checked and didn't find anything" apart from "suss couldn't tell which service the call goes to". The usual case is a relative call from a frontend package that doesn't serve any routes itself and reaches the API through a proxy.

#### Target service

- A relative URL goes to the workspace whose code makes the call.
- A base URL the deployment sets, such as `${process.env.API_URL}/orders` with `API_URL` in a `wrangler.toml`, goes to the one service that serves routes under the path the base gives. The exception is a deployment that sets it to a public host, which may be another company's API.
- A service with a route below a base the deployment sets, described under [the route table](#fully-read-route-tables) below, may serve under any path. It counts as serving under the call's path.
- A call to a host the code writes out isn't reported. It may be another company's API, or a service in this run that isn't tied to a workspace.
- A Python run doesn't give its routes a workspace, so a relative call from a frontend package goes under `unchecked.routes`. A client whose base URL a deployment sets, such as a Worker's `wrangler.toml` or a Lambda's `serverless.yml`, reaches them.

#### Fully read calls

The method is known, and every segment of the path is text or a whole-segment parameter. These calls aren't reported:

- a path with a piece suss couldn't read in full, such as `{slug}.json`,
- a base URL that isn't set anywhere,
- a default taken over an environment variable suss couldn't read, as `${process.env.API_URL ?? ""}/orders`, including when that default reaches the call through a name, an import, a field or the value a client is built with.

A call on a client built on a base suss couldn't read isn't reported either:

::: code-group

```ts [TypeScript]
axios.create({ baseURL: process.env.API_URL })
```

```py [Python]
httpx.Client(base_url=os.environ["API_URL"])
```

```rb [Ruby]
Faraday.new(url: ENV["API_URL"])
```

:::

A write to a library's default base anywhere in the run, as `axios.defaults.baseURL = process.env.API_URL`, does the same for every relative call on a client of that library that doesn't set a base. Such a client has `urlPartUnread` on its http metadata.

#### Fully read route tables

Every route has a method and a path, and the path doesn't start with a base the deployment sets.

A route written `` app.get(`${process.env.ROOT}/health`, h) `` is `GET {ROOT}/health`. A call to `/shop/health` reaches it when the deployment sets `ROOT` to `/shop`. The run doesn't say what `ROOT` is. A service with such a route isn't checked.

There's no catch-all route. The framework pack that read each route states what else in the framework serves requests, and the call doesn't fall under any of them. A service whose pack doesn't state any of this, such as one Hono serves, isn't checked.

| Pack | What else it reads as serving requests |
|---|---|
| Next.js | Pages and metadata files, the files under `public`, the rewrites and redirects `next.config` exports, and the matcher `middleware.ts` or `proxy.ts` exports, in TypeScript or JavaScript. A rule a host, a header or a cookie decides still covers its path. |
| Express | `express.static` and the proxy libraries it lists. |
| Rails | The files under `public`. An engine `mount` covers the path it puts the engine under. |
| FastAPI | The docs pages and the OpenAPI document the app serves, each `mount` under its path, a route added by `add_api_route` or `add_route`, middleware added by `add_middleware`, and an error handler added for the not-found error. |
| flask-restx | Flask's static folder, Flask's own routes and the blueprints the app registers, and the Swagger UI and `swagger.json` flask-restx serves. |

What a pack can't read covers part of the route table, and a call to that part isn't reported:

| Pack | What it can't read | What that covers |
|---|---|---|
| Next.js | A `next.config` wrapped in a plugin call, written with `module.exports`, or spreading an object it can't follow into the config or into a rule | every path |
| Next.js | A `next.config` that sets `basePath`, `i18n`, `pageExtensions` or `exportPathMap` | every path |
| Next.js | A route file suss didn't read a route from, such as a `pages/api` file whose default export is re-exported from another module | its own path, for every method |
| Next.js | A `.js` route file beside the others that the TypeScript program leaves out | its own path, for every method |
| Express | A mount of anything the pack can't follow | the mount's prefix |
| Express | A mount whose prefix doesn't read, such as `app.use(settings.basePath, orders)`, or reads only as a default the deployment may replace, such as `app.use(process.env.BASE_PATH ?? "", orders)` | every path |
| Rails | Any other declaration in `config/routes.rb` the pack doesn't read. That includes a route, and every route under a `scope`, whose path doesn't read, such as `scope ENV.fetch("BASE_PATH") do`. | every path |
| Rails | A route whose controller suss doesn't recognize, such as one built on `ActionController::Metal` | its own path |
| FastAPI, flask-restx | A route added on a router, a blueprint or a namespace whose prefix suss can't put together | every path |
| FastAPI, flask-restx | Middleware the library doesn't ship | every path |
| FastAPI, flask-restx | An `include_router` or `add_namespace` of something the route table doesn't read | its prefix |
| FastAPI, flask-restx | Middleware, a `before_request` hook or an error handler registered on the app by a decorator, when it responds with anything but an error status | every path |

## GraphQL findings

Most GraphQL failures come through the generic kinds: `boundaryFieldUnknown` for a selection the schema doesn't declare, `ambiguousProvider` for one field two services implement. This kind is about how GraphQL clients ship documents.

### `graphqlUnknownFragment`

**Severity:** error.

The operation ships a document that spreads an undefined fragment, and there's no fragment registry configured. The query throws when it runs.

```
[ERROR] graphqlUnknownFragment
  GraphQL operation "<anon>.CheckOrderInvoicesStatus" ships a document spreading "...Invoice" without a definition, and there is no fragment registry configured, so the query throws `Unknown fragment: Invoice` when it runs.
  consumer: fixtures/apollo-client/dangling-fragment/provider.tsx::<anon>.CheckOrderInvoicesStatus
  boundary: apollo-client (http)
```

**Legitimate when:** the call site never runs, as with dead code behind a disabled flag. Suppress, or delete the code.

**A bug when:** the import points at the raw source document instead of the codegen output. Import the composed document, or register the fragment on the cache.

Three things have to be true before it fires:

1. The document that reaches the call site is the one with the dangling spread. A codegen-composed version that defines the fragment never fires it.
2. suss read every client construction in the project, and they all leave out the fragment registry, the one runtime mechanism that could supply the definition. A client whose construction the pack can't see counts as unknown, and an unknown client gives the info-level `lowConfidence` finding instead.
3. The spread has no definition anywhere in the shipped document.

## React and Storybook findings

### `scenarioCoverageGap`

**Severity:** warning.

A component has a conditional branch that turns on a prop, and its stories never supply that prop.

```
[WARNING] scenarioCoverageGap
  Component "Badge" has a conditional branch on prop "urgent" but there is no story that supplies it (stories: Plain). The branches depending on "urgent" have no declared scenario exercising them.
  provider: src/Badge.tsx::Badge (src/Badge.tsx:1)
  boundary: react (in-process)
```

This doesn't affect runtime behavior. The branch has no story declaring it, and whether it needs one is a judgement.

**Fix:** add a story that exercises the branch.

## Message-bus findings

### `messageBusProducerOrphan`

**Severity:** warning.

Code sends to a queue or a topic that isn't declared by any provider in the analyzed scope.

```
[WARNING] messageBusProducerOrphan
  handler sends to aws_sqs channel "https://sqs.us-east-1.amazonaws.com/123456789012/AuditQueue", but this run has no declaration of the channel and no handler that receives from it. The channel may be declared in a stack or repository this run did not read, or not be set up yet. If neither is true, the channel name is wrong.
```

The queue may be declared in a stack suss didn't read. Without the provider side in the run, you can't state a wrong result.

**Fix:** add the contract source that declares the queue, or suppress.

An EventBridge send reaches a rule when the rule's pattern lets it through. So a send whose literal `Source` the pattern doesn't list is an orphan even when a rule routes its detail-type.

A send whose source isn't a literal, or a rule that filters with a prefix, may match, and then suss doesn't report a finding.

A background job is never reported here. A job sent by its name, such as Celery's `send_task`, usually runs in another service, and one sent through its code always has that code in the run.

### `messageBusConsumerOrphan`

**Severity:** warning.

A consumer is wired to receive from a channel that the project's code never sends to.

```
[WARNING] messageBusConsumerOrphan
  ChargeWorkerFunction.FromCharges is wired to receive messages from aws_sqs channel "ChargesQueue" but the project has no code that sends to this channel. Either the channel is no longer used, or the producer lives outside this repository.
  boundary: cloudformation (aws_sqs)
```

**Legitimate when:** the producer is in another repository, which one run can't see.

**A bug when:** the producer was meant to be here. Without a producer the consumer never runs, and the deploy doesn't warn you about it.

A delivery the template declares counts as a producer: a queue's redrive policy fills its dead-letter queue, and a rule target or an SNS subscription fills its queue. So a consumer of a dead-letter queue, or of a queue a rule delivers to, isn't reported.

Neither is a rule whose pattern matches events AWS services send, such as `source: [aws.s3]`, or a rule that doesn't list a detail-type.

A background job on ActiveJob, Sidekiq, Celery or BullMQ never gets this finding. A scheduler such as `sidekiq.yml`, Solid Queue's `recurring.yml` or Celery beat can enqueue a job by its name from a config file, and suss doesn't read those files.

A job is also often enqueued by another service, or through code suss can't follow to the queue. So a job that the run's code never enqueues may still run.

### `messageBusUnused`

**Severity:** warning.

A queue or a topic is declared in infrastructure and neither produced to nor consumed from anywhere in the project.

```
[WARNING] messageBusUnused
  aws_sqs channel "LeftoverQueue" is declared in infrastructure, but this run has no code that sends to it or receives from it. It is often left over from a feature that was removed.
  boundary: cloudformation (aws_sqs)
```

It doesn't break anything at runtime. Whether to remove it is a judgement.

**Legitimate when:** something outside the project uses it, or it's kept on purpose for a consumer that hasn't landed.

**A bug when:** the feature it belonged to is gone. This is cleanup.

A queue that another queue redrives into, that a rule or a subscription delivers to, or that a function uses as its dead-letter queue or destination has a producer and isn't reported.

A rule's channel isn't reported when the rule has any target, even one suss doesn't read, such as a state machine.

### `messageBusConsumerDisabled`

**Severity:** info.

A rule or a subscription deploys switched off. Its target doesn't receive anything until someone enables it.

```
[INFO] messageBusConsumerDisabled
  ChargeWorkerFunction.NightlyRule is wired to eventbridge channel "schedule:NightlyRule" through "NightlyRule", which is deployed disabled. It doesn't receive anything until someone switches it on, so it is not counted as a consumer of the channel.
  boundary: cloudformation (eventbridge)
```

**Legitimate when:** someone switched it off deliberately. This kind is info because that's the common case.

**A bug when:** someone meant to enable it and didn't. This is the only finding that reports it.

This pass doesn't count the subscription as a consumer anywhere:

- A producer whose only subscriber is disabled comes out as `messageBusProducerOrphan`.
- The disabled rule is never reported as a waiting `messageBusConsumerOrphan`.
- Its channel isn't reported as `messageBusUnused`, because a rule someone switched off on purpose isn't an orphan resource.

### `repeatUnsafeConsumer`

**Severity:** warning.

An SQS queue that isn't FIFO can deliver one message more than once, and the handler draining it makes a `POST` to another service while handling it. A second delivery makes that call again. The customer gets charged twice, or gets two orders.

```
[WARNING] repeatUnsafeConsumer
  SQS queue "ChargesQueue" can deliver one message more than once, and handler makes POST /v1/charges while handling it. A second delivery makes that call again. If the far side takes an idempotency key and this call sends one, the repeat is harmless and the finding can be accepted. A summary does not record the headers a call sends, so suss cannot tell.
  consumer: src/handlers/chargeWorker.ts::handler (src/handlers/chargeWorker.ts:3)
  boundary: cloudformation (aws_sqs)
```

A call that sends an idempotency key is safe and still reported, because a summary doesn't record the headers a call sends. Suppress those.

These are left alone:

- a FIFO queue,
- `GET`, `PUT`, `PATCH` and `DELETE`, which land on the same resource twice,
- a storage write, since whether a repeat overwrites the same row or appends a new one turns on where the key's value came from, and a summary doesn't say that today.

Both gaps come down to the same missing piece: a summary can't yet state that a call is idempotent, and on what. Issue #516 describes what that would take.

## Unit-invocation findings

### `unitInvocationTargetUnknown`

**Severity:** warning.

Code invokes a deployed unit by name, and the run's deployment sources don't declare a unit by that name. The name is read off the call: a literal, the resource segment of an ARN, or whatever the invoking unit's environment points the variable at.

```
[WARNING] unitInvocationTargetUnknown
  OrderApi.handler invokes the lambda "legacy-pricing", but there is no unit by that name deployed in this run. The unit may be deployed by a stack this run did not read, or not be set up yet. If neither is true, the name no longer exists.
```

**Legitimate when:** the callee is deployed by another stack, or the infrastructure hasn't landed yet.

**A bug when:** the name is stale. The call fails at runtime with `ResourceNotFoundException`, and the deploy doesn't warn you.

## Runtime-config findings

### `runtimeScopeUnknown`

**Severity:** info.

suss couldn't tell which code a runtime runs. It didn't pair that runtime's environment contract with any code. The run skipped that check. This finding doesn't say the code is wrong.

```
[INFO] runtimeScopeUnknown
  ReportBuilder (lambda) has no codeScope, so suss cannot tell whether code in this runtime reads its declared environment variables. Add Metadata.SussCodeScope to the resource, or give it a SAM CodeUri, so its environment can be paired with the code that reads it.
  boundary: cloudformation (os)
```

There are two ways to get here:

| Cause | Fix |
|---|---|
| The provider doesn't declare a `codeScope`, or declares one that didn't resolve to any source files. Raw CloudFormation with an S3-built artifact is the usual case. | Add `Metadata: { SussCodeScope: { CodeUri: "src/handlers/x" } }` to the resource, or wire `CodeUri` through. |
| Several providers declare a directory containing the same source file, and that file doesn't say which deployed unit it belongs to. | Let a pack discover the code under a template entry so it comes with a deployed unit, or give each function a `CodeUri` covering only its own sources. |

A service that builds every function from the service root gives them all one directory. Attributing a shared helper to all of them would report one `process.env` read once per function.

## Meta findings

### `lowConfidence`

**Severity:** info, always low confidence.

suss read something it couldn't compare. It has no finding to make about it.

```
[INFO] lowConfidence
  GraphQL operation "<anon>.CheckOrderInvoicesStatus" spreads "...Invoice" but suss didn't find a fragment definition with that name, so the fields selected through it were not checked.
  boundary: apollo-client (http)
```

Where suss read a side in part and still has a finding to make, it makes that finding, marked [low confidence](#confidence). The note is left for these cases:

| What couldn't be read or compared | What went unchecked |
|---|---|
| One of the provider's statuses | Whether the consumer handles it |
| A condition under which the provider returns a status | Whether a consumer branch covers that case |
| Part of a body, such as a spread or a type suss couldn't resolve | The body against the declared schema, or against what the consumer reads |
| The fields the consumer reads on a status | Those reads against the declared contract |
| A GraphQL fragment without a definition in the run | The fields selected through it |
| A `return` in the handler that doesn't match any of the terminal shapes its pack looks for (an `unreadOutcome` gap) | What that path returns |

A body that differs at a place suss did read is a [`providerContractViolation`](#providercontractviolation).

**Fix:** add the shape the pack couldn't read to it. Until then the summary is incomplete.

### `unsupportedSemantics`

**Severity:** info.

A pack found a boundary but can't work out its other side. The finding records which reading stopped.

```
[INFO] unsupportedSemantics
  SNS subscription "FromEvents" on topic "EventsTopic" routes to AuditFunction.FromEvents, but the subscription declares a FilterPolicy, and suss pairs a subscription only on its whole topic. suss didn't pair a producer with it, so what reaches it went unchecked.
  boundary: cloudformation (aws.sns)
```

**Legitimate when:** the channel is decided outside the code, by a deploy-time value or a change someone made in a console. The source doesn't state it.

**A bug when:** the source does state it and the pack couldn't follow it. That's a gap in suss, and the reason on the finding tells you where.

It's also reported for:

- an EventBridge rule whose pattern filters `source` or `detail-type` with something other than a list of strings, such as a prefix. Every send on the bus may reach that rule. Neither side is reported as an orphan, and suss doesn't compare what's sent to it.
- a boundary suss can't summarise yet, such as a WebSocket subscription handler or a gRPC streaming method.

### `ambiguousProvider`

**Severity:** warning.

One consumer matched two providers where at most one of them can be right.

```
[WARNING] ambiguousProvider
  GraphQL operation "GetUser" selects "Query.user", which 2 resolvers implement across 2 services (accounts-service, directory-service). The pairing key has no endpoint identity, so this operation pairs with all of them and some of those pairs are wrong.
  boundary: graphql-documents (http-graphql)
```

**Legitimate when:** the two providers are the same route in two documents. Whichever the consumer reaches behaves the same.

**A bug when:** they're different services that happen to share a method and a path. The consumer is being checked against an API it never calls. Every finding on that pair is suspect until the collision is resolved.

#### REST

REST pairing reports it when routes in two different functions match one call equally well, such as two catch-all routes `/:username/:view` and `/:feed_type/:timeframe` for a call to `/admin/stats`.

The framework picks one by the order the routes are declared. suss doesn't read that order. The call pairs with neither.

A call that picks its URL, `fetch(isInvite ? "/invites" : "/users")`, reaches each route on different requests. It pairs with both, and suss doesn't report anything.

#### GraphQL

GraphQL pairing reports it when one root field is served by resolvers from two workspaces.

It also reports it for a project that sets the Apollo pack's `unboundClients` to `pairWithAll`. There an operation whose client suss can't tie to one service pairs with every schema that has the field, and each schema file counts as a separate service.

Under the default setting that operation is listed as not checked instead.

#### Storage

Storage reports it for a container. A table declared as `{StageName}-orders-blue` and one declared as `prod-orders-{Colour}` both cover `prod-orders-blue`. Each states as much of its name as the other. The run doesn't say which one the code reaches.

The access pairs with neither, and the finding lists the two that were in the way. Where one states more of its name, that one takes the access and there's no finding.

## Reserved kinds

These six are in the enum, and suss doesn't report them yet. Each is a failure mode different enough from the generic kinds to keep its own name.

- `authPolicyMismatch`: error. The provider requires authentication and the consumer's call doesn't supply it. The request is rejected whenever it runs. It needs auth-policy modeling on both sides, OpenAPI security schemes against the client's own header or interceptor patterns.
- `boundaryFieldRequired`: error. The provider declares a field as required and the consumer doesn't supply it. The provider rejects the request every time: a 4xx, or a component that fails to render. The `aspect` would point at the payload. It takes the place of `requiredHeaderMissing`, `componentRequiredPropMissing` and `graphqlRequiredArgMissing`.
- `boundaryConstraintViolation`: error. The value has the type the provider declared and breaks a value-level rule it declared, such as enum membership or a length. It takes the place of `storageEnumConstraintViolation` and `graphqlEnumValueUnknown`.
- `envVarRequiredButUnmarked`: warning. The code treats `process.env.X` as required (`if (!process.env.X) throw …`) and the runtime contract doesn't mark it required. The code doesn't misread anything while the variable is set. Tightening the contract is a judgement. Emitting it needs a required attribute on the runtime contract's env-var entries first.
- `opaquePredicateBlocking`: info. A pairing pass refused to emit substantive findings because too many predicates on the relevant transitions are opaque. It's per pair, where `lowConfidence` is per summary.
- `rpcMethodUnknown`: error. An rpc client calls a method that isn't declared by any copy of its service in the run. Every call fails on the stub, or with UNIMPLEMENTED when the stub is newer than the server. It's a separate kind because its cause and its fix differ from a field's, as `restMethodOnUnknownPath` is for REST. It needs a reader for `.proto` files and the rpc pairing pass.

## Intent findings

These come from a second checker and go in a second list. `suss check --intent DIR` pairs the intent docs your team writes against the same code summaries and puts what it found under `intent` in the JSON rather than under `findings`.

They have different fields, because one side is a document rather than code. There's no `provider` and no `consumer`:

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | One of the kinds below. |
| `severity` | `error` \| `warning` \| `info` | The default. |
| `boundary` | string | A readable label, such as `GET /users/:id` or `fn:@suss/cli::contract`. The key the intent and the code paired on. |
| `intent` | `{ name, outcomeId? }` | The document's `name` for a boundary intent or `title` for a PRD, plus the declared outcome where the finding is about one. |
| `code` | string? | The matched summary as `${file}::${name}`. Absent on `unimplementedBoundary`, where there's no matching code. |
| `scenario` | `{ title?, link?, coveredBy? }`? | Set only on the scenario kinds: the scenario's title, and the link or the covering test the finding is about. |
| `message` | string | One line of human-readable text. |
| `suppressed` | `IntentFindingSuppression?` | Set only when a `.sussignore` rule matched. |

One rule applies to all of them: **a finding against intent suss inferred rather than a person wrote is downgraded one level.**

An intent doc has a `source` field, and `inferred` means suss guessed the declaration from the code. Curating the document restores the full severity, so an `error` you see at `warning` may mean the intent hasn't been confirmed yet.

The severity split follows from what an intent doc is. A person wrote it deliberately. Code that fails to satisfy it is a defect, and those kinds are errors.

An intent suss can't check, or a scenario that doesn't point at anything, is a gap in the documents, and those are warnings. Code that does more than the document claims is info.

### `unimplementedBoundary`

**Severity:** error.

Someone declared a boundary in an intent doc, and the code in the run doesn't produce it.

```
[error] DELETE /users/{id}: Intent "delete-users-id" declares boundary DELETE /users/{id} with 1 outcome(s); there is no code that produces this boundary.
```

**Legitimate when:** the intent was written ahead of the code on purpose, or the implementation is in a repository this run didn't read.

**A bug when:** the code is supposed to be here. Either the boundary was never built, or it's built under a key that doesn't match the one the intent declares, and a spelling that differs by one path parameter is the usual cause. Run `suss inspect --dir` and compare the key the code claims against the one the intent declares.

### `uncoveredOutcome`

**Severity:** error.

The code implements the boundary, but its transitions don't produce one of the outcomes the intent declares.

```
[error] GET /users/{id}: Intent "get-users-id" declares status 410 at GET /users/{id}; get has no transition that produces it.
```

**Legitimate when:** the outcome is produced somewhere suss can't follow, in a shared error handler or a framework layer the pack doesn't read. Check the summary's gaps before treating it as missing.

**A bug when:** the branch is absent, meaning the behavior the document declares was never implemented.

An outcome can also declare the effects it results in, and the same finding covers those: a queue consumer whose intent says an outcome results in a write to `aws.dynamodb:Invoices`, while its transitions never write that table.

For a declared effect, the storage pass can resolve an access whose container the code receives as an argument, but this pass can't. Such an access doesn't match anything here.

### `outcomeShapeMismatch`

**Severity:** error.

A branch produces the declared outcome and the body it returns disagrees with the body the intent declares.

```
[error] GET /users/{id}: Body shape for status 200 at GET /users/{id} disagrees with intent "get-users-id": get produces an incompatible shape.
```

**Legitimate when:** the intent doc describes the body loosely and the code is right. Fix the document.

**A bug when:** a caller reading the field the intent promised gets something else. This is the same failure as `boundaryShapeMismatch`, with a written declaration on one side instead of a second piece of code.

Several branches can produce one status with different bodies. The check is satisfied when any matching branch produces a conforming shape, and fires only when every one of them disagrees.

### `undeclaredOutcome`

**Severity:** info.

The code returns a REST status the intent never mentions, or it reaches a boundary that the outcomes don't mention.

```
[info] GET /users/{id}: get produces status 404 at GET /users/{id}; intent "get-users-id" does not declare it.
```

**Legitimate when:** the status is a framework default or an infrastructure response that wasn't meant to be written down. A 500 from an unhandled throw isn't a promise anyone made. For a boundary, the intent may be scoped to one part of what the unit does.

**A bug when:** the status is part of the contract callers depend on and the document leaves it out, or the unit writes a store the document never mentions. Add it.

There's one finding per status, even when two catch arms both return 500, and one per verb and boundary, even when a unit writes the same table twice.

Statuses are limited to REST on purpose, because function-call returns are too numerous for every undeclared one to mean something.

### `renamedBoundary`

**Severity:** error.

The intent declares a store the unit never touches, and the unit touches an undeclared store of the same system instead, with the same verbs and outcomes.

```
[error] bus:aws_sqs InvoicesQueue: Intent "bus-aws-sqs-invoices-queue" declares aws.dynamodb:PaidInvoices; InvoiceWorkerFunction.handler writes aws.dynamodb:Invoices instead, with the same outcomes. If the store was renamed, update the intent.
```

**Legitimate when:** never. The pairing is a guess about the cause, and the document and the code disagree either way.

**A bug when:** always. Update the intent if the store was renamed, and fix the code if it wasn't.

Renaming a store without updating the intent doc would otherwise produce an `uncoveredOutcome` for every verb and outcome declared against the old store, plus an `undeclaredOutcome` for every verb the code touches the new one with. This replaces that whole set with one finding.

The two boundaries pair only when:

- they share a system prefix,
- their verbs match exactly,
- the new one satisfies every declared use the old one had,
- each side has exactly one candidate on the other.

### `pathWithoutEffect`

**Severity:** error.

The intent's `always` block says every outcome has an effect, and one transition that produces a declared outcome doesn't have it.

```
[error] DELETE /admin/users/{id}: Intent "admin-users-delete" says every outcome results in a write to postgresql:audit_log of actor_id, action at DELETE /admin/users/{id}; the transition of delete at line 22, which produces not-found (status 404), does not. Add the effect on that path, or list not-found under except.
```

**Legitimate when:** the outcome shouldn't have the effect, as a request turned away before anything happened usually shouldn't write an audit row. List its id under `except`. It's also legitimate when the effect happens somewhere the transition's summary can't see, such as middleware that writes the row after the handler returns.

**A bug when:** the branch was supposed to have the effect and doesn't, usually because someone added an early return above the audit write. Add the effect on that path.

A `results` line on an outcome is satisfied when one transition producing that outcome has the effect. An `always` line has to be true of each transition. There's one finding per transition, with the line it starts on and the outcome it produces.

A throw counts as an outcome like any other. The checker skips a transition whose outcome is listed under `except`, and one that doesn't produce any declared outcome, which `undeclaredOutcome` reports instead.

### `valueFromElsewhere`

**Severity:** error.

A `results` line says where a column's value comes from with `from`, and the code takes it from somewhere else.

```
[error] GET /orders: Intent "orders-list" says listed reads postgresql:orders with tenant_id taken from input.auth.tenantId; get takes it from input.body.tenantId (in the transition at line 21). Take the value from the source the intent gives, or correct the document.
```

**Legitimate when:** the document is out of date, as when a route that took the tenant from a header now takes it from a verified token. Correct the `from` line.

**A bug when:** the code takes a value from the caller that should have come from somewhere the caller can't choose, such as a tenant id read from the request body instead of the token. Take the value from the source the intent gives.

The summary records, for each column an access writes or picks rows by, where the walk from its value ended.

The finding fires when the effects the line matched don't take the column from the source the line gives, and at least one takes it from a source suss can name: a path off the unit's input, or a literal.

When every walk stopped at something it can't follow, the claim goes under `unchecked` as `unreadValue` instead. The value might still come from the source the document gives.

### `unreadInputField`

**Severity:** warning when the field is `required`, info otherwise.

The intent's `receives` block declares a field, and the unit's transitions never read that path or anything under it.

```
[warning] fn:@suss/checker::checkPair: Intent "checker-check-pair" says fn:@suss/checker::checkPair receives consumer and needs it; checkPair never reads it.
```

**Legitimate when:** the field was written ahead of the code that will read it.

**A bug when:** the field was renamed on one side. The declaration says the caller must supply it, but the code doesn't use it. Either the code stopped reading it or the document has the old name.

A read that goes deeper satisfies the declaration, and so does a read of the object the field belongs to: declaring `pair.provider` is satisfied by a unit that reads `pair` whole.

The comparison is skipped altogether when the read set could be shorter than what the unit actually reads. That's a rest parameter, a payload used whole, or a summary that didn't record anything.

On a REST route, what every wrapper registered around the route reads counts as what the route reads. A header checked in middleware satisfies the declaration.

A handler that passes the body to a validator has used it whole, and suss doesn't report any declared body field against it.

Storage and unit-invocation boundaries accept a block but don't compare anything against it yet.

### `undeclaredInputRead`

**Severity:** info.

The unit reads a path off what it was handed that the `receives` block doesn't list.

```
[info] fn:@suss/checker::checkPair: checkPair reads options.stream off what it was handed at fn:@suss/checker::checkPair; intent "checker-check-pair" does not declare it under receives.
```

It's at info because a block lists only the fields the author wanted checked. It doesn't describe the whole input. A handler often reads a header for logging or tracing that an author wouldn't write down.

**Legitimate when:** the field is one the document deliberately leaves out. Treat the list as what the code asks for beyond what anybody wrote down.

**A bug when:** the code reads a field callers were never told to send. Add it to the block, or stop reading it.

suss reports it only when the doc has a `receives` block. A doc without one doesn't say anything about the input, the same way a doc without `results` doesn't say anything about effects. There's one finding per path, however many branches read the field.

On a REST route, a read under `body` is never reported when the block declares a body, since the shape is where the body gets described. Header names compare case-insensitively.

### `unkeyableBoundary`

**Severity:** warning.

The intent doc is well-formed, but its boundary can't be keyed for pairing. suss didn't check the code against it.

```
[warning] function-call:intent: Intent "user-cache" has a function-call boundary that can't be keyed for pairing (a function-call boundary needs package + exportPath, or module + exportName where the module is one suss.json lists); it was not checked against code.
```

**Legitimate when:** the boundary is a store, or the intent was written ahead of the keying suss can do. Read the finding either way, because the author declared coverage they aren't getting.

**A bug when:** the missing part is a field the author could write. Add it and the boundary starts being checked.

A function-call boundary needs a package and an export path, or a module `suss.json` lists and an export name. A message-bus boundary needs a channel. Without those there's nothing to match the code against. The message says what the boundary's protocol would need.

A store is the one case where filling the fields in doesn't help. Storage has no identity key by design, because a container name can be a pattern that only a caller or the deployment resolves, and the storage pass resolves it before pairing.

Say what the store is for by putting `- writes: aws.dynamodb:Invoices` on an outcome of the boundary that touches it, and the checker compares that instead.

### `unlinkedScenario`

**Severity:** warning. It was info until a scenario could be backed by a test as well as a link.

A scenario in a PRD has neither a `link` to a boundary outcome nor a test under `coveredBy`. The scenario makes sense as text, but suss can't check whether the behavior it describes exists.

```
[warning] prd:Reading a user: Scenario #3 in PRD "Reading a user" has neither a link to a boundary outcome nor a covering test, so suss doesn't check it; add a link, or list the test that covers it under coveredBy.
```

**Legitimate when:** the scenario is still being written, or there's no test for it yet. Record that with a `.sussignore` rule that gives the scenario's title under `scenario`, with the reason. The gap stays on record, and a scenario added later is still reported.

**A bug when:** the scenario describes something the code does and a link or a test could back it. Add one.

### `missingCoveringTest`

**Severity:** warning.

A scenario lists a test under `coveredBy`, and the summaries don't have a test unit with that file and that title path. The message lists the titles the file does have. A renamed test shows up there.

```
[warning] prd:Cancel an order: Scenario "cancelled twice" in PRD "Cancel an order" lists the test "src/orders.test.ts > cancel > changes nothing the second time", and there is no test in src/orders.test.ts with that title. Tests there: cancel > marks the order cancelled; cancel > refunds the payment.
```

**Legitimate when:** the test file wasn't read. Extract it with a test pack, such as `suss extract -f vitest --intent <dir>`. A title a runner builds per row, like `it.each`, is read once under its pattern. A spelling of one expanded row is reported here too.

**A bug when:** the test was renamed, moved or deleted, and the scenario still claims it. Update the spelling, or find the test that covers the scenario now.

### `testMissesSubject`

**Severity:** warning.

The test exists and runs, and one of two things is true. Either suss followed every call it makes and they never reach what the scenario is about, or it reaches the subject only through something the test replaced with a mock.

What it has to reach is the scenario's `about`, or, without one, one of the boundaries the PRD's other scenarios link to.

```
[warning] prd:Cancel an order: Scenario "cancelled" in PRD "Cancel an order" lists the test "src/checkout.test.ts > cancels on a failed checkout", which reaches cancelOrder only through a call its mocks replace (vi.mock("./orders")), by checkout -> cancelOrder.
```

**Legitimate when:** the test reaches the subject through something suss doesn't follow and doesn't record a gap for, such as a child process. Accept it with a rule for that scenario, saying why.

**A bug when:** the test was changed to call something else, or a mock was added in front of the subject. The scenario no longer rests on a test that exercises it.

When the subject is a class, or a file a class is written in, a call the test sends to that class or an instance of it reaches it wherever the method is written.

That can be in a module the class includes, as `account.reviewed?` is when `Reviewable` defines `reviewed?`, or in the library, as `Account.find(1)` and a column read are.

A test that doesn't reach its subject through the calls suss followed, and makes a call suss couldn't follow, on the way or in its body, might still reach it through that call.

suss doesn't report it as this finding. It goes under `unchecked` as `unfollowedCall`, with the calls it couldn't follow, and its scenario isn't counted as covered.

A test that reaches its subject only through a call that takes its function from a table, or picks a method by a name it computes, goes under `unchecked` as `possibleCall` for the same reason: that call may run another function instead.

### `coveringTestSkipped`

**Severity:** warning.

A scenario lists a test that is marked to not run:

| Runner | Marks a test to not run |
|---|---|
| vitest | `it.skip` or `it.todo` |
| pytest | `@pytest.mark.skip`, `skipif` or `xfail` |
| RSpec | `xit`, `skip` or `pending` |
| any of them | a skipped suite, class or group the test is under |

```
[warning] prd:Cancel an order: Scenario "skipped" in PRD "Cancel an order" lists the test "src/orders.test.ts > cancel > cancels twice without harm", which is marked to be skipped, so it does not run.
```

**Legitimate when:** the test is skipped for a while on purpose. Accept it with a rule for that scenario, saying until when.

**A bug when:** the skip was left in. The scenario goes unchecked while the test doesn't run.

### `danglingScenarioLink`

**Severity:** warning.

A scenario links to an intent or an outcome that isn't declared anywhere. Either there's no boundary intent by that name, or the intent exists and doesn't declare an outcome with that id. The message lists the outcomes it does declare.

```
[warning] GET /users/{id}: Scenario #4 in PRD "Reading a user" links to "get-users-id.301-moved", but boundary intent "get-users-id" has no outcome "301-moved" (known outcomes: 410-gone, 200-ok).
```

**Legitimate when:** the boundary intent is in a directory this run didn't read. Point `--intent` at both.

**A bug when:** the name is wrong, or the intent was renamed and the link wasn't. The scenario claims coverage of something that doesn't exist.

### `ambiguousScenarioLink`

**Severity:** warning.

A scenario links to a name two or more boundary intents share. The link resolves to more than one, and suss doesn't pick between them.

```
[warning] prd:Reading a user: Scenario #1 in PRD "Reading a user" links to "get-users-id.410-gone", but 2 boundary intents are named "get-users-id"; rename them so the link resolves to one.
```

**Legitimate when:** never. Two intent docs sharing a name is a problem whatever the link does.

**A bug when:** it fires. Rename the intents so the link resolves to one.

### `undescribedOutcome`

**Severity:** info.

A boundary intent declares an outcome that isn't linked from any PRD scenario.

```
[info] DELETE /users/{id}: Intent "delete-users-id" declares 204-deleted and there is no PRD scenario that says why it is there.
```

The other three scenario kinds ask whether a scenario points at something that exists. This one asks the question from the other end, the way a product reader would: which of these behaviors don't have a written reason.

**Legitimate when:** the outcome doesn't need a reason, such as a 500 from an unhandled throw. Treat the count as a coverage number.

**A bug when:** never by itself. It becomes one when you read the list and find an outcome that wasn't meant to ship.

It stays quiet until at least one PRD is loaded, since before that every outcome would be reported and the list would be useless. `suss infer prd` writes a scenario per outcome. A fresh set of drafts starts without any of these.

## Run findings

Run findings are a third list, under `run` in the JSON. They're about the run itself, without two sides or a boundary key:

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | Which problem this is. |
| `severity` | `error` \| `warning` \| `info` | |
| `description` | string | What happened. |
| `remedy` | string | What to do about it. A run-level problem has no boundary to point at. The remedy gives the next step instead. |

### `nothingPaired`

**Severity:** error. Emitted by `suss check --dir`, by a bare `suss check` over the project, and by `suss check <a.json> <b.json>` when one of the two files has no summaries, unless `--allow-empty` was passed.

The run didn't pair anything. Every boundary was missing either a provider or a consumer. Without this finding the report would look exactly like one where both sides agreed. The run exits `3`, a code that findings never use.

```
error: nothingPaired
  Read 6 summaries and didn't pair anything. Every boundary in this run was missing a provider or a consumer. suss didn't compare anything.
  Check that both sides of at least one boundary are in the directory. A provider extracted from code needs its consumer extracted too, or its contract read with `suss contract`. `suss inspect --dir` over the same files lists the boundaries each side claims, and two spellings of one boundary is the usual cause.
```

**Legitimate when:** you meant to extract one side. Checking a service against a contract you haven't read yet doesn't pair anything, and that's correct.

**A bug when:** both sides are in the directory and still didn't pair. The two sides are spelling the boundary differently, and `suss inspect --dir` over the same files shows both spellings side by side.

A run that didn't read a single summary gets the same finding, and its description says it didn't read any summaries. A bare `suss check` reports it when the extract didn't recognize anything in the code.

A run with `--intent` that checked at least one intent doc doesn't get one. Checking an intent doc counts as comparing something.

### `mostlyUnpaired`

**Severity:** error. Emitted under `--fail-on-unpaired`.

More boundaries went unpaired than the floor allows. A run that pairs three boundaries out of hundreds otherwise exits the same as one that paired everything, and a CI gate on it goes green.

```
error: mostlyUnpaired
  4 of 5 boundaries didn't have anything to pair with, over the --fail-on-unpaired floor of 1. 1 paired.
  The unmatched lists in this report say which side each boundary is missing. Extract the missing side, read its contract with `suss contract`, or raise the floor if this share is expected.
```

The floor takes a count (`25`) or a share (`50%`).

**Legitimate when:** the corpus is one-sided on purpose and the floor was set for a different mix. Raise the floor, or drop the flag for that run.

**A bug when:** both sides were extracted and the share is still high. The usual causes are unpathed providers, whose routes have a gap message saying why, and two spellings of one boundary.

### `packNeedsConfig`

**Severity:** warning. Emitted by `suss check` over a folder whose extract note (`<name>.incomplete.json`) lists a pack that was left out because it needs an option.

An extract named a pack that doesn't read anything until the project gives it an option, such as the directory `graphql-ruby` looks classes up under, and the option wasn't given.

The summaries are missing whatever that pack would have found, and a check over them that agrees doesn't tell you anything about it.

```
warning: packNeedsConfig
  The graphql-ruby pack doesn't read anything until root is set, for example {"root":"app/graphql"}, so its boundaries are missing from these summaries.
  Write that to a JSON file, pass it as -f graphql-ruby=<config.json> to the extract, and run the check again.
```

It's a warning because when the missing pack leaves the check without anything to pair, the check fails anyway. A run that paired other boundaries passes with this entry beside it.

**Legitimate when:** the pack was named by mistake and the project doesn't use its library. Drop it from the extract.

**A bug when:** the project does use the library. The extract ran without the pack's config file. Its boundaries aren't in the comparison.

### `packPathMissing`

**Severity:** warning. Emitted by `suss check` over a folder whose extract note (`<name>.incomplete.json`) lists a path in a pack config that doesn't exist.

A pack config gave a file or directory, and the path it resolved to doesn't exist.

A relative path is read against the folder the config file is in. A config kept outside the project points somewhere else. The pack ran anyway, and every lookup under that path came back empty.

```
warning: packPathMissing
  The graphql-ruby pack's root is app/graphql in /configs/suss.graphql-ruby.json, and there is nothing at /configs/app/graphql. A relative path is read against the config file, not the project. Whatever the pack would have read there is missing from these summaries.
  Set root to /work/shop/app/graphql in the config file, or move the config file into the project. Then run the extract and the check again.
```

It's a warning for the same reason as `packNeedsConfig`: the rest of the run was read, and a run that paired other boundaries passes with this entry beside it.

**Legitimate when:** the option lists a pattern such as `engines/*` that's meant for a layout this project doesn't have. Remove it from the config.

**A bug when:** the folder or file exists in the project. Give the path as an absolute one, or keep the config file in the project.

### `tsconfigPartlyRead`

**Severity:** warning. Emitted by `suss check` over a folder whose extract note (`<name>.incomplete.json`) lists a tsconfig TypeScript couldn't read in full.

TypeScript reported an error reading the tsconfig of a TypeScript read, or a tsconfig it extends. The usual one is an `extends` that doesn't resolve to anything.

TypeScript then reads the project with its default options in place of the ones that file sets, which means the ES5 library, and code written against a later library reads as something else.

For example, `export const Panel = Object.assign(PanelRoot, { Heading })` isn't a component under ES5, because `Object.assign` has no type there.

```
warning: tsconfigPartlyRead
  /work/shop/packages/ui/tsconfig.json extends @shop/tsconfig/library.json, which doesn't resolve to anything here, so suss read the project with TypeScript's default options in place of the ones that file sets. Code can read differently under those defaults, so summaries can be missing.
  Install the project's dependencies, or point extends at a file that exists. Then run the extract and the check again.
```

It's a warning, like `packPathMissing`, because the rest of the project was read.

**Legitimate when:** the tsconfig sets an option that is newer than the TypeScript suss reads with. The option is left out, and it rarely changes what suss reads.

**A bug when:** the extended config is in the repository and suss still didn't find it, or the project's dependencies are installed and the warning stays.

An `extends` that gives the name of a package in the same workspace resolves without an install.

suss finds the package from the `workspaces` list in `package.json` or from `pnpm-workspace.yaml`, the way the install would link it. Then it reads the config from the package's `exports` or its files.

The extract prints the same problem as a `tsconfig` line in its pack health block.

### `readFailed`

**Severity:** warning. Emitted by a bare `suss check`, and by `suss check --dir` over a folder `suss extract --out-dir` wrote, when one of the project's reads didn't finish.

The read exited with an error, ran past its time limit, or ran out of heap. The summaries it would have written are missing. The other reads finished, and the check compared what they wrote.

```
warning: readFailed
  `suss extract --lang typescript --dir apps/api -p apps/api/tsconfig.json -f express -f pg -f node` was stopped after 20m 0s, the time limit for one read, so the summaries it would have written are missing from this check.
  Pass --read-timeout with more minutes to give it longer, or 0 for no limit. Then run the check again.
```

It's a warning. A run that paired the other reads passes with this beside it. `--fail-on warning` makes it fail the run.

**Legitimate when:** the read is one you don't need, such as a docs site in the workspace. Leave it out of `suss.json`.

**A bug when:** the read exits with an error. Run the command by itself to see the whole error. A read that runs long or out of heap on a project of ordinary size is worth reporting too.

### `contractUnpaired`

**Severity:** info. Emitted by `suss check --dir`, by a bare `suss check`, and by the MCP `suss_check` tool, once for each contract document that the code suss read doesn't serve or call.

suss read the document and didn't compare anything with it. The handlers suss read don't serve any of its operations, and the consumers don't call any.

It's the contract either of a service this code calls in a way suss doesn't read, or of a server suss couldn't read.

Its operations aren't reported as [`contractOperationUnimplemented`](#contractoperationunimplemented), and `unchecked.contracts` in the JSON lists the document.

```
info: contractUnpaired
  openapi/ledger.json declares 3 operations, and suss didn't read anything that serves or calls any of them. suss didn't compare anything with it. It is the contract either of a service this code calls in a way suss does not read, or of a server suss could not read, so none of its operations is reported as unimplemented.
  If this code calls that service, for example through a client generated from the document, there is nothing to do. suss does not read calls made that way yet. If this code serves the document, run `suss extract --explain` to see how far each pack got in reading the handlers.
```

A document whose operations some consumer in the code calls doesn't get a note, because the check compared those calls with it.

**Legitimate when:** the code calls the service through a client generated from the document, such as one OpenAPI Generator wrote. suss doesn't read those calls yet.

**A bug when:** the code serves the document. The pack didn't read any of its handlers, or reads them at different paths than the document gives, such as without a prefix the document's server URL adds. `suss extract --explain` shows how far each pack got.

### `noPackMatched`

**Severity:** error. Emitted by a bare `suss check`, and by the MCP `suss_check` tool, when the project has source in a language suss reads and the packs didn't match anything in it.

suss didn't extract or compare anything. The run exits `4`. `--allow-empty` doesn't change that, because suss didn't run any reads.

```
error: noPackMatched
  suss didn't find anything in /work/orders that matches a pack. There is nothing to read or compare.
  Run `suss init` to see what suss looked for, name a pack yourself with `suss extract -f`, or pass a summaries file.
```

**Legitimate when:** the project uses a framework suss has no pack for. [Write a pack](/packs/write-a-pack) for it, or leave `check` out of this repository's CI.

**A bug when:** the project does use a framework suss reads. Its dependency is probably declared somewhere `init` doesn't look. Name the pack with `-f`.

### `notCovered`

**Severity:** info. Emitted by a bare `suss check`, and by the MCP `suss_check` tool, when the packs didn't match anything and the project has no TypeScript, JavaScript, Python or Ruby source at all.

suss doesn't cover the repository. The run exits `0`, and the text report is this one line:

```
suss does not cover /work/warehouse. It has no TypeScript, JavaScript, Python or Ruby source, so there is nothing to compare.
```

**Legitimate when:** the repository is in a language suss doesn't read, such as a dbt project of SQL and YAML.

**A bug when:** the source is there and suss missed it. suss skips dependency and build folders such as `node_modules`, `dist` and `venv`. Source kept only under one of those isn't counted.

### `unreadableInput`

**Severity:** error. Emitted under `--fail-on-unreadable`.

A file in the summaries directory couldn't be read as summaries.

```
error: unreadableInput
  1 file in the directory could not be read as summaries: report.json: suss could not read [...] as summaries. It should be the output of `suss extract` or `suss contract`. What did not fit:
      - <root>: Invalid input: expected array, received object
  Fix or remove the files, or write summaries somewhere reports are not written back to. A truncated extract output and a report saved into the summaries directory are the usual causes.
```

Without the flag the file is skipped with a warning on stderr, and the run's exit code depends on the findings alone. A truncated extract output passes the run. The `--json` body lists the skipped files whether or not the flag is on.

**Legitimate when:** the directory deliberately mixes summaries with other JSON a different tool reads. Move the other files, or leave the flag off.

**A bug when:** the skipped file was written by extract. A truncated output means the extract was interrupted, and a report written back into the summaries directory means an `-o` path pointed at the wrong place.
