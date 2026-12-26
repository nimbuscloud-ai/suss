---
title: Intent format
description: The two kinds of intent document, field by field, and the JSON Schema an editor can check one against.
---

# Intent format

An intent document is a file your team writes and commits, saying what a piece of the system should do. `suss check --intent <dir>` reads every `*.intent.yaml` and `*.prd.yaml` under that directory and compares each one against the summaries of what the code does.

There are two kinds, and a third format for a change that is about to be made:

| Kind | What it says |
|---|---|
| [Boundary intent](#boundary-intent), `kind: boundary` | What one boundary should do: every outcome it can produce, what each one turns on, and what each one sends back or does. An engineer writes it, and the checker compares it against the code. |
| [PRD](#prd), `kind: prd` | What should happen for the person using the feature, as scenarios in that person's terms. A scenario can link to an outcome a boundary document declares, and that link ties the words to the code. |
| [Change list](#the-change-list) | Which behavior changes a change will make, in the boundary document's words. `suss intent check` reads it. |

`.yml` and `.json` work as well. Whatever the file is called, the `kind` at the top of it sets which fields it takes.

[Check against your intent](/guides/check-against-intent) walks through writing both from a codebase that already exists, and [the findings catalog](/reference/findings/intent) lists what the checker reports when the two disagree.

## Boundary intent

Here is a whole document, the worked REST example from `design/proposals/intent-layer-examples/fastify-users`:

```yaml
kind: boundary

name: users-lookup
purpose: GET /users/:id retrieves a single user record.
audience: web-client
source: author

boundary:
  transport: http
  semantics: rest
  method: GET
  path: /users/:id

transitions:
  - id: missing-id
    when: id parameter is empty
    response:
      status: 400
      body:
        properties:
          error: { type: string }

  - id: not-found
    when: user with the requested id does not exist
    response:
      status: 404
      body:
        properties:
          error: { type: string }

  - id: found
    when: user exists and is not an admin
    response:
      status: 200
      body:
        properties:
          id: { type: string }
          name: { type: string }
          role: { type: string }
```

| Field | Required | What it means |
|---|---|---|
| `kind` | yes | `boundary`. |
| `name` | yes | What the document is called. A PRD scenario links to an outcome of it as `<name>.<outcome-id>`. |
| `purpose` | yes | What the boundary is for, in your words. |
| `audience` | yes | Who calls the boundary and depends on what it does. |
| `source` | no | Where the document came from. Defaults to `author`. |
| `boundary` | yes | Which boundary in the code the document is about. |
| `transitions` | yes | Every outcome the boundary can produce, at least one. |
| `always` | no | Effects every outcome has, apart from the ones listed under `except`. |

Other keys can't appear at the top level. Write `transition:` for `transitions:` and suss reports the key and stops. The same goes inside a transition and inside a scenario.

### The boundary block

`semantics` is the sort of boundary, and the other fields in the block depend on it. A GraphQL field, a runtime-config read and a metric have no block yet.

A block can leave out what the checker pairs on, for intent written ahead of the code. The checker reports it as `unkeyableBoundary` and puts it under the unchecked count.

#### `semantics: rest`

| Field | Required | What it means |
|---|---|---|
| `semantics` | yes | `rest`. |
| `method` | yes | The HTTP method the route handles. |
| `path` | yes | The route path, written the way the framework declares it. An Express route keeps `:id`. |
| `transport` | no | `http`, which is also the default. |
| `receives` | no | The parts of the request the boundary depends on. |

#### `semantics: function-call`

| Field | Required | What it means |
|---|---|---|
| `semantics` | yes | `function-call`. |
| `package` | no | The package name, when the boundary is something a package publishes. |
| `exportPath` | no | The path to the export inside the package: the sub-path, then any nested names. |
| `module` | no | The module of this application the function belongs to, by the name `suss.json` gives it. |
| `exportName` | no | The name the module or package exports the function under. |
| `transport` | no | Defaults to `in-process`. |
| `receives` | no | The arguments the boundary needs, by parameter name. |

A server action gives the file whose `"use server"` makes it an action as its `module` instead. That's the file that exports it when the directive opens the file, even when the function is written in another file and re-exported or wrapped.

The checker pairs a function-call boundary on its key:

| The document gives | Key | Which code has that key |
|---|---|---|
| `package` and `exportPath` | `fn:<package>::<exportPath>` | A package's public export. |
| `module` and `exportName` | `fn:<module>::<exportName>` | Each public export of a module `suss.json` lists, as `suss extract` keys it. |

A class method's `exportName` is `Class.method`:

```yaml
boundary:
  semantics: function-call
  module: billing
  exportName: chargeInvoice
```

#### `semantics: message-bus`

| Field | Required | What it means |
|---|---|---|
| `semantics` | yes | `message-bus`. |
| `messageBus` | yes | Which bus the message travels on: `aws_sqs`, `aws.sns`, `kafka`, and the rest of the set in [boundary semantics](/theory/boundary-semantics). |
| `channel` | no | The queue or topic the message travels on. Defaults to null, and the checker pairs on it. |
| `receives` | no | The fields of the message body the consumer depends on. |

#### `semantics: storage`

| Field | Required | What it means |
|---|---|---|
| `semantics` | yes | `storage`. |
| `storageSystem` | no | Which store this is: `postgresql`, `aws.dynamodb`, `s3`. Defaults to null, which means the document doesn't say which engine. |
| `scope` | no | The ORM, schema or deployment scope the container is in. A setup with one database uses `default`, which is also the default value. |
| `container` | no | The table, bucket, collection or index. Defaults to null. |
| `accessPath` | no | A secondary way into the container, such as a DynamoDB index or an Elasticsearch alias. Defaults to null. |
| `receives` | no | The fields the access is handed. |

A store is the one boundary where filling the fields in doesn't make it pairable, because a container name can be a pattern that only a caller or the deployment settles.

To say what a store is for, put `- writes: aws.dynamodb:Invoices` on an outcome of the boundary that touches it, and the checker compares that against the accesses on that boundary.

#### `semantics: unit-invocation`

| Field | Required | What it means |
|---|---|---|
| `semantics` | yes | `unit-invocation`. |
| `deploymentTarget` | yes | What sort of deployed thing this is: `lambda`, `ecs-task`, `container`, `k8s-deployment` or `worker`. |
| `instanceName` | no | The name the deployment medium knows the unit by, such as a CloudFormation logical id. Defaults to null, and the checker pairs on it. |
| `receives` | no | The fields the unit is handed. |

### `receives`

A `receives` block lists the fields the boundary is handed. A function-call, message-bus, storage or unit-invocation boundary writes one line per field, keyed by name, and a dot reaches inside one:

```yaml
receives:
  provider: { type: object, required: true }
  options.stream: { type: string }
```

A command's flags are fields of the argument list it parses, written with their dashes. For a function that hands its `args` parameter to Node's `parseArgs`, `--dir` is `"args.--dir"`:

```yaml
receives:
  args: { type: array, required: true }
  "args.--dir": { type: string }
```

A REST boundary has a section per part of the request, because a sender fills the four parts separately:

```yaml
receives:
  headers:
    x-tenant-id: { type: string, required: true }
  query:
    dryRun: { type: boolean }
  params:
    id: { type: string, required: true }
  body:
    type: object
    properties:
      note: { type: string }
```

Each field takes:

| Field | Required | What it means |
|---|---|---|
| `required` | no | Whether the boundary needs this field. Defaults to false. |
| `type` | no | One of `string`, `integer`, `number`, `boolean`, `null`, `unknown`, `array` and `object`. |
| `items` | no | The shape of an element, when `type` is `array`. |
| `properties` | no | The fields under it, when `type` is `object`. |

A field without any keys under it is still a complete declaration. `consumer: {}` says only that the field is there.

The block lists the fields you want checked, and it can leave the rest out. A field the code reads that the block doesn't list is reported at info.

### Transitions

Each transition describes one outcome, and a document has one for every outcome the boundary can produce.

| Field | Required | What it means |
|---|---|---|
| `id` | yes | The outcome's name. A PRD scenario links to it as `<intent-name>.<id>`. It's free-form, and it's where you write what the outcome means. |
| `when` | yes | What has to hold for this outcome. |
| `response` | no | The outcome sends an HTTP response. |
| `returns` | no | The outcome returns a value to its caller. |
| `throws` | no | The outcome raises an error. |
| `exits` | no | The outcome ends the process with this exit code. |
| `results` | no | The effects the outcome has. |

#### Endings

A transition takes at most one of `response`, `returns`, `throws` and `exits`, because it ends one way. It can't be empty either. It needs one of those four or a `results` list.

| Ending | What it takes |
|---|---|
| `response` | A `status` between 100 and 599, required, and an optional `body`. |
| `returns` | An optional `body`. |
| `throws` | An optional `errorType`, the name of the error class. |
| `exits` | The code itself, a number from 0 to 255. A bare `exits:` is refused rather than read as 0. |

The checker matches `exits: 1` against a transition that ends the process with `1`, such as `process.exit(1)`. It also matches a `return 1` in a function whose return becomes the process's exit code. Most commands use the second form, because a command usually returns its code up to one place that sets it.

A code the program computes, `process.exit(code)`, doesn't match any number. In a TypeScript project, the `node` pack reads `process.exit`. Extract with `-f node` for `exits:` to match it.

#### `body`

A `body` takes these keys:

| Key | What it means |
|---|---|
| `type` | The value's type, in the same words a `receives` field takes. |
| `items` | The shape of an element, when it's an array. |
| `properties` | The fields, when it's an object. `properties:` without a `type:` above it is shorthand for an object, at any depth. |
| `const` | Pins a value to one literal, such as `{ const: true }` or `{ const: nothingPaired }`. |
| `required` | The list of property names that have to be there. |

`required` inside a body shape is that list. The `required` on a `receives` field is a boolean, and the two are unrelated.

#### `when`

`when` is either one sentence or a list of clauses. A clause says which subject it is about, says at most one thing about that subject, and can narrow it with `where`:

```yaml
when:
  - reads: aws.dynamodb:Invoices
    finds: something
    where: settledAt is missing
```

| Key | What it means |
|---|---|
| `reads`, `writes`, `invokes` | The subject is a boundary, written the way `suss ask` writes one. A clause takes one of these three or `input`. |
| `input` | The subject is something the caller sent, written as the path it arrived on. |
| `finds` | What a lookup came back with: `nothing` or `something`. |
| `is` | What state the value was in: `set`, `missing`, `null`, `a string`. |
| `equals` | The value it was equal to. |
| `has` | A property it had. |
| `where` | Narrows the clause with whatever the guard said about a deeper read of the same result. |

A clause says at most one of `finds`, `is`, `equals` and `has`. A guard that doesn't map to any of these stays the sentence you wrote, and a whole `when` written as one string is valid.

A fall-through branch states its own condition. Pointing at the branches above it would change what the branch claims as soon as somebody inserts a transition over it.

#### `results`

`results` is a list of what the outcome does, in the verbs `suss ask` asks with:

```yaml
results:
  - writes: aws.dynamodb:Invoices
    fields: [email, phone]
  - invokes: unit:lambda ArchiveWorker
```

| Key | Required | What it means |
|---|---|---|
| `reads`, `writes`, `invokes` | one of the three | The boundary the outcome touches, written the way every report prints it and `suss ask` takes it. |
| `fields` | no | The columns the access touches. |
| `by` | no | What the access picks the item out by. One name or a list of them. |
| `shape` | no | The shape of what the effect writes, in the same words a `body` takes. |
| `from` | no | Where the value of a column under `fields` or `by` comes from, by column. See [`from`](#from). |

A `results` line is spelled the same way as the matching `suss ask` question, here `suss ask "what writes aws.dynamodb:Invoices"`. Where a line has a `fields` list, the checker requires that the access cover every column on it.

#### `from`

`from` says where a column's value comes from:

```yaml
results:
  - reads: postgresql:orders
    by: [tenant_id]
    from: { tenant_id: input.auth.tenantId }
```

Each source is `input.` followed by a path off the value the boundary is handed, written the way `receives` writes it: `input.headers.x-tenant-id`, `input.body.email`, `input.params.id`, and a parameter's name on a function call.

A path off the request outside its four parts, such as the claims a middleware puts on it, is written as the path off the request: `input.auth.tenantId`.

| What the code does | What the checker reports |
|---|---|
| Takes the column from that source | Nothing. The line is satisfied. |
| Takes it from somewhere else suss can identify, an input path or a literal | [`valueFromElsewhere`](/reference/findings/intent#valuefromelsewhere), with the source it found. |
| Takes it from a value whose walk stopped at something suss can't follow, such as a call into a library that a pack doesn't describe | The claim goes under `unchecked`, with where the walk stopped. |

suss stops loading a document whose `from` gives a column the line doesn't list, or a source not written as `input.<path>`. A change list and an `always` line don't take `from`.

A value the language converts on the way still comes from its input: `Number(req.params.id)`, `int(order_id)` and `params[:id].to_i` satisfy a `from` that gives the input.

#### Route sources by framework

A route's source reads the same in every language when the pack says which part of the request each read is. The Express, Fastify, Lambda, FastAPI, flask-restx and Rails packs do.

| The code reads | The `from` source |
|---|---|
| FastAPI's `x_tenant_id: str = Header()` | `input.headers.x-tenant-id` |
| A Flask resource's `request.args["q"]` | `input.query.q` |
| A Rails action's `params[:tenant_id]` | `input.params.tenant_id`, whichever of the three parts it came from |
| A Hono handler's `c.req.header("x-tenant-id")` | None. The `from` stays unchecked. |

Rails merges the path, the query string and the body into `params`, which is why a Rails read has one spelling. A `from` on a Hono route stays unchecked, because a Hono handler reads each part through a call. The read suss records keeps the method but not the field.

#### Command output

A command's output is written the same way. `writes: io:stdout` says the outcome prints to standard output, and `shape` says what it prints when it prints JSON:

```yaml
results:
  - writes: io:stdout
    shape:
      properties:
        run: { type: array, items: { properties: { kind: { const: nothingPaired } } } }
```

The checker compares `shape` with what the code serialized. When the code prints a value whose shape suss couldn't read, the line is unchecked rather than wrong, and a shape that disagrees is reported as `outcomeShapeMismatch`.

### `always`

A `results` line says an outcome has an effect, and one transition producing that outcome is enough to satisfy it. `always` says every outcome has the effect.

It goes at the top level of the document, next to `transitions`, and the checker requires it of every code transition that produces a declared outcome:

```yaml
always:
  - writes: postgresql:audit_log
    fields: [actor_id, action]
    except: [not-admin]
```

| Key | Required | What it means |
|---|---|---|
| `reads`, `writes`, `invokes` | one of the three | The boundary, written the same way as on a `results` line. |
| `fields` | no | The columns the access touches. |
| `by` | no | What the access picks the item out by. |
| `except` | no | The ids of the outcomes that don't have to have the effect. |

A throw is an outcome like the others. A transition that throws needs the effect unless its outcome is listed under `except`.

A transition that doesn't produce any declared outcome isn't checked, and the checker reports it as `undeclaredOutcome`. Each transition that lacks the effect is a separate [`pathWithoutEffect`](/reference/findings/intent#pathwithouteffect) finding.

An `except` id has to be the id of a transition in the document, and suss stops on one that isn't. It also has to be an outcome with a `response`, `returns`, `throws` or `exits`. An outcome that states only its effects matches every transition. Exempting it would exempt them all.

A change list doesn't take `always`. It describes one change at a time, and `always` describes the whole boundary.

## PRD

The PRD that goes with the boundary document above, whole:

```yaml
kind: prd

title: User profile lookup
purpose: |
  The client app can fetch a user's profile information by id. The
  endpoint should distinguish between missing input, unknown users,
  and admin users (who get an enriched profile).
audience: web-client

scenarios:
  - when: a request arrives with a known user id
    expect: the caller receives the user's profile
    link: users-lookup.found

  - when: the request omits the id parameter
    expect: the caller is told the id is required
    link: users-lookup.missing-id

  - when: the id doesn't match any record
    expect: the caller is told the user wasn't found
    link: users-lookup.not-found
```

| Field | Required | What it means |
|---|---|---|
| `kind` | yes | `prd`. |
| `title` | yes | What the document is called. |
| `purpose` | yes | What the feature is for, in your words. |
| `audience` | yes | Who the feature is for. |
| `source` | no | Where the document came from. Defaults to `author`. |
| `scenarios` | yes | The situations the feature covers, at least one. |

Each scenario takes:

| Field | Required | What it means |
|---|---|---|
| `when` | yes | The situation, in your words. |
| `expect` | yes | What should happen, in your words. |
| `title` | no | A short name for the scenario. |
| `link` | no | The boundary-intent outcomes this scenario is about. |
| `coveredBy` | no | The tests that exercise this scenario, for a promise an outcome can't state. |
| `about` | no | What a covering test has to reach: a boundary or a unit, spelled the way `suss ask` takes one. Required on a scenario with `coveredBy` when the PRD doesn't have a scenario with a `link`. |

### Links

A link is `<intent-name>.<outcome-id>`: the `name` of a boundary document, a dot, then the `id` of one of its transitions. `users-lookup.found` points at the transition with `id: found` in the document named `users-lookup`.

One link is a string and several are a list:

```yaml
link:
  - order-intake.acknowledged
  - order-intake.queued-for-processing
```

A link to an undeclared outcome is `danglingScenarioLink` at warning. A link to a name that two boundary documents share is `ambiguousScenarioLink`, also at warning.

### Covering tests

Some promises are about which values come back, such as a finding that was already there not being reported as new. An outcome can't state that. The scenario lists the test that covers it instead, spelled the way the runner prints it.

One test is a string and several are a list:

```yaml
- title: a finding that was already there
  when: a finding was in the code before the agent's edit and is still there after it
  expect: it is not reported as new, and it does not fail the agent's check
  coveredBy: packages/checker/src/since/changesSince.test.ts > findingsSince > splits the findings into new and gone, by identity
  about: fn:@suss/checker::findingsSince
```

#### Test names by runner

Each runner prints a test its own way, and `coveredBy` takes each one as printed:

| Runner | Pack | A test is spelled |
|---|---|---|
| vitest | `-f vitest` | the file, each `describe` title, then the test's own title, joined with ` > `: `src/orders.test.ts > cancel > changes nothing the second time` |
| pytest | `-f pytest` | the node id pytest prints, the file, the class when there is one, then the function, joined with `::`: `tests/test_orders.py::TestCancel::test_second_time`, or `tests/test_orders.py::test_second_time` outside a class |
| RSpec | `-f rspec` | the file, each `describe` and `context` title, then the `it` title, joined with ` > `, the same as vitest: `spec/orders_spec.rb > Orders > cancel > changes nothing the second time` |
| Minitest | `-f minitest` | the file, the test class, then the test's method name, joined with ` > `: `test/models/order_test.rb > OrderTest > test_changes_nothing_the_second_time` |

A parametrized pytest id such as `test_second_time[card]` means the function `test_second_time`.

An RSpec `describe` given a constant is titled by the constant as written: `describe Order` gives `Order`, and `RSpec.describe Orders::Cancel` gives `Orders::Cancel`.

A Minitest `test "changes nothing the second time" do` block is spelled by the method Rails defines for it: `test_` and the description with each run of spaces as `_`.

The file matches on whole path segments from the end. A path from the repository root matches a summary written relative to its package.

When two packages have a test at the same path and title, write the workspace in front of the file: `@suss/cli::src/run.test.ts > ...`, or `orders-api::tests/test_orders.py::test_second_time` for pytest.

#### Covering test checks

`suss check --intent` checks each covering test three ways, and each failure is a warning:

| The test has to | Finding when it doesn't |
|---|---|
| Be in the summaries, which takes a test pack at extract time, such as `suss extract -f vitest --intent intent/`. | `missingCoveringTest` |
| Run. A test marked to be skipped doesn't count. | `coveringTestSkipped` |
| Reach what the scenario is about through its calls, without going through something the test replaced with a mock. | `testMissesSubject` |

Each runner marks a test to be skipped its own way:

| Runner | Skipped by |
|---|---|
| vitest | `skip` or `todo` |
| pytest | `@pytest.mark.skip`, `skipif`, `xfail` or `unittest.skip` |
| RSpec | `xit`, `skip`, `pending` or `:skip` metadata |
| Minitest | a `skip` statement |

A test that doesn't reach its subject through the calls suss followed, and makes a call suss couldn't follow, isn't reported as missing it. It goes under `unchecked` as `unfollowedCall`, with the calls, and its scenario isn't counted as covered.

A test that reaches its subject only through a call that picks its function at run time, from a table or by a computed name, goes under `unchecked` as `possibleCall`, since that call may run something else.

A test that reaches its subject only through a call that runs in the background, such as Go's `go refresh()`, goes under `unchecked` as `backgroundCall`. The test may end before that call has run.

#### Test subjects

What a test has to reach is `about` when the scenario gives it. Without `about`, it's any of the boundaries the PRD's linked scenarios link to. A test that reaches one of them covers every scenario in that PRD that leaves `about` out.

A PRD without any links has nothing to fall back on, and the schema asks for `about` on each scenario that lists a test.

A subject that is a class, or a file a class is written in, also counts as reached when the test's own body sends a call to that class or to an instance of it, wherever the method is written.

`account.reviewed?` reaches `Account` when `Reviewable`, included in `Account`, defines `reviewed?`. `Account.find(1)` and a column read such as `account.username` reach it too, though ActiveRecord defines both.

The instance can come from a factory, `described_class.new`, the subject or a finder. The adapter records which class each call in a test was sent to, and today only the Ruby adapter does. A mock of the class, or of that method on it, stops the call counting.

#### Limitations

The check doesn't read what a test asserts. A test that calls the subject without asserting anything counts as covering it. The check doesn't run the tests either. A test that fails still counts, because the runner's exit code already fails the build for that.

### Unlinked scenarios

A scenario can have neither a `link` nor `coveredBy`. Its words describe the feature, and suss doesn't check them. The checker reports that as `unlinkedScenario` at warning.

While a scenario is still being written, record that with a `.sussignore` rule that gives the scenario's title. The gap goes on record, and a scenario added to the same PRD later is still reported:

```yaml
- kind: unlinkedScenario
  boundary: "prd:Accept a finding once, and it stays accepted"
  scenario: moving code keeps the rule matching
  reason: No test pastes a rule and then moves the handler yet.
```

## The change list

A change list is written before a change, and says which behavior changes it will make. It uses the boundary document's words and adds a verb to each entry. It has no `when`, `purpose` or `audience`, because whoever writes it hasn't written the code yet.

```yaml
asked: "Add POST /orders/:id/cancel. Cancelling sets cancelled_at ... 404 when the order does not exist."
changes:
  - adds: POST /orders/:id/cancel
    outcomes: [200, 404]
  - adds: { writes: postgresql:orders, fields: [cancelled_at] }
    at: POST /orders/:id/cancel
  - changes: Order.status
    note: gains the value "cancelled"
explained:
  - changes: POST /orders
    outcomes: [409]
    why: a second open order for the same sku was charged twice, so POST /orders refuses it
```

[`suss intent check`](/reference/cli/intent#suss-intent-check) compares it with the summaries from before and after the change, and [`suss intent keep`](/reference/cli/intent#suss-intent-keep) turns it into boundary documents once the work is done. The suss plugin for Claude Code has the agent write one for each request.

| Field | Required | What it means |
|---|---|---|
| `asked` | no | The developer's request, quoted. `...` in the quote matches any stretch of the message. |
| `changes` | no | One entry per behavior change. An empty list says the behavior shouldn't change. |
| `explained` | no | Changes the request didn't ask for that stay, each with the reason. |

Each entry of `changes` takes:

| Field | Required | What it means |
|---|---|---|
| `adds`, `removes`, `changes` | one of the three | The verb, and the subject it applies to: a boundary written the way `suss ask` writes one, such as `POST /orders/:id/cancel`, or an effect written like a `results` line, such as `{ writes: postgresql:orders, fields: [cancelled_at] }`. |
| `outcomes` | no | For a boundary, the outcomes it should have: statuses such as `404`, or `returns`, `throws` and `{ throws: NotFoundError }`. |
| `at` | no | For an effect, the boundary it happens at. Without an `at`, the effect counts at any boundary. |
| `asked` | no | The message this entry comes from, when it isn't the list's. |
| `note` | no | What the change is, in words, for a subject suss has no spelling for. |

A read of an environment variable is `{ reads: runtime-config, fields: [ACCOUNTS_REGION] }`.

An entry of `explained` takes the same verb, subject, `outcomes` and `at`, and a `why`, which is required.

Each `adds` or `changes` entry compiles to transitions of a `kind: boundary` document: one per outcome a boundary entry lists, and one for an effect entry, whose `results` line is the effect.

A `removes` entry has no counterpart, since a boundary document states what a boundary does and not what it stopped doing.

## `source`

`source` takes one of three values, and both document kinds have the field.

| Value | What it means |
|---|---|
| `author` | Somebody wrote the document. |
| `inferred` | `suss infer` drafted it from the code, and a person hasn't been through it yet. |
| `inferred, curated` | `suss infer` drafted it and somebody has been through it. |

The checker uses `source` to set severity. A finding against bare `inferred` intent is downgraded one level, because a person hasn't confirmed the declaration yet. Curating restores the full severity.

| To curate | Do this |
|---|---|
| A boundary document | Write the `purpose` and `audience` that `suss infer` left blank, rename the outcome ids to what your team calls them, and set `source` to `"inferred, curated"`. |
| A PRD | Write the `when` and `expect` of every scenario. |

A draft with a blank still in it doesn't satisfy the schema. A run over the folder refuses it and lists the files that are waiting.

## The JSON Schema

`@suss/intent-ir` publishes [`intent-doc.schema.json`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/intent-ir/schema/intent-doc.schema.json), generated at build time from the same zod schemas the CLI parses with. The schema and the CLI accept the same documents. A tool in any language can validate a document against it.

To have an editor check a document as you type, put a comment on its first line saying where the schema is. The YAML language server reads that comment, and VS Code and Neovim both run it:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/nimbuscloud-ai/suss/main/packages/intent-ir/schema/intent-doc.schema.json

kind: boundary

name: users-lookup
purpose: GET /users/:id retrieves a single user record.
audience: web-client
```

Every field has a description in the schema. Hovering over one shows what it means, and completion offers the keys the document kind takes.

The schema is generated from the authoring side of the zod schemas. A field with a default is optional in it, the way it is for somebody writing the file by hand.

A test in `@suss/intent-ir` runs both the schema and the parser over every intent document in this repository and fails when the two disagree.
