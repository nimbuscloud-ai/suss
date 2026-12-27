---
title: Summary format
description: The JSON a suss run writes, field by field, and what a downstream tool can rely on.
---

# Summary format

A summary file is a JSON array of objects, one per code unit:

```json
[
  { "schemaVersion": 7, "kind": "handler",
    "identity": { }, "transitions": [ ] }
]
```

`suss extract` writes one, `suss contract` writes one from a schema or a deploy template, and `suss check`, `suss inspect` and `suss ask` all read them.

The zod schemas in [`packages/behavioral-ir/src/schemas.ts`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/behavioral-ir/src/schemas.ts) are the one place the format is written by hand. [IR types](/reference/ir) goes through every type field by field.

## Reading a file

| From | Do this |
|---|---|
| TypeScript or JavaScript | Install `@suss/behavioral-ir` (one peer dependency on `zod`) and call `parseSummaries(json)` to validate and narrow in one step, or `safeParseSummaries(json)` to handle errors without throwing. The types come from the same schemas through `z.infer`. |
| Anything else | Validate against [`behavioral-summary.schema.json`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/behavioral-ir/schema/behavioral-summary.schema.json), after putting back the [values written once](#values-written-once). |

The build generates the JSON Schema from the zod schemas. It always matches the runtime parsers, and it isn't edited by hand.

### One summary per line

The file has one summary per line and no indentation. The `[` and the `]` each have a line to themselves, and each line in between is one summary followed by a comma, except the last:

```
[
{"schemaVersion":7,"kind":"handler","identity":{},"transitions":[]},
{"schemaVersion":7,"kind":"client","identity":{},"transitions":[]}
]
```

Any JSON parser reads it. A tool that reads a file too large for one string can read it a line at a time and parse each line, after dropping the trailing comma.

suss writes the file under a temporary name and renames it into place at the end. A run killed while writing leaves the previous file.

Files written by releases before 0.34.1 are indented, and suss still reads them when they're under about 512 MB.

### Values written once

Summaries repeat a lot of what they say. A GraphQL client summary has a copy of its component's transitions, and a transition lists every effect reached before it returns.

From version 7, a file writes an object or array that appears more than once, and prints to 32 characters or more, in full the first time and as a reference after that:

```
{"schemaVersion":7,"kind":"client","transitions":[{"id":"Orders.list:return:none:a57768c","effects":[{"$def":1,"$value":{"type":"invocation","callee":"fetchOrders","args":[]}}]}]},
{"schemaVersion":7,"kind":"client","transitions":[{"id":"Orders.refresh:return:none:a57768c","effects":[{"$ref":1}]}]}
```

| The file has | A reader replaces it with |
|---|---|
| `{"$def":n,"$value":v}` | `v` |
| `{"$ref":n}` | The `v` of the `$def` that has the same `n`, which comes earlier in the same file. |

A summary itself is never a reference, so each line is still one summary.

`parseSummaries`, and `readSummaryFile` from `@suss/behavioral-ir/files`, put every value back before they validate. What they return is the same as for a file written without references. A tool that parses the JSON itself has to do the same, reading the lines in order.

On a 6,000-file frontend this took the file from 653 MB to 52 MB.

## Top-level fields

| Field | Type | What it is |
|---|---|---|
| `schemaVersion` | number, optional | The format version. Absent means 1. |
| `kind` | `CodeUnitKind` | What sort of unit this is: a handler, a client, a component, and twelve more. |
| `location` | `SourceLocation` | File, line range, character span, export name, `ordinal` (see [The id](#the-id)), workspace, the module when `suss.json` lists modules, and `repository`, the git repository and commit the extract ran in. |
| `identity` | `CodeUnitIdentity` | The name, the export path, the boundary binding, the deployed unit. |
| `bindingFrom` | object, optional | Where the binding's method and host came from, for a client that takes one from its parameters. |
| `inputs` | `Input[]` | How values reach the unit, one per parameter, injection, hook return or closure. |
| `transitions` | `Transition[]` | One per execution path. |
| `gaps` | `Gap[]` | What the summary couldn't account for. |
| `confidence` | `ConfidenceInfo` | How much of the behavior was read, and where the claim came from. |
| `definitions` | record, optional | Types a `ref` shape points at, keyed by definition. |
| `inputReads` | array, optional | What the unit read out of the values it was given, once each. |
| `receiverClass` | object, optional | The subclass an inherited method runs on, for a summary of the method on that subclass. |
| `metadata` | record, optional | Framework-specific data, namespaced by boundary semantics. [`wrappers.applied`](/reference/ir#metadata) lists the filters and middleware around a route, with the `conditions` each one runs under. On a transition, `wrappers.tested` lists the conditions that a function the unit calls tests, and which function that is, and [`refusedInputs`](#refused-requests) lists the parts of the request a framework may refuse it for. [`servedBeside`](/reference/ir#metadata) lists what else serves requests in the route's service, with `routerUnread` on an entry where the app goes into code that suss couldn't follow. |

`location.inTests` is true when the unit is test code and the file's path doesn't show it, because the file's project starts below the directory the path is measured from, as `packages/api/test/app.js` does in an extract of the whole repository.

## One unit

Here is a whole summary, from `suss extract --dir fixtures/express -f express`, with its four transitions, its `inputReads` and its `metadata` cut:

```json
{
  "kind": "handler",
  "location": {
    "file": "fixtures/express/handlers.ts",
    "range": { "start": 17, "end": 39 },
    "span": { "start": 438, "end": 827 },
    "exportName": "get",
    "workspace": "suss",
    "repository": {
      "name": "suss",
      "path": "",
      "remote": "git@github.com:nimbuscloud-ai/suss.git",
      "commit": "83a8fdb338d6875f6af04818ad9effbe10b89c5e"
    }
  },
  "identity": {
    "name": "get",
    "nameKind": "label",
    "exportPath": ["get"],
    "boundaryBinding": {
      "transport": "http",
      "semantics": { "name": "rest", "method": "GET", "path": "/users/:id" },
      "recognition": "express"
    },
    "id": "suss::fixtures/express/handlers.ts::get#GET /users/{id}"
  },
  "inputs": [
    { "type": "parameter", "name": "req", "position": 0, "role": "request", "shape": null },
    { "type": "parameter", "name": "res", "position": 1, "role": "response", "shape": null },
    { "type": "parameter", "name": "next", "position": 2, "role": "next", "shape": null }
  ],
  "transitions": [ ],
  "gaps": [
    {
      "type": "unfollowedCall",
      "conditions": [],
      "consequence": "unknown",
      "description": "The call to db.findById lands on a declaration without a body. What runs there is missing from this summary",
      "callee": "db.findById"
    }
  ],
  "confidence": { "source": "inferred_static", "level": "high" },
  "schemaVersion": 7
}
```

The handler is 23 lines of Express with two guards and a nested condition. The `db` it calls is declared without a body. The walk stopped there, and the gap records which call it was.

### The id

The `id` is the workspace, the file and the name. `nameKind` is `label`, because discovery made the name `get` up from the route's method. A summary named by a label always has its boundary on the end of its id.

A callback a pack claims inside that handler, such as the timer `get.setTimeout#0`, is named by a label too. Its id ends with its handler's boundary, because it doesn't have a boundary key.

Any other summary gets the boundary only when another summary in the run would have the same id and its boundary has a key. A later one in the same file that still matches gets `@2`, `@3`.

`location.ordinal` is 2 for the second function with the unit's name in the file. The first of them doesn't have to be in the run. Such a unit always ends in its boundary or in that number, such as `find@2`, and a new call to the first function doesn't change it. A Python or Ruby method counts under its class, so `Orders.read` and `Users.read` don't get a number.

### Parameters

A parameter the library fills with one field of the request says which field under `field`. FastAPI's `x_tenant_id: str = Header()` is `{ "role": "headers", "field": "x-tenant-id" }`, with the underscores written the way FastAPI sends them.

A parameter with a default says what it is under `default`, in the value references a condition uses. Ruby's `def fetch(url, method = :get)` gives `method` the default `{ "type": "literal", "value": "get" }`, spelled the way a caller's `:get` argument is.

A default the program works out when it runs, such as `Time.now`, is an `unresolved` that quotes it.

## One transition

A transition records that when all of these conditions hold, this output comes out and these effects fire. Here is the 404 branch of the same handler:

```json
{
  "id": "get:response:404:9d39a1a",
  "conditions": [
    {
      "type": "negation",
      "operand": {
        "type": "truthinessCheck",
        "subject": {
          "type": "derived",
          "from": {
            "type": "derived",
            "from": { "type": "input", "inputRef": "req", "path": [] },
            "derivation": { "type": "propertyAccess", "property": "params" }
          },
          "derivation": { "type": "destructured", "field": "id" }
        },
        "negated": true
      }
    },
    {
      "type": "truthinessCheck",
      "subject": { "type": "dependency", "name": "db.findById", "accessChain": [] },
      "negated": true
    }
  ],
  "output": {
    "type": "response",
    "statusCode": { "type": "literal", "value": 404 },
    "body": {
      "type": "record",
      "properties": { "error": { "type": "literal", "value": "not found" } }
    },
    "headers": {}
  },
  "effects": [
    {
      "type": "invocation",
      "callee": "db.findById",
      "args": [{ "kind": "identifier", "name": "id" }],
      "async": true,
      "location": { "start": 25, "end": 25 }
    }
  ],
  "location": { "start": 28, "end": 28 },
  "isDefault": false
}
```

There are two conditions here, joined with AND: the id is present, and `db.findById` came back falsy. `OR` goes inside a predicate instead, in the `compound` variant. Two transitions have the same precondition when their condition lists are structurally equal.

Conditions are structured when the reader could take the expression apart, and opaque when it couldn't. An opaque predicate keeps the source text and a reason. A downstream tool knows the branch is there and decides for itself how to treat it.

The `id` is content-addressed: `${functionName}:${terminalKind}:${statusKey}:${hash7}`, where the hash is over the ordered condition chain's source text. Reordering branches keeps the ids. Changing a status, a condition or a terminal kind gives you a new one.

### Refused requests

A framework can send a response before the handler runs, because a value in the request doesn't fit the type the code declares. FastAPI sends 422 for `GET /orders/abc` and for `GET /orders/1?limit=x` when the route takes `order_id: int` and `limit: int = 20`:

```json
{
  "conditions": [
    { "type": "opaque", "sourceText": "request input fails validation", "reason": "complexExpression" }
  ],
  "output": {
    "type": "response",
    "statusCode": { "type": "literal", "value": 422 },
    "body": null,
    "headers": {}
  },
  "metadata": { "refusedInputs": ["pathParams", "queryParams"] }
}
```

`refusedInputs` lists every part of the request that can cause the response, by the role an [input](/reference/ir#input) has. An `unread` entry means that something suss couldn't read may cause it too, such as a dependency from a package it has no source for. A transition without the field doesn't say anything about the request. A reader that doesn't know the field sees the same 422 as before.

### Unreachable branches {#a-branch-that-can-never-run}

A transition whose conditions can never all be true keeps its place, and says why under `unreachable`. This route tests what `loadOrder` found. `loadOrder` returns `toOrder(row)` when a row came back and `{}` when it didn't find one:

```json
"unreachable": {
  "condition": 0,
  "values": {
    "type": "record",
    "properties": {
      "id": { "type": "union", "variants": [{ "type": "unknown" }, { "type": "undefined" }] },
      "total": { "type": "union", "variants": [{ "type": "unknown" }, { "type": "undefined" }] }
    }
  },
  "every": "truthy"
}
```

`condition` is the position in `conditions` of the one that can never be true, here `!loadOrder()`. `values` is every value its subject can have, an object that has `id` and `total` or has neither.

`every` says what the language makes of each. The 404 never happens, because in JavaScript every object is truthy.

suss sets the field only for a test of a value's truth, such as `x`, `!x` or `not x`, and only when it read every value that can reach the test. It follows the value through names written once and through calls to project functions it can see whole, under each language's rule:

| Language | The rule suss applies |
|---|---|
| JavaScript | Every object and array counts as true. |
| Python | An empty dict, list, tuple or string counts as false. |
| Ruby | Everything but `nil` and `false` counts as true. |

A value read off an input, a member, a name from outside the function, or a call it can't follow leaves the transition alone.

## One effect

The transition above has an `invocation` effect, which records that a call fired and what it was passed. The other kind is `interaction`, which records a typed boundary crossing. This one is from `suss extract -f aws-lambda -f aws-dynamodb` over a Lambda that reads a DynamoDB table:

```json
{
  "type": "interaction",
  "binding": {
    "transport": "aws-sdk",
    "semantics": {
      "name": "storage",
      "storageSystem": "aws.dynamodb",
      "scope": "default",
      "container": "Invoices",
      "accessPath": null
    },
    "recognition": "@suss/framework-aws-dynamodb"
  },
  "callee": "dynamo.send",
  "interaction": {
    "class": "storage-access",
    "kind": "read",
    "fields": ["*"],
    "operation": "GetItemCommand",
    "selector": ["invoiceId"]
  },
  "location": { "start": 19, "end": 24 }
}
```

### Effect location

`location` gives the first and last line of the call or read that produced the effect, in the same file as the transition's `location`. The `dynamo.send(...)` above is written across six lines.

A tool that wants to point at the call reads the lines here instead of searching the file for `callee`, which finds every other `dynamo.send` too. An effect that doesn't come from a line of source, such as one a contract declares or a call a test framework makes on the unit's behalf, has no `location`.

### Repeated effects

A transition lists each effect once, however many sites on that path produced it. The repeats become `count`. A path that calls the same validator thirteen times has one effect with `"count": 13`, and a path that calls it once has no `count` at all.

The folded effect keeps the first site's `location`. `callee` is the source text with its whitespace collapsed. A chain broken across lines and the same chain written on one line are one effect.

### What a call runs

An `invocation` lists the summary it reaches in `summary`. When the call may run one of several functions, they are in `possibleSummaries` instead:

```json
{
  "type": "invocation",
  "callee": "s.store.Save",
  "possibleSummaries": ["store.go::Mem.Save", "store.go::Pg.Save"],
  "receiverTypes": 2
}
```

`receiverTypes` appears when the function depends on the type of a value, and says how many types suss found. If suss couldn't follow all of them, the unit also has an `unfollowedCall` gap.

A call with `"startsTask": true` starts work beside the unit, as Go's `go refresh()` does. Don't count what the task does as done before the unit responds. [IR types](/reference/ir#invocation-targets) has the other fields that link a call.

### Listed effects

A transition lists only the effects that can run before it ends. A route that returns 404 when the read doesn't find a row leaves the write it makes after that check off the 404.

An effect written inside the loop that the transition ends in stays on it, because an earlier pass may have run it. Cleanup in a `finally` or `ensure` around the place it ends stays too.

### Boundary crossings

Every `interaction` includes the `BoundaryBinding` of the resource it reaches. The checker pairs it against whatever declares that resource, such as a Prisma schema or a CloudFormation table.

The nine classes are `storage-access`, `service-call`, `message-send`, `message-receive`, `unit-invoke`, `config-read`, `metadata-read`, `schedule` and `stream-write`. [IR types](/reference/ir#effect) has each one's fields.

A read in a method that many objects share, which reads the table its constructor stored, has `"container": null` and lists the table for each construction in `containerByConstruction`. The calls that run it list where their receiver was made in `receiverConstructions`. [IR types](/reference/ir#effect) says how a reader puts the two together.

## Hidden values

suss writes `<hidden>` in place of a text that looks like a password, a token or a key. This handler has two of them:

```ts
if (req.headers["x-admin-token"] === "made-up-value") {
  db.connect({ user: "app", password: "another-made-up-value" });
}
```

The summary has the header, the call and the field names, without the two values:

```json
{
  "type": "invocation",
  "callee": "db.connect",
  "args": [
    {
      "kind": "object",
      "fields": {
        "user": { "kind": "string", "value": "app" },
        "password": { "kind": "identifier", "name": "<hidden>" }
      }
    }
  ],
  "async": false
}
```

suss hides a text for one of two reasons:

| Reason | Examples |
|---|---|
| Its name | A field, a header, a setting, a constant, a function or a column in an SQL statement called `password`, `apiKey`, `x-auth-token` or `DB_PASSWORD`, a text compared with one, or the secret in a call such as `basic_auth("app", "...")` or `setToken("...")` |
| Its form | A key with a prefix that a known service gives its keys, a JSON web token, a private key, the credential after `Bearer` or `Basic`, or the token in the path of a Slack or Discord webhook or a Telegram bot |

What a hidden value turns into depends on where it was:

| Place | What the summary has |
|---|---|
| An argument of a call | `{ "kind": "identifier", "name": "<hidden>" }` |
| A condition or a header | `{ "type": "unresolved", "sourceText": "<hidden>" }` |
| A field of a body | `{ "type": "text" }`, a string without a known value |
| A URL or a connection string | The same text with only the secret part replaced, as in `postgres://app:<hidden>@db.example/app` or `https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/<hidden>` |
| A setting's default, or the value a deployment template gives it | `"<hidden>"` |
| Part of a longer text, such as `"v1:" + API_TOKEN` | The text with that part replaced, `v1:<hidden>`. When the secret is short or a plain word, all of the text is hidden. |

The checks treat a hidden value as one suss couldn't read. Two of them never count as the same value or as different ones. [`suss ask "how is <unit> used"`](/reference/cli/ask#helper-usage) puts the calls that pass one in a group called `<hidden>`.

The page that `suss map` writes and the answer to a `why` question quote lines of your source. suss hides the same values there.

Some texts stay readable even with such a name:

- A message such as `"Password is required"`. A password of three words or more is hidden, unless one of its words is common in labels and messages.
- `tokenType: "Bearer"`, which says what kind of token it is.
- The value of `TOKENS_TABLE`, which is the name of a table.
- `next_page_token: "page-2"` and `max_tokens: "4096"`.
- Numbers that aren't in quotes.

suss can miss a value, so read a summary file before you share it outside your team. It doesn't recognize:

- A password under a name that doesn't say so, or a password of two words.
- A key in the path of a URL that isn't one of those above. suss pairs a client with a server by the path, so it stays.
- A password that a call such as `login("app", "...")` passes by position, unless a constant with a telling name has it.

Files that suss 0.42 and older wrote still have the values in them. Run `suss extract` again to replace one.

## Provenance

A transition whose effects write a column or pick rows by one records where each of those values came from, under `provenance`. The GetItem above, written in an Express route as `{ Key: { invoiceId: req.params.id } }`, gives:

```json
"provenance": [
  {
    "at": { "slot": "selector", "effect": 0, "name": "invoiceId" },
    "from": [{ "type": "input", "inputRef": "req", "path": ["params", "id"] }]
  }
]
```

`at` says which column of which effect:

| Field | What it is |
|---|---|
| `effect` | The effect's position in the transition's `effects`. |
| `slot` | `field` for a column the access writes, and `selector` for one it picks rows by. |
| `name` | The column. |

`from` lists every place the value could have come from, in the value references a condition uses:

| Reference | What it means |
|---|---|
| `input` | A path off one of the unit's inputs. |
| `literal` | A value written in the source. |
| `unresolved` | Where suss stopped following the value, with the source text it stopped at: a call into a library that a pack doesn't describe, or a parameter of a helper function. |
| `derived` | A value the language converted on the way, as `Number(req.params.id)` or `params[:id].to_i`. Its `derivation` is a `methodCall` that says which conversion, with the input under it. |

A transition without such a column has no `provenance` field.

## `bindingFrom`

A helper that sends whatever method its caller passes is a client like any other. Its binding has the method the library sends when the call doesn't give one, or null when the library doesn't have a default method.

`bindingFrom` says where the method and the host came from, in the same value references. This Python helper:

```python
def send(url, method="GET"):
    return requests.request(method, url)
```

gives a client whose binding is `{ "name": "rest", "method": null, "path": null }` and whose `bindingFrom` is:

```json
"bindingFrom": {
  "method": [{ "type": "input", "inputRef": "method", "path": [] }],
  "host": [
    {
      "type": "derived",
      "from": { "type": "input", "inputRef": "url", "path": [] },
      "derivation": { "type": "propertyAccess", "property": "host" }
    }
  ]
}
```

The `host` of the `url` parameter is where the request goes. A client with a `bindingFrom` lists the function's parameters under `inputs`, each with its `default`.

A reader can take a caller's argument at the parameter's `position`, or the default when the caller leaves it out, and put it in the binding's place. Any other client has an empty `inputs` list.

### `when`

A helper that picks its request by the verb it's passed gives one client per request, and `when` says which value picks each. This Ruby helper:

```ruby
def fetch(url, method = :get)
  if method == :get
    host.get(path)
  elsif method == :post
    host.post(path, body)
  end
end
```

gives the `POST` client `"when": [{ "type": "negation", "operand": <method == "get"> }, <method == "post">]`, each a `comparison` of the input with a `literal`.

`when` lists the conditions every path to the request passes, as a branch records them, and appears only when one of them is about an input. A `case` on the verb doesn't give a `when`, because suss doesn't read its arms as comparisons.

A client whose method and host are written out in the call has no `bindingFrom`.

## Pairing

Two summaries describe opposite sides of one boundary when their `semantics` match. Each protocol matches in a different way:

| Semantics | Pairs on |
|---|---|
| REST | `(method, normalizedPath)` |
| `function-call` | `package::exportPath` |
| Storage | `(storageSystem, scope, container, accessPath)` |

[Boundary semantics](/theory/boundary-semantics) has the whole set.

An identity field is null when the source never said what it is. A send whose queue URL comes from a variable still appears:

```json
{ "name": "message-bus", "messageBus": "aws_sqs", "channel": null }
```

suss leaves that summary unpaired. Pairing a null against whatever the source text happened to spell would put two unrelated boundaries together.

A REST `method` of `"*"` means the handler responds to every method, and it pairs with whatever method each consumer uses.

### Route paths

A REST `path` is the route as the pack read it. A path the route declares outright keeps its spelling. An Express route keeps `:id`.

A path suss had to work out, from a prefix a variable supplies or pieces the code joins together, is written in the pattern grammar below. Pairing normalizes every path to that grammar first. A tool that reads paths should expect either form.

| Spelling | Meaning |
| --- | --- |
| `/users/{id}` | one segment the code fills in at runtime |
| `/files/{tenant?}` | zero or one segment |
| `/files/{rest+}` | one or more segments |
| `/files/{rest*}` | zero or more segments, the same as a bare `*` segment |
| `/files*` | any path that starts with `/files`, such as `/files2` or `/files/a/b` |
| `(/api\|/api/v2)/orders` | one of the options, and an option may contain a slash |
| `{RootPath}/api/repos` | a base path the deployment sets in front of the route, which pairing reads as the origin |

A hole's name is what the code called it, or a placeholder such as `value` where the expression didn't have a name.

Two paths pair when some request satisfies both. `/api/orders/{rest*}` pairs with a consumer of `/api/orders`, and `(/api|/api/v2)/orders` pairs with a consumer of either option.

A hole at the very front, without a slash before it, is a base: a client's base URL the code leaves open, or a route's base path that the deployment sets. Pairing reads it as the origin on either side. `{RootPath}/api/repos` pairs with a consumer of `/api/repos` or `{API_URL}/api/repos`.

## Versions

Every summary this build writes says `"schemaVersion": 7`. A summary without the field is version 1, written by 0.3.x. The parsers in `@suss/behavioral-ir` read every version ever published. A published artifact never needs rewriting.

| Version | What changed |
|---|---|
| 1 | An identity field the source didn't state is the empty string. |
| 2 | Those fields are null instead, the empty string is invalid, and `"*"` becomes the REST method wildcard. |
| 3 | A parameter input's `role` can be null, for a parameter whose role suss couldn't read. |
| 4 | One `storage` variant replaces `storage-relational`. |
| 5 | A store and a bus go by the names OpenTelemetry's semantic conventions give them. A summary and a span spell one boundary the same way. |
| 6 | A metric's measurement words are OpenTelemetry's too: `histogram`, and `gauge`, `delta`, `cumulative` for what one measurement covers. |
| 7 | A file writes a value it repeats once and refers back to it after, as [values written once](#values-written-once) describes. A summary means the same as at 6. |

Two of those bumps needed a hand edit. Moving to 5 changes a suppression that says which bus (`bus:sqs order.placed` becomes `bus:aws_sqs order.placed`), and a `storageSystem` of `postgres` in pack config becomes `postgresql`. The other bumps didn't need a hand edit.

## Stability guarantees

The format is stable enough to build on:

- **The parsers read every version ever published.** `parseSummaries` normalizes an older artifact on the way in. A file written by any released version reads back as the current shape.
- **A breaking change bumps the major version** of `@suss/behavioral-ir` and comes with a migration note in the [changelog](/reference/changelog).
- **Adding an interaction class, a code unit kind, an output type or a semantics variant is additive.** A tool that dispatches on `class`, `kind`, an output's `type` or `semantics.name` needs a default branch. It never gets a new required field on a shape it already reads.
- **Transition ids survive reordering and reformatting.** They're computed from the condition chain's source text, with source offsets left out. A diff across two points in time matches by id.
- **A null identity field means the source didn't say.** It never means the empty string, which is invalid from version 2 on.
- **Paths are relative.** Every path is measured from the root of the project it's in. Two checkouts of one project write the same summaries. A path a summary records for a file in another project, such as an import of a sibling package, starts with that project's name, as in `@acme/shared::src/routes.ts`.
- **The JSON is the canonical artifact.** The text `suss inspect` prints is written for people to read, and it changes with the CLI. Build your tool on the JSON. [Format stability](/reference/cli/inspect#format-stability) lists the parts of the text that do stay put.

[Reading a file](#reading-a-file) says how to parse one from TypeScript or any other language.

## Publishing summaries with a package

The format doesn't contain anything machine-specific. A library author can ship pre-built summaries alongside the package, and consumers pair against them without reading the source. [Publish summaries](/guides/publish-summaries) has the convention.
