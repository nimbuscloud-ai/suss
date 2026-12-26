---
title: Intent findings
description: Findings from comparing code summaries against boundary intent documents and PRD scenarios.
---

# Intent findings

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

A handler that serves every method and tests `req.method` itself is compared on the outcomes for the document's method. When suss didn't read a response for that method, the document goes under `unchecked` as `unreadMethod` instead.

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

A test that reaches its subject only through a call that runs in the background, such as Go's `go refresh()`, goes under `unchecked` as `backgroundCall`, because the test may end before that call has run.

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
