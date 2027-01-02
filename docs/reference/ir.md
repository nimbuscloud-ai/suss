---
title: IR types
description: Every type in the behavioral IR, field by field, grouped by what it describes.
---

# IR types

A summary file is a list of `BehavioralSummary` objects, one per code unit. In TypeScript, read one with `@suss/behavioral-ir`:

```typescript
import { readSummaryFile } from "@suss/behavioral-ir/files";

for (const summary of readSummaryFile(".suss/code.json")) {
  for (const transition of summary.transitions) {
    console.log(summary.identity.name, transition.output.type);
  }
}
```

Install `@suss/behavioral-ir` (one peer dependency on `zod`) and call `parseSummaries(json)` to validate and narrow in one step, or `safeParseSummaries(json)` to handle errors without throwing. `readSummaryFile` does the same for a file on disk. From another language, validate against the published [`behavioral-summary.schema.json`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/behavioral-ir/schema/behavioral-summary.schema.json).

## Every type

| Type | What it describes |
|---|---|
| [`BehavioralSummary`](#behavioralsummary) | One code unit: what it is, where it is written, and every path through it. |
| [`CodeUnitKind`](#codeunitkind) | What sort of unit it is, such as a handler, a client or a component. |
| [`SourceLocation` and `CodeUnitIdentity`](#sourcelocation-and-codeunitidentity) | Where the unit is written, and what it is wherever it moves. |
| [`BoundaryBinding`](#boundarybinding) | Which boundary the unit is on, and the rule that pairs it. |
| [`Transition`](#transition) | One execution path: its conditions, its output and its effects. |
| [`Predicate`](#predicate) | One condition gating a transition. |
| [`Output`](#output) | What a terminal produces. |
| [`RenderNode`](#rendernode) | The tree a component renders. |
| [`Effect`](#effect) | What a transition does besides producing a value. |
| [`Input`](#input) | One way a value reaches a code unit. |
| [`Gap`](#gap) | Something the summary couldn't account for. |
| [`ValueRef`](#valueref) | Where a value inside a code unit came from. |
| [`TypeShape`](#typeshape) | The shape of a response body, a return value or a message. |
| [`ConfidenceInfo`](#confidenceinfo) | How much of the behavior suss read, and where the claim came from. |
| [`Finding`](#finding) | Two sides of a boundary that disagree. |
| [`RunFinding`](#runfinding) | A problem with the run itself. |
| [`SummaryDiff`](#summarydiff) | What changed in one unit between two runs. |
| [`RawCodeStructure`](#rawcodestructure) | What an adapter hands the extractor, before it becomes a summary. |

The types come from two packages. `@suss/behavioral-ir` defines the summary, the transition and the finding. `@suss/ir-core` defines the primitives every suss IR shares, which are the boundary binding, the type shape, the source location and the confidence block.

Both are generated from zod schemas, and the JSON Schema the package publishes is generated from those at build time.

## The summary

### `BehavioralSummary`

```typescript
interface BehavioralSummary {
  schemaVersion?: number;
  kind: CodeUnitKind;
  location: SourceLocation;
  identity: CodeUnitIdentity;
  bindingFrom?: { method?: ValueRef[]; host?: ValueRef[]; when?: Predicate[] };
  inputs: Input[];
  transitions: Transition[];
  gaps: Gap[];
  confidence: ConfidenceInfo;
  definitions?: Record<string, TypeShape>;
  inputReads?: Array<{ input: string; path: string[] }>;
  receiverClass?: { file: string; name: string };
  metadata?: Record<string, unknown>;
}
```

suss writes one of these per code unit. It's flat JSON without cycles, apart from the recursive `ValueRef`, `Predicate`, `TypeShape` and `RenderNode` trees.

| Field | What it is |
|---|---|
| `schemaVersion` | The format version. Version 7 is current, and a summary written by 0.3.x has no `schemaVersion`, which the parsers read as version 1. [Summary format](/reference/summary-format#versions) lists what each version changed. |
| `kind` | What sort of unit this is. See [`CodeUnitKind`](#codeunitkind). |
| `location`, `identity` | Where the unit is written, and what it is. See [`SourceLocation` and `CodeUnitIdentity`](#sourcelocation-and-codeunitidentity). |
| `bindingFrom` | Set on a client whose request takes its method or host from one of the function's own parameters. See [`bindingFrom`](#bindingfrom). |
| `inputs` | How values reach the unit. See [`Input`](#input). |
| `transitions` | One per execution path. See [`Transition`](#transition). |
| `gaps` | What the summary couldn't account for. See [`Gap`](#gap). |
| `confidence` | How much of the behavior was read. See [`ConfidenceInfo`](#confidenceinfo). |
| `definitions` | The table a `ref` shape points into. See [`definitions`](#definitions). |
| `inputReads` | What the unit read out of the values it was given, once each, as an input name and a property path. |
| `receiverClass` | Set on a summary of a method running on a subclass that inherits it. See [`receiverClass`](#receiverclass). |
| `metadata` | Framework-specific data that doesn't fit the universal structure. See [`metadata`](#metadata). |

#### `definitions`

`definitions` is keyed the way `typeDefinitionKey` in `@suss/ir-core` builds a key. `withDefinitionsInlined` puts a definition back into a shape, and every comparison reads the inlined form.

It substitutes definitions down to `MAX_SHAPE_DEPTH` levels below the top of a shape. An extractor can leave out a type that isn't referenced that close to the top of any shape.

The TypeScript adapter leaves such types out. A ref to a type it left out has `from` and no `def`, the same as a ref where its walk stopped at that depth.

#### `bindingFrom`

A client that takes its method from a parameter still has a binding with the method the library sends when the caller doesn't give one. `method` says the method actually comes from that parameter. A reader puts each caller's argument, or the parameter's default, in its place.

`host` does the same for the host, as the `host` of a URL parameter when the request reads its host out of a URL. `when` lists the conditions on the parameters that pick this request, for a helper that sends a different request for each verb it is passed.

The unit then lists the function's parameters under `inputs`. [Summary format](/reference/summary-format#bindingfrom) has an example.

#### `receiverClass`

`receiverClass` is set when the method does something else on the subclass than on the class it's written in. `BaseService.call` doing `new(...).call` runs the subclass's `call` when the caller sent it to `Invoices::CreateService`. That caller links to a summary with `receiverClass` set to `Invoices::CreateService`.

`location` is still where the method is written, and the export path starts with the subclass. The summary without it describes the method on the class it's written in.

#### `metadata`

Keys are namespaced by boundary semantics: HTTP-scoped entries go under `metadata.http.*`, GraphQL under `metadata.graphql.*`. Semantics-neutral keys such as `metadata.derivedFromWrapper` stay at the top level. A tool that doesn't need any of it can ignore the field.

#### `metadata.refusedInputs`

On a transition for a request the framework refuses before the handler runs, `metadata.refusedInputs` lists the parts of the request that can cause it: `pathParams`, `queryParams`, `requestBody` or another role an [input](#input) can have. An `unread` entry means that something suss couldn't read may cause it too. The [summary format](/reference/summary-format#refused-requests) has an example.

#### `metadata.wrappers`

`metadata.wrappers.applied` lists the middleware, filters and error handlers around a route, outermost first. Each entry has the `file` and `name` of the wrapper's own summary.

An entry's `conditions` are the predicates that its registration tests on each request, as `before_action :check, if: :signed_in?` does. The wrapper runs when all of them are true, and its outcomes on the route start with them. `mayNotRun` gives the reason when suss can't tell whether the wrapper is on the route at all.

A wrapper that comes from a package has no summary. When suss's pack knows it, `library` has the requests it turns away, under `refuses`. `library.mayAlso` says what else it may send: `because` is the reason, and `statuses` lists the statuses when they're known.

A wrapper suss couldn't read has `unread`, with what the code calls it, the framework's word for its kind, and when it runs: `before`, `around`, `onThrow`, or `inside` for one that the handler passes its request to. The route then has an [`unfollowedCall`](#unfollowedcall) gap for it.

A client often passes its response to a function that tests the status, and suss copies that function's paths into the client's. `metadata.wrappers.tested` on such a transition says which of its `conditions` the function tests. This is `loadOrder`, which passes its response to `handle`:

```json
{
  "conditions": [{ "type": "comparison", "…": "status === 422" }],
  "metadata": {
    "wrappers": {
      "tested": [
        {
          "from": { "file": "src/handle.ts", "name": "handle" },
          "conditions": [{ "type": "comparison", "…": "status === 422" }]
        }
      ]
    }
  }
}
```

Each entry repeats the conditions, because a wrapper or a filter can add one in front of the path later and the places would be off by one. `tested` leaves out a condition that the client tests itself as well. When a transition doesn't have the field, the client makes every test itself, or an earlier version of suss wrote the summary.

When the function has more than 16 paths, suss joins the ones that end the same way. The joined transition keeps the tests on the response, with an `or` between the paths' own. Tests on anything else are left out, and one more condition says that some are missing: `unmodeled control flow (other tests in a function with more than 16 paths)`.

In TypeScript, Python and Ruby, that function may pass the response on to others, and suss copies their paths too. `tested` says which of them makes the test. Calls between functions that call each other in a circle are left out. A joined test of more than 64 comparisons becomes a condition that suss couldn't read.

#### `metadata.servedBeside`

`metadata.servedBeside` lists what else serves requests in a route's service, such as static files, a proxy or another app. Each entry has the `file` and `line`, and a `path` when suss could read which requests it takes.

`routerUnread` is set on an entry where the app or a router goes into code that suss couldn't follow, so any number of routes may be added there. `check` doesn't report a route as missing when an entry may serve it. `mayNotServe` is why an entry may leave a request alone, and `check` then reports the route at low confidence.

#### `metadata.unsettledKeys`

`metadata.unsettledKeys` lists the keys of a summary's bodies that suss couldn't settle, such as a pydantic model's keys under an alias generator the project wrote:

```typescript
type UnsettledKey = {
  definition?: string;   // the definition the key is in, unset for a body the summary writes out
  key?: string;          // the key as the record has it, unset when the reason covers every key
  about: "name" | "sent" | "value";
  reason: string;
};
```

`about` says what didn't settle: the key's name, whether it's sent, or the type of its value. A finding about one of those keys is low confidence with the reason. So is a finding that the body leaves a key out, when the name of any key in that record didn't settle.

### `CodeUnitKind`

```typescript
type CodeUnitKind =
  | "handler"             // HTTP request to response
  | "loader"              // React Router / Next.js loader
  | "action"              // React Router / Next.js action
  | "component"           // React / Vue / Svelte component
  | "hook"                // custom React hook
  | "middleware"          // Express middleware
  | "resolver"            // GraphQL resolver
  | "consumer"            // message consumer
  | "client"              // API client call site
  | "worker"              // background worker, scheduled task
  | "library"             // function reachable through a package's exports
  | "caller"              // function that calls into another package's exports
  | "module-init"         // what a module does when it is first imported
  | "scheduled-callback"  // a function handed to setTimeout or a library hook
  | "test";               // one test case, named by its title path
```

How inputs arrive and what counts as output depend on the kind. A handler takes a request and produces a response. A component takes props and state and produces a UI tree. A consumer takes a message and produces effects.

#### Consumers and clients

Both are downstream of a boundary, but suss models them differently. A consumer receives a message and produces effects. A client makes a request, branches on the response status and reads fields off the body.

So a client's transitions have `expectedInput` on them where a consumer's have effects. The checker applies different rules to each.

#### Package exports and their callers

`library` and `caller` are the two sides of an in-process `function-call` boundary. The `packageExports` discovery variant produces the `library` side, one per function reachable through the package's `package.json` entry points.

The `packageImport` variant produces the `caller` side, one per (enclosing function, consumed binding). They pair by `fn:<package>::<exportPath>`.

#### Module loads, callbacks and tests

`module-init` is what a source file does at import time, one per file. It's always a consumer, because it reads channels other units declare. `scheduled-callback` is a function the runtime calls at some later point, and what it reaches is recorded on a separate summary.

`test` is one test case, named by its suite titles and its own title joined with ` > `. A PRD scenario lists it under `coveredBy` by that name. It has no boundary binding and doesn't pair with anything. A test pack records these under `metadata.test`:

| Key | When it is set |
|---|---|
| `skipped` | The test is marked to be skipped. |
| `mocks` | What the test replaces before it runs. |
| `unresolvedTitle` | The title isn't a string the adapter could read. |

#### Adding a kind

The union is closed. A pack can't add a kind, because the rest of extraction makes assumptions about each one. A new framework that needs a new kind needs an IR change first.

### `SourceLocation` and `CodeUnitIdentity`

```typescript
interface SourceLocation {
  file: string;
  range: { start: number; end: number };  // line numbers, for a person
  span?: { start: number; end: number };  // character offsets, for joins
  ordinal?: number;                       // 2 for the second function with this name in the file
  exportName: string | null;              // null for an anonymous function
  workspace?: string;
  module?: string;                        // set when suss.json lists modules
  inTests?: boolean;
  repository?: { name: string; path: string; remote?: string; commit?: string };
}

interface CodeUnitIdentity {
  id?: string;
  name: string;
  nameKind?: "binding" | "label";
  exportPath: string[] | null;            // null for unexported code
  boundaryBinding: BoundaryBinding | null;// null for unbound code
  deployableUnit?: DeployableUnit;
}

interface DeployableUnit {
  deploymentTarget: "lambda" | "ecs-task" | "container" | "k8s-deployment" | "worker";
  instanceName: string;
}
```

Location tells you where the code is. Identity tells you what it is, whatever file someone moves it to. Move `services/api/handlers/users.ts` to `services/api/routes/users/index.ts` and the location changes, while the identity, a `getUser` handler bound to `GET /users/:id`, stays the same.

#### Location fields

| Field | What it is |
|---|---|
| `file` | The path from the root of the project the file is in. |
| `range` | The line range, for a reader and an editor link. |
| `span` | The character span, which identity and joins measure with, because two functions can share a line and never an offset range. |
| `ordinal` | 2 for the second function with the unit's name in the file, 3 for the third. It counts functions suss has no summary of too, and is left out for the first. |
| `workspace` | The name of the project the file is in, from its `package.json`. |
| `module` | The module of the application the unit is in, by the name the project's `suss.json` gives it. |
| `inTests` | True when the unit is test code and `file` doesn't show it, because the file's own project starts below the directory `file` is measured from. |
| `repository` | The git repository the extract ran in: its folder name (the main checkout's, for a linked worktree), `path` from the repository's top to where `file` is measured from, its remote and the commit. |

A summary without a source position behind it, such as one read from a contract artifact, has no `span`.

`file` is the path from that project's root. Two services in one repository can both report `src/handlers.ts`. Once their summaries are merged, the workspace tells them apart.

A file an extract reached outside its own project, such as a sibling package in a monorepo, has that package's name and its path inside that package.

The adapter writes `module` on every unit under a module's root. A reader can group by module without working out which folder is which. See [Modules of one application](/reference/cli/extract#modules-of-one-application).

Summaries from two repositories can share a folder and both have `src/index.ts::handler`. `repository` says which one each came from. A link uses it to open the file that was read. It's absent outside a repository.

#### Identity fields

| Field | What it is |
|---|---|
| `id` | Workspace, file and export path together. |
| `nameKind` | Where the name came from. `"binding"` means other code can call the unit by it. `"label"` means discovery made the name up, and a label is never used as a binding. |
| `exportPath` | An array, because deep module namespaces (`namespace.submodule.getUser`) turn up in some frameworks and an array is easier to compare than a dotted string. |
| `boundaryBinding` | Nullable on purpose. A utility function or an internal helper doesn't take part in any contract. An explicit `null` forces a consumer to handle that case. |
| `deployableUnit` | What runs this code, where the pack can work it out: the Lambda's logical id from a SAM template, or the container or deployment name elsewhere. |

A name by itself collides with other names too often to identify a unit. `id` adds the workspace and file.

When two units would still get one id, each gets its boundary key added after a `#`, and if that doesn't tell them apart, the second in the file gets `@2`, the third `@3`.

A unit whose boundary has no key, such as a helper a route calls, doesn't get anything after a `#`, and is told apart by the number alone. The number is an order, not a line. The id stays the same when the code moves.

For a function in your code, the number is the unit's `ordinal`. If a file has two functions called `find`, the second one is always `find@2`, even when nothing calls the first one and suss has no summary of it. A new call to the first one then leaves the second one's id alone.

The checker joins on `deployableUnit`. Several Lambdas can each subscribe to one channel with their own handler, and the channel alone doesn't tell you which handler runs where.

The field is optional, because a React component or a library export is never deployed by itself.

## Boundaries

### `BoundaryBinding`

```typescript
interface BoundaryBinding {
  transport: string;    // the wire: "http", "grpc", "aws_sqs", "in-process", "os"
  semantics: Semantics; // the pairing rule, discriminated on `name`
  recognition: string;  // which pack matched, or "reachable"
}
```

`recognition: "reachable"` marks a unit found through the transitive closure of a unit a pack recognised. It didn't match a pack pattern directly. Such a unit has no pairing identity and isn't cross-checked against anything. Its transitions and effects are extracted in full.

Each protocol is one module under `packages/ir-core/src/semantics`, which defines its schema, its pairing key and its agreement rule:

```typescript
type Semantics =
  | { name: "rest"; method: string | null; path: string | null;
      declaredResponses?: number[]; host?: string;
      optionalFormat?: boolean }
  | { name: "function-call"; module?: string; exportName?: string;
      package?: string; exportPath?: string[] }
  | { name: "graphql-resolver"; typeName: string | null; fieldName: string }
  | { name: "graphql-operation"; operationName?: string;
      operationType: "query" | "mutation" | "subscription" }
  | { name: "runtime-config"; deploymentTarget: string; instanceName: string }
  | { name: "storage"; storageSystem: string | null; scope: string;
      container: string | null; accessPath: string | null }
  | { name: "message-bus"; messageBus: MessageBus; channel: string | null }
  | { name: "metric"; metricSystem: string; metricType: string | null }
  | { name: "unit-invocation"; deploymentTarget: string;
      instanceName: string | null }
  | { name: "io"; target: string | null }
  | { name: "rpc"; package: string | null; service: string | null;
      method: string | null };

type MessageBus =
  | "aws_sqs" | "aws.sns" | "s3" | "eventbridge"
  | "aws_kinesis" | "aws_firehose" | "gcp_pubsub"
  | "bullmq" | "activejob" | "sidekiq" | "celery"
  | "kafka" | "nats"
  | "cloudflare-queues" | "cloudflare-cron" | "cloudflare-tail";
```

[Boundary semantics](/theory/boundary-semantics) describes each variant's pairing rule and the builder helpers packs use.

#### Unstated fields

An identity field is null when the source doesn't say what it is. The empty string is invalid there, because every empty string would pair with every other.

REST's `method` also takes `"*"`, for a handler that serves every method, and it pairs with whatever method each consumer uses.

#### REST hosts and formats

A REST client that writes out an absolute URL keeps its host in `host`, such as `api.example.com:8443`, with a piece suss couldn't read written `{name}`.

A call to a loopback or private address, a name without a dot, or a name under a suffix kept for private networks or examples pairs with the project's routes. A call to any other host doesn't, unless `suss.json` lists the host under `hosts`.

`optionalFormat` is true on a route the framework also serves with `.{format}` after its path, the way Rails serves `/search.json` from `get "search"`.

#### Deployed units

`runtime-config` and `unit-invocation` both take their two fields from `DeployableUnit`, because the pairing key is a deployed unit, and one deployed unit has both of those boundaries on it. `unit-invocation` makes `instanceName` nullable, since only the provider side always has the name.

#### Standard output and standard error

`io` is one of the process's own streams, keyed `io:stdout` or `io:stderr`. It never pairs, because only the writing side is ever in a run.

It has a key so `suss ask "what writes io:stdout"`, an intent document's `results` line and `inspect --diff` can all refer to the stream the same way. `target` is null when the source hands the write a stream the reader couldn't settle.

#### gRPC methods

`rpc` is a gRPC method, or the same method over Connect, gRPC-Web or Twirp, named `package.Service/Method`. A part the code doesn't say is null, and the package is the part code leaves out most often.

The key folds case and underscores in every part, `rpc:shop.v1.cartservice/additem`, because grpc-js writes `addItem` and Ruby writes `add_item` for the `AddItem` a `.proto` declares. The label keeps the spelling the source wrote.

The transport is `grpc`, `connect`, `grpc-web` or `twirp`, and it stays out of the key. An rpc binding has no pairing key. The generic pass leaves it to a separate pass, where a null package agrees with any package.

#### Store names

Storage's `container` and `accessPath` use the boundary-name syntax. You can tell the three forms apart by the braces:

| Form | Example |
|---|---|
| A literal | `orders-v1` |
| A pattern with deploy-time holes | `{stage}-orders-v1` |
| A reference to somewhere else that has the value | `{ORDER_TABLE}` |

`parseBoundaryName` in `@suss/ir-core` is the only function that parses that syntax, and the package's README describes the three forms. A REST `path` also uses braces, but a route parameter stops at the `/` between segments. The two conventions don't collide.

## Behavior

### `Transition`

```typescript
interface Transition {
  id: string;
  conditions: Predicate[];  // AND-joined; all must hold
  output: Output;
  effects: Effect[];
  location: { start: number; end: number };
  isDefault: boolean;
  confidence?: ConfidenceInfo;
  expectedInput?: TypeShape;
  provenance?: ProvenanceEntry[];
  unreachable?: { condition: number; values: TypeShape; every: "truthy" | "falsy" };
  metadata?: Record<string, unknown>;
}
```

One transition records that when all of these conditions hold, this output comes out and these effects fire.

A unit's behavior is its set of transitions, and every execution path through the unit maps to exactly one of them. Where the set isn't exhaustive, the hole is recorded as a `Gap`.

| Field | What it is |
|---|---|
| `id` | Built from the transition's content, and the same after the branches are reordered. See [Transition ids](#transition-ids). |
| `conditions` | A flat AND. `OR` composition happens inside a `Predicate`, through the `compound` variant. |
| `output` | What the terminal produces. See [`Output`](#output). |
| `effects` | What the transition does besides producing a value. See [`Effect`](#effect). |
| `isDefault` | Marks the fall-through case, the one without explicit conditions, or with only early-return guards. |
| `expectedInput` | Set on `client` transitions. See [`expectedInput`](#expectedinput). |
| `provenance` | Where each value an effect writes, or picks rows by, came from. See [`provenance`](#provenance). |
| `unreachable` | Set when the transition can never run. See [`unreachable`](#unreachable). |

Because `conditions` is flat, two transitions have the same precondition exactly when their condition lists are structurally equal.

Most handlers have one default transition. Some have none, because every path is gated, and some have several, one per early return.

#### Transition ids

The `id` reads `${functionName}:${terminalKind}:${statusKey}:${hash7}`, where the hash is the first seven hex characters of a SHA-1 over the ordered condition chain's canonical source text.

`diffSummaries` then survives branch reordering, while changing a status, a condition or a terminal kind gives you a new id.

Condition order is part of the identity, because short-circuit evaluation makes `a && b` and `b && a` behave differently. Source offsets are left out. Reformatting a file doesn't change an id.

#### `expectedInput`

After branching on a status the client reads fields off the body, `result.body.name` and the like. Those reads are collected into a `TypeShape` under `expectedInput`, saying what this client expects for this status. The checker compares it against the provider's body:

```json
{
  "conditions": [{ "type": "comparison", "left": { "...": "result.status" },
                   "op": "eq", "right": { "type": "literal", "value": 200 } }],
  "output": { "type": "return", "value": { "type": "record",
              "properties": { "name": { "type": "text" } } } },
  "expectedInput": {
    "type": "record",
    "properties": {
      "name": { "type": "text" },
      "email": { "type": "text" }
    }
  }
}
```

The client reads `body.name` and `body.email`. A provider `200` without `email` is a mismatch. The field is absent on provider transitions, and on client transitions where the field tracking couldn't resolve the accesses.

A field the client can do without is a `union` with `undefined`. `body.message ?? "failed"` gives an optional `message`. `body.message ?? body.error` gives two optional fields, with the pair under [`requiredAnyOf`](#typeshape), since the client needs one of them. A field is optional too when the client tests for it before every read, as in `if (body.error) { show(body.error.message); }`. The record under `error` is then `nullSafe` as well, because a null doesn't get past the test.

In Go a field counts where the code reads it, as in `reply.Title`, and not where the body is decoded.

`handedOn` lists the keys the client only gives to other code, along with the object they're in. This client reads `title` and returns the whole order:

```go
var order Order // has title and total
json.NewDecoder(res.Body).Decode(&order)
log.Println(order.Title)
return &order, nil
```

`total` is then optional, and the body's record has:

```json
{ "handedOn": ["total"] }
```

Whoever gets the order may read `total` or not, and the summary doesn't say. When no response of the operation has the field, the checker reports it at low confidence. When another response has it, the checker doesn't report it, because one struct often has the fields of both the result and the error.

A field the same path also reads or tests isn't in the list. Only the Go adapter writes `handedOn` so far. A reader that skips it sees a field the client can do without.

`readsWithDefault` lists the fields the client has a default for, one entry per default. `body.data?.items ?? body.items ?? []` gives this on the body's record:

```json
{ "readsWithDefault": [{ "paths": [["data", "items"], ["items"]] }] }
```

When no response includes any of those fields, the client always uses its default, and the checker warns about it. The list leaves out `body.items ?? body`, where the client falls back on the response itself.

#### `provenance`

`provenance` says where the value in each column an effect writes, or picks rows by, came from: a path off one of the unit's inputs, a literal, or the place suss stopped following it.

Each entry is `{ at, from }`, where `at` gives the effect's position in `effects` and the column, and `from` is a list of `ValueRef`s. It's absent when the transition's effects don't have such a column. [Provenance](/reference/summary-format#provenance) has an example.

#### `unreachable`

`unreachable` is set when the transition can never run, because one of its conditions can never be true. `condition` is that condition's position in `conditions`, `values` is every value the condition's subject can have, and `every` says what the language makes of each of them.

The transition stays in the list. [Unreachable branches](/reference/summary-format#a-branch-that-can-never-run) says when suss sets it.

### `Predicate`

```typescript
type Predicate =
  | { type: "nullCheck"; subject: ValueRef; negated: boolean }
  | { type: "truthinessCheck"; subject: ValueRef; negated: boolean }
  | { type: "comparison"; left: ValueRef; op: ComparisonOp; right: ValueRef }
  | { type: "typeCheck"; subject: ValueRef; expectedType: string }
  | { type: "propertyExists"; subject: ValueRef; property: string; negated: boolean }
  | { type: "compound"; op: "and" | "or"; operands: Predicate[] }
  | { type: "negation"; operand: Predicate }
  | { type: "call"; callee: string; args: ValueRef[] }
  | { type: "opaque"; sourceText: string; reason: OpaqueReason };

type ComparisonOp = "eq" | "neq" | "gt" | "gte" | "lt" | "lte";

type OpaqueReason =
  | "complexExpression" | "externalFunction"
  | "dynamicValue" | "unsupportedSyntax";
```

Each variant has exactly the fields it needs.

- **`truthinessCheck` against `nullCheck`.** JavaScript's `if (x)` tests truthiness, which is a different test from `x != null`, since `0`, `""` and `false` are falsy too. A nullness check is about whether the value is there at all. Treating the two as one condition would pair up branches that guard against different things.
- **`compound` against `negation`.** `compound` covers `and` and `or`, and leaves `not` to its own variant. A `not` of a `not` collapses to the operand, and keeping negation separate makes that rewrite straightforward. `compound` takes any number of operands. There's no separate binary form.
- **`opaque` is a normal variant.** When the extractor can't take a condition apart, it keeps the source text and records why. A downstream tool then knows the branch exists and decides for itself how to treat it.

### `Output`

```typescript
type Output =
  | { type: "response"; statusCode: ValueRef | null; body: TypeShape | null;
      headers: Record<string, ValueRef> }
  | { type: "throw"; exceptionType: string | null; message: string | null;
      exceptionAncestors?: string[]; ancestryIncomplete?: boolean;
      mayBeSubclass?: "read" | "any";
      statusWhenUncaught?: number; unreadStatus?: ValueRef }
  | { type: "render"; component: string; props?: Record<string, unknown>;
      root?: RenderNode }
  | { type: "return"; value: TypeShape | null }
  | { type: "delegate"; to: string }
  | { type: "emit"; event: string; payload?: TypeShape }
  | { type: "void" }
  | { type: "exit"; code: ValueRef | null };
```

`Output` is what a terminal produces. Each pack uses the variants its framework needs, and the union itself has nothing framework-specific in it.

| Variant | What it is |
|---|---|
| `response` | An HTTP response. `statusCode` is a `ValueRef`, because the status can be dynamic (`res.status(code).json(...)`). A literal 200 arrives as `{ "type": "literal", "value": 200 }`. |
| `throw` | An exception. See [Throws](#throws). |
| `render` | A component render result. `component` is the root element's name, and `root` is the whole [`RenderNode`](#rendernode) tree. |
| `return` | A plain return. `value` is a `TypeShape`, because for a hook or a utility the shape is the contract. |
| `delegate` | Passes control on, to the next middleware or handler. `to` is a symbolic name such as `"next"`. |
| `emit` | Puts an event or a message on a channel. |
| `void` | An explicit void return, or a fall-through that doesn't produce anything observable. |
| `exit` | Ends the process, as `process.exit(1)` does. See [Exit codes](#exit-codes). |

`root` is filled in by packs that read their language's render form. A checker can compare it against a contract source such as a Storybook story.

#### Throws

`throw` keeps the constructor expression as text (`"HttpError.NotFound"`), because the class itself can't be resolved statically in general.

Where an adapter reads the class's ancestry, as the Ruby adapter does for a `raise`, `exceptionAncestors` lists the classes and modules it inherits from. `ancestryIncomplete` says the list stops at a class the run didn't read. Composition uses them to pick the `rescue_from` handler that catches the throw.

`mayBeSubclass` says the exception may be of a class under `exceptionType`, as it is when the code raises again what a handler caught: `raise e` after `rescue StandardError => e` in Ruby, or after `except KeyError as e` in Python. A handler for a class under it then may catch the throw. A raise that builds its exception, such as `raise NotFound` or `throw new NotFound()`, leaves it unset.

`"read"` says only a class the run read can be under it, as for an app's own class, which a gem's class can't inherit from. `"any"` says a class the run didn't read can be too, as for Ruby's `StandardError`.

`statusWhenUncaught` is the status the framework sends by itself when the exception isn't caught, such as the 404 Rails sends for a record `find` didn't find.

`unreadStatus` is there instead when the framework sends a status that suss couldn't read as a number. A helper that ends in `throw new HttpException(message, statusCode)` has `{ "type": "unresolved", "sourceText": "statusCode" }` there.

On a route where the throw isn't caught, composition replaces it with a response that has that status. Where a handler only may catch it, composition keeps both.

#### Exit codes

`code` on an `exit` is a `ValueRef` for the same reason a status is one: `process.exit(code)` computes it, and comes out as the source text it came from.

The path ends at an exit. `process.exitCode = 1` lets the function keep going, and is a `stateChange` effect instead.

A function whose return value becomes the process's exit code, however many callers pass it up, keeps its `return` outputs and gets `metadata.process.exitCodeFrom: "return"`. The summary still says what the function's own code does, and a check of an exit code reads the mark beside it.

A command that returns `failed ? 1 : 0` gets one transition per arm, each guarded by the test.

### `RenderNode`

```typescript
type RenderNode =
  | { type: "element"; tag: string; attrs?: Record<string, string>;
      target?: { file: string; name: string }; children: RenderNode[] }
  | { type: "text"; value: string }
  | { type: "expression"; sourceText: string }
  | { type: "conditional"; condition: string;
      whenTrue: RenderNode; whenFalse: RenderNode | null };
```

`RenderNode` is the tree under `Output.render.root`. `attrs` gives attribute values as source text, quotes included, and a boolean shorthand such as `<input disabled>` maps to the empty string.

`target` records where the tag's component is declared, when the walk managed to resolve it, using the file and name that child's summary is keyed on. A checker can then join this render edge to that summary. A host tag leaves `target` unset.

On a `conditional`, a null `whenFalse` covers both `{cond && <X/>}` and an else written as `null`, since React doesn't render anything either way.

### `Effect`

```typescript
type Effect = ({ count?: number; location?: { start: number; end: number } }) & (
  | { type: "mutation"; target: string; operation: "create" | "update" | "delete" }
  | { type: "invocation"; callee: string; args: unknown[]; async: boolean;
      summary?: string; declaredAt?: DeclarationPlace;
      argsDeclaredAt?: Record<string, DeclarationPlace>;
      argsSummary?: Record<string, string>;
      possibleDeclaredAt?: DeclarationPlace[];
      possibleSummaries?: string[];
      receiverTypes?: number; startsTask?: true;
      calleeParameter?: number;
      receiverClass?: { file: string; name: string };
      receiverConstructions?: string[]; onOwnReceiver?: true;
      preconditions?: Predicate[] }
  | { type: "emission"; event: string; payload?: unknown }
  | { type: "stateChange"; variable: string; newValue?: unknown }
  | { type: "interaction"; binding: BoundaryBinding; callee?: string;
      groupId?: string; preconditions?: Predicate[];
      unread?: UnreadReason;
      containerByConstruction?: Record<string, string>;
      interaction: Interaction }
);

type UnreadReason =
  | "handedOver" | "spreadArguments" | "boundArguments"
  | "noCaller" | "tooManyCallers" | "unreadValue" | "unreadCaller";

interface DeclarationPlace {
  file: string;
  span: { start: number; end: number };
  // The subclass the method runs on, matched against a summary's receiverClass.
  receiverClass?: { file: string; name: string };
}
```

An effect is what a transition does besides producing a value. Effects come in two layers. [Coarse effects](#coarse-effects) record that something happened, and [`interaction` effects](#interaction-effects) are the typed boundary crossings.

#### `count` and `location`

A transition lists each effect once. `count` says how many sites on that path produced it. A path that validates the same schema thirteen times has one effect with `count: 13`.

`count` is absent when there was only one, and a call written across several lines counts with the same call written on one, since `callee` is the source text with its whitespace collapsed.

`location` is the first and last line of the call or read that produced the effect, numbered the way the transition's `location` is and in the same file. A folded effect keeps the first site's lines.

It's absent on an effect that doesn't come from a line of source, such as a call a test framework makes on the unit's behalf. Two effects that differ only in `location` are the same effect, and `diffSummaries` leaves it out the way it leaves out a transition's own `location`.

#### Listed effects

A transition lists only the effects that can run before its terminal. A write after an early return isn't on that return's transition.

A call written inside the loop the terminal is in stays, since an earlier pass may have run it, and so does a call in a `finally` or `ensure` around the terminal.

`preconditions` on `invocation` and `interaction` are the ancestor conditions gating the effect within its transition. They are absent for a call that always fires. On a read of an environment variable in Python, Ruby and Go they are every condition the read runs under, out to the function or the file, so some of them can also be among the transition's conditions.

#### Coarse effects

`mutation`, `invocation`, `emission` and `stateChange` record that something happened: a call fired, a state variable was set, an event went out. They are there for impact analysis, the kind where you want to say "this change edits a handler that writes `users`, and here is who reads `users`".

#### `invocation` targets

An `invocation` says which summary the call reaches, when suss could tell:

| Field | What it is |
|---|---|
| `summary` | The summary this call reaches, the one whose unit is declared where the type checker resolved `callee`. |
| `possibleSummaries` | The summaries a call may reach when it takes its function out of a table, picks a member by a name it works out at run time, or calls a method of a value that may be any of several types. |
| `receiverTypes` | How many types that value may be. Two or more, and absent for every other call. |
| `startsTask` | `true` when what the call runs is a task beside this unit, as in Go's `go refresh()`. |
| `argsSummary` | The summary each function passed as an argument reaches, keyed by the argument's position. |
| `calleeParameter` | Set when the callee is one of this unit's own parameters, and gives its index among them. |
| `receiverClass` | The file and qualified name of the class the call was sent to: the receiver's class, or the class itself for a class method. |
| `declaredAt`, `argsDeclaredAt`, `possibleDeclaredAt` | The raw declaration places an adapter sets while extracting. |

`summary` is absent when the callee is declared outside the run, when more than one summary describes that unit, or when the callee didn't resolve and the same file doesn't have a summary by that name.

`declaredAt` and `argsDeclaredAt` are the raw declaration places an adapter sets while extracting. Naming turns them into `summary` and `argsSummary` and removes them. You see them only in the extraction cache. `possibleDeclaredAt` is the raw form of `possibleSummaries`, with the same lifecycle as `declaredAt`.

`possibleSummaries` covers a call such as `COMMANDS[name](args)`, Ruby's `send(kind)`, or `account.close()` in TypeScript where `account` is a `Gold | Plain`. One of them runs, and the source doesn't say which. When suss can't read one of the methods, the unit has a gap for it. The call has no `summary`. A call the source narrows to one entry gets `summary` instead.

In Go, `possibleSummaries` also covers `store.Save(item)` when `store` is an interface that several types implement, and `receiverTypes` says how many. Two types can share a method, so the list may be shorter than that number. A Go call that hands a function to a library lists that function in `possibleSummaries` too.

A unit may return or respond before the task of a `startsTask` call has done anything, and an error in the task doesn't become the unit's.

With `calleeParameter` set, a caller that passes a function into that parameter reaches this call through it.

`receiverClass` is set when the adapter settled the receiver on a class the run defines, even when the method comes from a module the class includes or from the library, as `Account.find(id)` does.

Only a test unit's calls have `receiverClass`, and the intent check reads it to decide whether a test reached the class a scenario is about.

#### `containerByConstruction` and `receiverConstructions`

A method that every repository in a project shares can read the table its constructor stored, as `select(self.model)` does. Which table that is depends on which repository the call ran on.

The storage read in that method then has `container: null`, and `containerByConstruction` lists the table each construction gives. It's keyed by where the construction is written as `file:line:column`, such as `"repos/factory.py:215:16": "Tool"`.

A call whose receiver can only have been made at known constructions lists them in `receiverConstructions`, and a call on the method's own `self` has `onOwnReceiver`.

Both appear only on calls into a method that does something different on some construction, either through such a read or through a call on `self` into one that does.

`suss ask`, `suss map` and the MCP server copy the method once for each construction a caller passes, with that construction's table filled in. So the answer to `what does GET /tools reach` includes `Tool`.

The copies are never written to a file, and an answer that lists the method lists it once, with the constructions it covers. Today the Python adapter sets these.

#### `args`

`args` has one entry per positional argument, in the order the call wrote them, and each entry's `kind` says what was passed:

```typescript
type Argument =
  | { kind: "string"; value: string }
  | { kind: "number"; value: number }
  | { kind: "boolean"; value: boolean }
  | { kind: "null" }
  | { kind: "undefined" }
  | { kind: "object"; fields: Record<string, Argument> }
  | { kind: "keywords"; fields: Record<string, Argument> }
  | { kind: "array"; items: Argument[] }
  | { kind: "template"; sourceText: string }
  | { kind: "identifier"; name: string }
  | { kind: "call"; callee: string; args: Argument[] }
  | null;
```

A Python or Ruby call's keyword arguments come last, in one `keywords` entry keyed by the name each is written with, since a keyword fills the parameter of its name, whatever its place in the call.

`send(url, verb: :post)` records `[url, { kind: "keywords", fields: { verb: ... } }]`.

`{ "kind": "null" }` is a caller that wrote `null`, `None` or `nil`. `{ "kind": "undefined" }` is a JavaScript caller that wrote `undefined`, which a parameter default replaces and `null` doesn't.

A JSON `null` entry is an argument the TypeScript adapter couldn't read, such as arithmetic. `[{ "kind": "null" }]` says the caller passed null, and `[null]` says suss doesn't know.

Python and Ruby write an argument they couldn't read as an `identifier` whose `name` is its source text, such as `count + 1`.

#### `interaction` effects

**`interaction` effects** are the typed boundary crossings. Each one includes the `BoundaryBinding` of the resource it reaches, plus a payload discriminated on `class`:

```typescript
type Interaction =
  | { class: "storage-access"; kind: "read" | "write"; fields: string[];
      selector?: string[]; operation?: string;
      relationPath?: string[]; relationKey?: boolean }
  | { class: "service-call"; method?: string; payload?: unknown;
      responseShape?: TypeShape }
  | { class: "message-send"; body?: unknown; routingKey?: string }
  | { class: "message-receive"; body?: unknown; reads?: TypeShape }
  | { class: "unit-invoke"; payload?: unknown }
  | { class: "config-read"; name: string | null; defaulted: boolean;
      default?: string | number | boolean }
  | { class: "metadata-read"; name: string }
  | { class: "schedule"; via: string; hasDelay: boolean;
      callbackRef:
        | { type: "literal" }
        | { type: "identifier"; name: string }
        | { type: "opaque"; reason: string } }
  | { class: "stream-write"; payload: TypeShape | null;
      serialized: "json" | "text" };
```

| Class | What it is | What it pairs against |
|---|---|---|
| `storage-access` | Prisma calls, Drizzle queries, ActiveRecord chains and raw SQL. | A storage provider on `(storageSystem, scope, container, accessPath)`. |
| `service-call` | fetch, axios, a ts-rest client, an Apollo client. | A REST or GraphQL provider. |
| `message-send` | SQS, Kafka and BullMQ producers. | A message-bus consumer on `(messageBus, channel)`. |
| `message-receive` | The fields a consumer pulls out of a message. | It takes its channel from the enclosing summary's binding. |
| `unit-invoke` | Calling a deployed unit by name. | `(deploymentTarget, instanceName)`. |
| `config-read` | A `process.env.X` access or its equivalent. | A runtime-config provider on the variable name plus the code scope. |
| `metadata-read` | A read of something the runtime provides by itself: `__dirname`, `import.meta.url`, `process.cwd`, `process.platform`. | Nothing, because deploy files don't declare these. |
| `schedule` | A callback handed to `setTimeout`, `process.nextTick` or a library hook. | Nothing. |
| `stream-write` | A write to one of the process's own streams: `console.log`, `process.stdout.write`, Python's `print`, Ruby's `puts`. | Nothing. Whoever reads a stream is a person, a shell or a test that a run doesn't declare. |

A `service-call` leaves out `method` when suss couldn't read the method the call sends. Its binding has a null method then too.

A `message-receive` doesn't state a channel, because a handler signature never tells you which channel it's for. The checker reads the channel off the enclosing summary's binding instead.

A `unit-invoke` pairs once the invoking unit's environment resolves a name that only exists at deploy time.

A `metadata-read` goes on the same runtime-config boundary as a config read.

A `schedule` doesn't pair against anything. The enclosing binding uses `function-call` semantics, and the interaction is there for dataflow and for `inspect`. `hasDelay` records only that a delay argument was passed, without its value.

#### `storage-access`

A provider whose `storageSystem` is null, which is a store whose deploy configuration picks its engine from a variable, meets an access on any engine.

`relationPath` is the relation fields the access travelled through from the container in the binding. Only the provider's contract says where a relation points. The pairing pass resolves the path and moves the access to the container it arrives at.

`relationKey` marks an access whose columns come from the contract's own declaration for the last relation in the path, instead of from columns the call spells out. A Prisma `connect` is the usual case.

#### `config-read`

`name` is null when the code works the name out at run time, as a helper reading `process.env[name]` does. Each call to such a helper records a separate read with the name it passes. A read without a name doesn't pair with anything.

When the call is where the name should come from and suss couldn't read it, the effect's `unread` says why:

| `unread` | Example |
|---|---|
| `handedOver` | `pool.submit(setting, "REGION")`, where a library calls the helper |
| `spreadArguments` | `setting(*names)`, with a list suss couldn't read |
| `boundArguments` | a call of `setting.bind(null, "REGION")`, or `setting.call(null, "REGION")` |
| `noCaller` | `setting(name)` in a function that nothing calls |
| `tooManyCallers` | a helper that more calls lead to than suss follows |
| `unreadValue` | `setting(request.query.name)` |

The helper's own read has no name either. When it has an `unread` too, the reads recorded for its callers may not be all of them. Without one, suss didn't come across a call that it had to leave out.

There, `handedOver`, `noCaller` and `tooManyCallers` say what happened to a function that the name comes through. A fourth reason is `unreadCaller`. suss found a call such as `box.setting("REGION")` and couldn't tell what `box` is. In Python and Ruby a helper also gets it when the project uses its name 2,000 times or more, as with `[]` in Ruby, because suss doesn't look at each of those uses.

`defaulted` says the code has a value to use when the variable isn't set. `default` is the value the read falls back to, as the code writes it: `"dev"` for `process.env.STAGE ?? "dev"`, 60 for `ENV.fetch("TIMEOUT", 60)`.

For `os.environ.get("X", "").strip() or "anon"` it's `""`, the read's own fallback, before the code strips it and falls back again. `default` is absent when the fallback doesn't settle to one string, number or boolean.

#### `stream-write`

The binding uses `io` semantics, whose `target` says which stream. `payload` is the shape of what was written. `serialized` says whether the code wrote it through `JSON.stringify`, `json.dumps` or `JSON.generate` first, in which case `payload` is the shape of the value it serialized.

`groupId` is required on this class, and says which call site the write came from. It's the callee and a hash of the rest of the effect, such as `console.warn:3f2a1bc`.

A second site in the unit that writes the same thing gets `console.warn:3f2a1bc#2`. The id never has a line number. Code that moves without changing keeps its ids.

#### Adding an interaction class

Adding a class is an additive IR change. By convention each class goes on a binding of the matching semantics, such as `storage-access` on `storage` and `config-read` on `runtime-config`. The IR doesn't enforce that, but every shipped recognizer follows it. See [Pack patterns](/packs/patterns/calls-and-hooks#recognizers) for the recognizers that emit them.

### `Input`

```typescript
type Input =
  | { type: "parameter"; name: string; position: number;
      role: string | null; field?: string; shape: TypeShape | null;
      default?: ValueRef }
  | { type: "injection"; name: string; mechanism: string; shape: TypeShape | null }
  | { type: "hookReturn"; hook: string; destructuredFields: string[] }
  | { type: "contextValue"; context: string; accessedFields: string[] }
  | { type: "closure"; name: string };
```

An `Input` is one way a value reaches a code unit. An HTTP handler usually has only `parameter` inputs; the rest are mostly for components and hooks.

`role` records what the parameter means to the framework (`"request"`, `"response"`, `"pathParams"`, `"requestBody"`), and `InputMappingPattern` in the pack sets it. When suss can't work out a parameter's role, it writes null and records a gap saying why.

A role often depends on something the reader had to work out first. If the route's path went unread, for instance, there's no way to separate a path parameter from a query parameter.

`default` is what the parameter takes when a caller doesn't pass anything for it, as the source writes it.

A default that settles to a string, a number, a boolean or null is a `literal`. Ruby's `method = :get` is `{ "type": "literal", "value": "get" }`, the way a caller's `:get` argument is written.

A default the program works out when it runs, such as `Time.now` or `{}`, is an `unresolved` that quotes it. A name a destructured parameter binds has the default written beside it. `{ method = "get" } = {}` gives `method` the default `"get"`.

`const [user, setUser] = useUser()` produces a `hookReturn` input with `destructuredFields: ["user", "setUser"]`. The React pack discovers components, hooks and event handlers and fills these in.

### `Gap`

```typescript
interface Gap {
  type: "unhandledCase" | "unreadOutcome" | "unfollowedCall";
  conditions: Predicate[];
  consequence: "frameworkDefault" | "implicitThrow" | "fallthrough" | "unknown";
  description: string;
  callee?: string;
  usedAsValue?: boolean;
  mayRespond?: boolean;
  at?: string;
}
```

A gap is something the summary couldn't account for. The run keeps going, and the gap goes into the output. You can see that a case exists even where suss couldn't work out what happens in it.

| Type | What it means |
|---|---|
| `unhandledCase` | A hole in the code, where the code and its declared contract disagree about a response. |
| `unreadOutcome` | A `return` suss couldn't read. |
| `unfollowedCall` | A call suss couldn't resolve to a function with a body. |

#### `unhandledCase`

`unhandledCase` is about the code. The declared contract lists a response the transitions never produce, or a transition produces a status the contract never declared. The checker turns each one into a `providerContractViolation` at error severity.

#### `unreadOutcome`

`unreadOutcome` is about how suss read the code. A `return` didn't match any of the terminal shapes the pack looks for:

```json
{
  "type": "unreadOutcome",
  "consequence": "unknown",
  "description": "One return in this function doesn't match any of the terminal shapes this pack looks for, so what it produces is not described here"
}
```

The path to that return is still a transition, with the calls, reads and writes on it. In an HTTP handler its status is `unresolved`, and `sourceText` is the returned expression. In any other unit the transition has low confidence.

The handler may well be responding correctly, in a form the pack has no pattern for yet. The checker reports `lowConfidence` at info severity. Add that terminal shape to the pack and the gap goes away.

#### `unfollowedCall`

`unfollowedCall` is the other one about how suss read the code. The walk met a call it couldn't resolve to a function with a body. Whatever runs behind it is missing from this summary and from every effect derived from it. `callee` gives the call as the source writes it:

```json
{
  "type": "unfollowedCall",
  "consequence": "unknown",
  "description": "The call to db.findById lands on a declaration without a body. What runs there is missing from this summary",
  "callee": "db.findById"
}
```

A call into a dependency is unfollowable too, and suss doesn't record a gap for it. The run already describes that as a boundary crossing, and a gap on every `JSON.parse` would bury the stops you can actually do something about.

So a gap for a call in the code always means one whose callee the project itself declares. `suss inspect` prints these under `Could not follow:`.

A route also has one for whatever runs around its handler that suss couldn't read, such as a guard from a package the pack doesn't list:

```json
{
  "type": "unfollowedCall",
  "consequence": "unknown",
  "description": "The middleware requireKey runs before this route's handler and may respond first. suss didn't read it, so any response it sends is missing from this summary",
  "callee": "requireKey"
}
```

- Express and Hono: middleware and error handlers, and what a handler passes its request to.
- NestJS: the same, and the project's own interceptors, exception filters and pipes, which suss doesn't read yet.
- Next.js: `proxy.ts` or `middleware.ts`.

A Ruby file's `module-init` also lists a call that lands in the project from inside a block the file hands to another method as it loads, such as a Rake `task` or a `transaction`, because that method decides whether the block runs.

A block Ruby itself runs before the method returns, such as one passed to `each`, `map`, `times` or `tap`, is read as part of what the file does when it loads, and its calls are followed.

`usedAsValue` is true when every place the unit makes the call uses what it returns: assigns it, compares or tests it, passes it on, or calls a method on it.

Such a call hands a value back. It isn't where the unit sends a response, and the checker still judges a filter or a dependency that makes it as read. The Ruby and Python adapters set it.

`mayRespond` is true when the call is a hook that can respond for the route, such as a Fastify `preHandler` suss couldn't follow, or a call in such a hook. `at` is the file and line of a call written outside the unit, as in `auth.ts:12`. On such a route the checker reports `deadConsumerBranch` for a redirect or an error status at low confidence, because the hook may send it.

#### `consequence`

`consequence` records what happens in the unhandled case:

| Value | What happens |
|---|---|
| `frameworkDefault` | The framework produces something (Express serves a 500 page). |
| `implicitThrow` | An unhandled rejection propagates up. |
| `fallthrough` | Control passes to the next middleware or handler. |
| `unknown` | The extractor couldn't tell. |

## Values and shapes

### `ValueRef`

```typescript
type ValueRef =
  | { type: "input"; inputRef: string; path: string[] }
  | { type: "dependency"; name: string; accessChain: string[] }
  | { type: "derived"; from: ValueRef; derivation: Derivation }
  | { type: "literal"; value: string | number | boolean | null }
  | { type: "state"; name: string }
  | { type: "unresolved"; sourceText: string };

type Derivation =
  | { type: "propertyAccess"; property: string }
  | { type: "methodCall"; method: string; args: string[] }
  | { type: "destructured"; field: string }
  | { type: "awaited" }
  | { type: "indexAccess"; index: string | number };
```

A `ValueRef` points at a value inside a code unit. Each variant records where the value came from, without interpreting it.

| Variant | Where the value came from |
|---|---|
| `input` | A function parameter. `inputRef` is the parameter name and `path` is the property chain from there (`args.params.id` becomes `{ inputRef: "args", path: ["params", "id"] }`). |
| `dependency` | The result of a call. `name` is the callee expression as text (`"db.findById"`), and `accessChain` is any property access before the value is tested. |
| `derived` | A composed reference. `from` is the parent and `derivation` is how this one was produced. |
| `literal` | A constant, usually the right-hand side of a comparison. |
| `state` | A variable the unit reads from a function around it, such as a component's state or a ref, when its value starts at a call or at something the extractor can't resolve. `name` is the variable's name. |
| `unresolved` | The extractor couldn't work out where the value came from. The reference keeps the source text that was tested. |

The `from` and `derivation` pairing is what makes a `ValueRef` a tree: `container.repository.lastCommit` is a `derived` of a `derived` of a `dependency`.

#### Shallow references

The structure is shallow on purpose. Two predicates that both test the result of `db.findById(id).deletedAt` have to be recognizable as the same subject, even though the IR doesn't record anything about what `findById` does.

Shallow references survive a mechanical rename and are cheap to compute. They also mean the same thing in another language: Python's `db.find_by_id(id)` produces an analogous `ValueRef`.

### `TypeShape`

```typescript
type TypeShape =
  | { type: "record"; properties: Record<string, TypeShape>;
      spreads?: Array<{ sourceText: string }>;
      requiredAnyOf?: Array<{ keys: string[] }>;
      readsWithDefault?: Array<{ paths: string[][] }>;
      handedOn?: string[] }
  | { type: "dictionary"; values: TypeShape }
  | { type: "array"; items: TypeShape }
  | { type: "literal"; value: string | number | boolean; raw?: string }
  | { type: "text" }
  | { type: "integer" }
  | { type: "number" }
  | { type: "boolean" }
  | { type: "null"; unstated?: boolean }
  | { type: "undefined" }
  | { type: "union"; variants: TypeShape[] }
  | { type: "ref"; name: string; def?: string; from?: string }
  | { type: "unknown" };
```

A `TypeShape` has enough structure to describe a response body or a return value without reproducing a whole type system. The Python adapter produces these same shapes. Serializing each language's compiler types instead would leave you with shapes that don't compare across languages.

**Record against dictionary.** A `record` is a closed struct with a fixed set of named fields. A `dictionary` is an index signature (`Record<string, T>`), where the key set is open and every access returns a `T`. A comparison has to keep them apart, because a dictionary accepts any key and a record accepts only the ones listed.

**One key of several.** `requiredAnyOf` lists sets of keys of which a value needs at least one. A pydantic request model that accepts a field under its alias or its name has both keys, each optional, and the pair under `requiredAnyOf`. In JSON Schema that's an `anyOf` of `required` lists. In a client's [`expectedInput`](#expectedinput), it lists the fields the client takes the first of. A reader that skips it sees each key as optional.

**`ref` is the escape hatch.** It means the extractor got as far as "this is typed as `User`" and didn't inline the definition.

A name by itself doesn't identify a type. Two modules can each declare a `User`, and every instantiation of one generic reports the generic's name. `Omit<User, "secret">` and `Omit<Order, "total">` are both `Omit`.

`from` says which file declares the type, when the project declares it, and `def` is the key into the summary's `definitions` table, built from what the type actually is. A type the language or a dependency declares has neither.

**An unstated null.** A null variant with `unstated: true` means the source doesn't say whether the value can be null. An OpenAPI 3.0 document can't say it at a field written as a bare `$ref`, and a Swagger 2.0 schema can't say it without the vendor key `x-nullable`. The OpenAPI reader adds `{ type: "null", unstated: true }` in both places.

The checker doesn't treat that variant as a claim. On the declared side it accepts a null, like any null variant. On the actual side it matches whatever the other side declares. The checks on a consumer leave it out of the responses the consumer reads. A reader that drops the field sees a plain `null`, which still allows null.

#### Wire format

`TypeShape` describes values as they cross a serialization boundary: HTTP bodies, messages on a queue, return values a caller reads. It doesn't model the source language's in-memory types. Four things follow from that.

**Numeric precision.** JavaScript's `number` is an IEEE 754 double. Integers past `Number.MAX_SAFE_INTEGER`, high-precision decimals, hex and scientific notation, and underscore separators all lose information through it.

A numeric `literal` keeps the exact source text in `raw` for a consumer that needs the precision. Strings and booleans round-trip and have no `raw`.

**Types without a wire form.** `BigInt`, `Date`, `Map`, `Set`, `Buffer`, a regex: none of these has a canonical JSON representation. The extractor records them as a `ref` with the declared name. What goes on the wire is up to the producer and consumer: a `Date` may be an ISO string from `toJSON`, an epoch number, or absent.

**`undefined`.** It's modelled for source fidelity, for optional fields and explicit `undefined` returns, and JSON omits it. A record with `email: undefined` serializes to a body where `email` is absent. A contract checker should treat `{ value: T | undefined }` and `{ value?: T }` as the same thing at the wire boundary.

**Codecs are out of scope for v0.** The IR describes what data flows, without recording which codec produced it. All it can tell you is that a `Date`-shaped thing was referenced.

A future direction is an explicit serde variant such as `{ type: "serialized"; wire: TypeShape; reconstructs: TypeShape }`, which would let a checker ask whether a producer writing an ISO string satisfies a consumer expecting a `Date`.

Until then the two sides agree on a codec out of band and the IR treats a `ref` as opaque past the name.

### `ConfidenceInfo`

```typescript
interface ConfidenceInfo {
  source: "inferred_static" | "inferred_ai" | "declared" | "derived";
  level: "high" | "medium" | "low";
  reason?: string;           // why the level is below high
  corroboration?: Corroboration;
}

interface Corroboration {
  outcome: "observed" | "refuted" | "untested";
  runs: number;
  counterexample?: unknown;  // present when refuted
  reason?: string;           // present when untested
}
```

`ConfidenceInfo` records how much of the behavior suss read, and where the claim came from.

| `source` | Where the claim came from |
|---|---|
| `inferred_static` | Structural analysis of the source, which is the common case. |
| `inferred_ai` | Reserved for LLM-assisted labels on opaque predicates. suss doesn't write it today. |
| `declared` | A summary someone wrote by hand, such as a stub for a dependency suss can't read. |
| `derived` | The behavior a contract source states, such as an OpenAPI document's responses, a GraphQL schema's fields, an AppSync resolver, an API Gateway route or a Storybook story. |

The contract readers for Prisma, Terraform, wrangler and GraphQL operation documents write `declared` too, and so does the CloudFormation reader for the tables, queues, environment and load balancer routing a template declares.

#### Level

A return the pack couldn't read sets the level to `low` by itself, and suss applies that rule before any other. A function whose returns all went unread has no conditions either, and counting zero opaque predicates out of zero would otherwise come out `high`.

Where every return was read, the level is the share of predicates that came out opaque: `0` gives `high`, under half gives `medium`, and half or more gives `low`. A condition the framework tests before the unit runs, such as request validation, isn't counted.

A level below `high` has a `reason`, such as ``suss could not read 1 of the 3 conditions it tests, such as `complex()` ``.

The checker doesn't change a finding's severity because of confidence. A finding that rests on something suss didn't read is marked [low confidence](/reference/findings#confidence) with the reason, and `check --confidence high` leaves those out. A high-confidence mismatch is almost certainly a bug your users will hit. Look at a low-confidence one before you break the build over it.

#### `corroboration`

`corroboration` is what came of running the code with `suss corroborate`. Inputs satisfying the claim's own conditions are generated and run through the function, and the observation lands in one of three outcomes:

| `outcome` | What happened |
|---|---|
| `observed` | It agreed every time. |
| `refuted` | It disagreed at least once, with the input that disagreed. |
| `untested` | It never produced a verdict, with the reason. |

Corroboration adds evidence to a derivation and never rewrites the derived claim.

## Findings

### `Finding`

```typescript
interface Finding {
  kind: FindingKind;
  boundary: BoundaryBinding;
  provider: FindingSide;
  consumer: FindingSide;
  description: string;
  severity: "error" | "warning" | "info";
  aspect?: BoundaryAspect;
  sources?: string[];
  suppressed?: FindingSuppression;
}

interface FindingSide {
  summary: string;         // "src/handlers/users.ts::getUser"
  transitionId?: string;   // set when the finding is about one branch
  transitionIds?: string[]; // set when several branches give one finding; transitionId is the first
  field?: string;          // the field the finding is about, as this side's code spells it
  onlyWhen?: string;       // the condition the filter or middleware behind the cited outcome is registered under
  location: SourceLocation;
}

interface FindingSuppression {
  reason: string;
  effect: "mark" | "downgrade" | "hide";
  originalSeverity?: "error" | "warning" | "info";
}

type BoundaryAspect =
  | "read" | "write" | "send" | "receive" | "construct" | "selector";
```

A `Finding` is what the pairwise checker emits. The [findings catalog](/reference/findings) lists every `kind` with its severity, when it fires and what to do about it; `FindingKindSchema` in `packages/behavioral-ir/src/schemas.ts` is the authoritative enumeration.

| Field | What it is |
|---|---|
| `provider`, `consumer` | Both sides, always named. |
| `aspect` | Which side of a field the finding concerns. Absent where the aspect is irrelevant or spans several. |
| `sources` | Set when the dedupe pass collapses identical findings from several providers. |
| `suppressed` | Set when a `.sussignore` rule matched. See [Accept a finding](/guides/accept-a-finding). |

Even when only the provider is at fault, as with `providerContractViolation`, the finding still points at a consumer summary, often the same one, used as the pairing anchor. Tooling can then attribute every finding to a pairing.

For `aspect`, `send` and `receive` are a payload's two directions, `construct` is a scenario setting an input, and `selector` is a query's `where` clause.

Each entry of `sources` matches a `FindingSide.summary`. A tool can list every contributor without re-running the checker.

| Suppression `effect` | What it does |
|---|---|
| `mark` | Keeps the finding visible and drops it from the exit code. |
| `downgrade` | Drops the severity one level and still counts it. |
| `hide` | Keeps it out of both, and it survives only in the JSON. |

Findings live in `@suss/behavioral-ir`, because diff viewers, aggregation layers and other downstream tools read findings the same way they read summaries, and they shouldn't have to depend on `@suss/checker` to do it.

Severity drives the exit code. `suss check` exits non-zero when any `error` finding is present; `--fail-on warning` or `--fail-on info` raises the gate. See [Exit codes](/reference/cli/exit-codes).

### `RunFinding`

```typescript
interface RunFinding {
  kind:
    | "nothingPaired"
    | "unreadableInput"
    | "mostlyUnpaired"
    | "packNeedsConfig"
    | "packPathMissing"
    | "tsconfigPartlyRead"
    | "noPackMatched"
    | "notCovered"
    | "readFailed"
    | "contractUnpaired";
  severity: "error" | "warning" | "info";
  description: string;
  remedy: string;
}
```

A `RunFinding` reports a problem with the run itself. A boundary finding points at two sides that disagree. A run finding has no two sides to point at. These go in a separate list under `run`, each with a `remedy` telling you what to do next.

### `SummaryDiff`

```typescript
interface SummaryDiff {
  addedTransitions: Transition[];
  removedTransitions: Transition[];
  changedTransitions: Array<{ before: Transition; after: Transition }>;
}
```

`diffSummaries` returns one of these for each unit. A transition counts as changed when its `id` survives and its content moved. Transition ids leave source offsets out for that reason.

## The adapter interface

### `RawCodeStructure`

An adapter reads source and produces this; the extractor turns it into a `BehavioralSummary`. It's defined in `@suss/extractor`, because it's a boundary inside the pipeline and it changes more often than the published output does.

```typescript
interface RawCodeStructure {
  identity: {
    name: string; nameKind?: "binding" | "label"; kind: CodeUnitKind;
    file: string; range: { start: number; end: number };
    span?: { start: number; end: number };
    exportName: string | null; exportPath: string[] | null;
  };
  boundaryBinding: BoundaryBinding | null;
  parameters: RawParameter[];
  branches: RawBranch[];
  dependencyCalls: RawDependencyCall[];
  declaredContract: RawDeclaredContract | null;
  // plus optional fields an adapter fills in where it can: the wrappers
  // registered around the unit, a GraphQL document as written, the body
  // accessors a client reads through, and the readings it passed along
  // uncollapsed. `packages/extractor/src/index.ts` has them all.
}

interface RawBranch {
  conditions: RawCondition[];
  terminal: RawTerminal;
  effects: RawEffect[];
  location: { start: number; end: number };
  isDefault: boolean;
  expectedInput?: TypeShape | null;
}
```

Every field is plain JSON, without AST nodes or compiler types in it. Three things follow from that split.

1. **The extractor can be tested without a compiler.** Hand-written `RawCodeStructure` values drive its whole test suite in milliseconds.
2. **The hard parts happen in one place.** The extractor does the opaque wrapping, gap detection, confidence and the final summary structure. Adapters don't reimplement any of it.
3. **Adding a language is adding an adapter.** The Python adapter produces the same structure, and the extractor doesn't depend on which compiler filled it in.

[The extraction algorithm](https://github.com/nimbuscloud-ai/suss/blob/main/design/docs-internal/extraction-algorithm.md) describes how the TypeScript adapter produces one from source files.
