---
title: Boundary semantics
description: The transport, semantics and recognition layers of a boundary binding, and the eleven kinds of boundary that ship today.
---

# Boundary semantics

Every boundary suss records is a `BoundaryBinding`, and the binding keeps the three layers of a boundary as separate fields:

```json
{
  "transport": "http",
  "semantics": {
    "name": "rest",
    "method": "GET",
    "path": "/users/{id}"
  },
  "recognition": "express"
}
```

| Layer | Field | What it says |
|---|---|---|
| Transport | `transport` | what bytes travel on the wire |
| Semantics | `semantics` | what the two sides mean by the exchange, which is what the checker pairs and compares on |
| Recognition | `recognition` | which pack read it, and so how one library expresses that exchange in source code |

Eleven semantics variants ship today, each as its own module under `packages/ir-core/src/semantics/`:

| Variant | What it covers | The two sides pair on |
|---|---|---|
| [`rest`](#rest) | an HTTP route and the calls to it | the method and the normalized path |
| [`function-call`](#function-call) | a component, an exported function or a package export | the package and export path, or the module and export name |
| [`graphql-resolver`](#graphql-resolver-and-graphql-operation) | the resolver for one field | the parent type and the field |
| [`graphql-operation`](#graphql-resolver-and-graphql-operation) | a client's query, mutation or subscription | its own pass, which walks the selection set |
| [`runtime-config`](#runtime-config) | the env vars of a deployable unit | the deployment target and the instance name, in its own pass |
| [`storage`](#storage) | a table, a bucket, a collection or an index | the system, scope, container and access path, in its own pass |
| [`message-bus`](#message-bus) | a queue, a topic or a subject | the bus and the channel |
| [`metric`](#metric) | a named series of measurements | the metric system and its type string |
| [`io`](#io) | standard output or standard error | nothing, because only the writing side is ever in a run |
| [`unit-invocation`](#unit-invocation) | a deployed unit that something calls by name | the platform and the unit's name |
| [`rpc`](#rpc) | a gRPC method | the service and the method, though no pass pairs it yet |

To find out whether a protocol already works, see [What's shipped vs what's deferred](#what-s-shipped-vs-what-s-deferred). The sections before it describe the model those eleven variants share.

## The three layers

A boundary in suss is three things at once, which the IR stores as sibling fields on `BoundaryBinding`.

### Transport

Transport is what bytes travel on the wire:

- HTTP / HTTPS
- TCP, AMQP, Kafka's own framing
- In-process function call
- AWS SDK over HTTPS (to an AWS service API)

Transport matters for tooling concerns such as authentication, retries, transport-level errors, TLS and timeouts. It does not affect whether the provider's contract matches what the consumer reads, so cross-boundary checking mostly ignores it.

### Semantics

Semantics is what the two sides mean by the exchange. Cross-boundary checking depends on this layer. Each kind of exchange tells its cases apart in its own way, and pairs on its own key:

| Semantics | Cases are told apart by | Payload | Pairing key |
|---|---|---|---|
| REST resource | the HTTP status code | the response body, typically JSON | `(method, normalizedPath)` |
| GraphQL operation | `errors.length === 0`, plus per-field nulls in `data` | the structured `data` object | `(typeName, fieldName)` for a resolver. `pairGraphqlOperations` maps an operation to its resolvers. |
| Lambda direct invoke | `FunctionError === undefined` vs `"Handled"` vs `"Unhandled"` | `Payload` | `FunctionName` |
| Kafka consume | the topic and the message headers | `value` plus headers | the topic |
| Queue job (SQS, BullMQ, …) | the job type | the job arguments | the queue name and the job name |
| In-process function call | the thrown exception type, or a normal return | the return value | |
| gRPC method | the gRPC status, which has its own code space and is not an HTTP status | the reply message | `package.Service/Method`, with case and underscores folded |
| React component and the DOM | the unit kind | the tree or the effect it produces | `(component identity, unit kind, unit name?)` |

The HTTP layer is invisible to an `aws-sdk` consumer of a Lambda.

One React component source produces several code units that share a component identity:

- The render body. Its inputs are props, state and context, and its output is the JSX tree.
- One unit per event handler. Its inputs are the synthetic event and the state it closes over, and its outputs are state changes and calls to callback props.
- One unit per `useEffect` body. Its input is the dependency array, and its outputs are side effects and an optional cleanup.

The multi-unit framing comes from a design record, [the React roadmap](https://github.com/nimbuscloud-ai/suss/blob/main/design/roadmap-react.md), which plans work still to come.

One transport can serve many semantics. REST, GraphQL and Lambda all travel over HTTPS but describe entirely different kinds of boundary. It works the other way too: one semantics can travel over several transports, since an SQS queue and a Kafka topic are both message-queue semantics with different transports.

### Recognition

Recognition is how a particular library expresses a given semantics in source code. A pack describes it. Its patterns and its `@suss/recognize` declarations say which calls are the library's. `responseSemantics`, or the `.response(...)` of a request declaration, says what a caller reads off what comes back.

| Semantics | Library | What its recognition reads |
|---|---|---|
| REST | axios | the response through `.data`, and the status through `.status` |
| REST | fetch | `.body` / `.json()` / `.status` |
| REST | ts-rest | the `.body` of its typed result |
| GraphQL | urql | `{ data, error }` |
| GraphQL | Apollo client | `{ data, error, loading }` |
| Lambda invoke | `@aws-sdk/client-lambda` | `{ StatusCode, FunctionError, Payload, LogResult, ExecutedVersion }` |

axios, fetch and ts-rest are all REST packs with different recognition rules. A raw fetch wrapper around a GraphQL endpoint exposes the same structure a REST call does, and needs a different recognition strategy. A direct call through `lambda.invoke().promise()` (v2 SDK) returns something different from the v3 client.

Each pack has its own recognition rules. Semantics says what the pack is describing in the end, whatever those rules look like.

## Shipped shape

`@suss/ir-core` defines `BoundaryBinding` in `packages/ir-core/src/schemas.ts`, and `@suss/behavioral-ir` exports it. As a type it reads:

```ts
interface BoundaryBinding {
  /** Wire protocol (http, grpc, tcp, amqp, in-process, aws-https, …). */
  transport: string;

  /**
   * What the participants think they're doing. The checker dispatches
   * on the discriminator (`semantics.name`).
   */
  semantics: Semantics; // discriminated union, see below

  /** Pack-level recognition identity ("axios", "ts-rest", "openapi", …). */
  recognition: string;
}
```

`Semantics` is a discriminated union of eleven variants today:

```ts
type Semantics =
  | { name: "rest"; method: string | null; path: string | null; declaredResponses?: number[]; host?: string; optionalFormat?: boolean }
  | { name: "function-call"; module?: string; exportName?: string; package?: string; exportPath?: string[] }
  | { name: "graphql-resolver"; typeName: string | null; fieldName: string }
  | { name: "graphql-operation"; operationType: "query" | "mutation" | "subscription"; operationName?: string }
  | { name: "runtime-config"; deploymentTarget?: "lambda" | "ecs-task" | "container" | "k8s-deployment" | "worker"; instanceName?: string }
  | { name: "storage"; storageSystem: string | null; scope: string; container: string | null; accessPath: string | null }
  | { name: "message-bus"; messageBus: "aws_sqs" | "aws.sns" | "s3" | "eventbridge" | "aws_kinesis" | "aws_firehose" | "gcp_pubsub" | "bullmq" | "activejob" | "sidekiq" | "celery" | "kafka" | "nats" | "cloudflare-queues" | "cloudflare-cron" | "cloudflare-tail"; channel: string | null }
  | { name: "metric"; metricSystem: string; metricType: string | null }
  | { name: "unit-invocation"; deploymentTarget: "lambda" | "ecs-task" | "container" | "k8s-deployment" | "worker"; instanceName: string | null }
  | { name: "io"; target: string | null }
  | { name: "rpc"; package: string | null; service: string | null; method: string | null };
```

### When the source never states a name

An identity field is null when the source never states it. A queue URL that comes from a variable is the common case:

```json
{ "name": "message-bus", "messageBus": "aws_sqs", "channel": null }
```

The send is recorded, and it pairs with nothing. The empty string is invalid in these fields, and the builders throw on it. REST's method also allows `"*"`, which means the handler responds to every method.

## Semantics in use today

### `rest`

`rest` is the case most of the dispatch is built around. Pairing, provider coverage, consumer satisfaction, body compatibility and semantic bridging all read `semantics.name === "rest"` and narrow to `method` + `path`.

A null method or path means the source never stated one. `boundaryKey` returns `null` for these, which keeps them out of automatic pairing. A `"*"` method groups by path and pairs with whatever method each consumer uses.

A client that writes out an absolute URL keeps the host in `host`. A host that can be the project's own, such as `localhost:3000` or a container's service name, is dropped before pairing.

Any other host stays in the pairing key, so a call to another company's API never meets the project's routes, a catch-all included. A client whose host or base URL suss could not read still pairs on its path, but never with a catch-all route such as `/{url+}`.

When a call meets several routes, the route that spells out more of the segments the call spells out wins.

A route that spells out a word where the call has a hole, such as `/follows/bulk_show` for a call to `/follows/{id}`, meets the call only if the id is that word. So it does not pair at all.

### `function-call`

`function-call` handles in-process units, such as React components, bare function exports and Storybook contract components, that don't take part in REST pairing. It has two separate identity slots, because library consumers and callers inside the same repo look each other up through different keys:

| Slot | What it contains | Who sets it | Key |
|---|---|---|---|
| `module` / `exportName` | a module inside the repo, and a named export within it. The module is either one `suss.json` lists, such as `billing`, or a module path, such as the file a server action is written in. | packs that pair inside a single repo | `fn:<module>::<exportName>` |
| `package` / `exportPath` | a package name (`"@suss/behavioral-ir"`) and the path to the export within the package | the `packageExports` discovery variant | `fn:<package>::<exportPath>` |

The checker pairs package exports on the package key. A unit inside the repo that gives its module and its export name, such as a server action or a public export of a module `suss.json` lists, pairs on the module key.

Components and plain handlers give neither, so they have no key and pair through call edges instead.

A React component found in the repo and the same component imported from a shipped package are different bindings. Treating them as one would lose track of where each came from.

### `graphql-resolver` and `graphql-operation`

Both ship. Resolver-level pairing keys on `gql:${typeName}.${fieldName}`.

Operation-to-resolver pairing runs through `pairGraphqlOperations` (in `packages/checker/src/pairing/`). It walks the operation's selection set and pairs root selections against the matching `graphql-resolver` provider.

`checkGraphqlContractAgreement` then compares `metadata.graphql.declaredContract` across the sources that declare it. It checks that the return types are compatible and that the argument sets agree.

### `runtime-config`

`runtime-config` treats the env-var channel of a deployable unit as a boundary. Env var names are fields on that channel's contract, the same way response body fields are fields on a REST endpoint's contract.

It pairs on `(deploymentTarget, instanceName)`. The env var list is in `metadata.runtimeContract.envVars`, and `metadata.codeScope` says which source files run inside the channel.

### `storage`

`storage` covers every store. A Postgres table declared through Prisma, Drizzle, TypeORM or raw DDL is one, and so are a DynamoDB table, a bucket and an index.

The container is the table, bucket or collection. `accessPath` is a secondary way in, such as a global secondary index or an alias, or null for the container's own primary key. It pairs on `(storageSystem, scope, container, accessPath)`.

`storageSystem` is null on a store whose deploy configuration picks its engine from a variable, and a null there meets an access on any engine.

What a store declares an item has are fields on the container's contract. Field-level access checks compare what the code reads and writes against `metadata.storageContract.fields`.

Whether a field the code touches can be called unknown depends on what the provider declares in `metadata.storageContract.fieldSet`, whatever the store is called:

| `fieldSet` | Declared by | Can produce `boundaryFieldUnknown` |
|---|---|---|
| `"exhaustive"` | a SQL schema that declares every column | yes |
| `"partial"` | a store that declares its keys and lets the rest vary | no |
| `"none"` | a blob | no |

`metadata.storageContract.identifies` says what picks one item out of the container. It is either the key fields, in the order the store keys on them, or a convention the key follows.

Two declared stores on the same key are two declarations of one table, and they are compared with each other column by column. Each field's `column` is the name the database stores it under when that differs from `name`. `type`, `nullable`, `primary`, `default` and `foreignKey` are what is compared.

`origin` says whether a declaration is a dump of the database or a schema with its own migrations, which decides the side that speaks for the database.

### `message-bus`

`message-bus` covers SQS, SNS, S3, EventBridge, Kinesis, Firehose, Google Pub/Sub, Kafka, NATS and the Cloudflare queue, cron and tail triggers, and the job queues of BullMQ, ActiveJob, Sidekiq and Celery.

Producer-side `interaction(class: "message-send")` effects pair against it. Consumer-side handlers get the same binding from the deployment-manifest contract source, such as CFN event-source mappings. It pairs on `(messageBus, channel)`.

A send whose queue the code works out at runtime has a null channel. A receive effect always has one, because the event-source mapping states which queue the handler drains, and the checker joins the two by code scope.

### `metric`

`metric` is a named series of measurements. One side declares it, and another side reads it back by the type string the monitoring system gives it. Neither side can see the other's declaration, so the type string is the whole identity. It pairs on `(metricSystem, metricType)`.

Whether a measurement is one number or a histogram is something only the declaring side can state. So it goes on that summary's metadata, the way a storage contract's field list does.

### `io`

`io` is one of the process's own streams, standard output or standard error. Only the side that writes is ever in a run, since whoever reads the stream is a person, a shell or a test, so nothing pairs with it.

It is keyed `io:stdout` anyway, so a question, an intent document and a review diff all spell the stream the same way. A write to a stream the reader could not settle has a null target and no key.

### `unit-invocation`

`unit-invocation` is a deployed unit something else calls by name: a Lambda another Lambda invokes, a Cloud Function, a state machine. Its identity is the platform plus the name the platform knows the unit by.

That is exactly a `DeployableUnit`, so the two fields come from `DeployableUnitSchema`, and a unit's config channel and its invoke channel key the same way. It pairs on `(deploymentTarget, instanceName)`, spelled `unit:lambda ReportBuilder`.

An ARN is one way of spelling that name. It has an account and a region in it, so a dev ARN and a prod ARN refer to one function.

`resourceNameIn` reduces one to the name where the effect is recorded, so the two sides compare the part both can know.

A name that only exists at deploy time reaches the code as an env var. `deployedRefs` collapses that chain against the invoking unit's own environment, the same way a queue URL is collapsed.

Every reader of a boundary name takes that step through `groundBinding`, so the pairing pass, a drafted intent document and the intent checker all arrive at one name. See [grounding a deploy-time name](#grounding-a-deploy-time-name).

### `rpc`

`rpc` is a remote procedure call: a gRPC method, or the same method reached over Connect, gRPC-Web or Twirp. The method's full name, `package.Service/Method`, is the path a gRPC call is sent to. A server, a client and the `.proto` that declares the method all bind to it.

The three parts are separate fields, because code usually says the service and the method and only sometimes the package. A part the code does not say is null.

The binding's transport says which wire the library speaks: `grpc`, `connect`, `grpc-web` or `twirp`. It stays out of the key, since a Connect client and a grpc-go server agree on the method whichever wire each one speaks.

Each library respells the method:

| Written by | Spelling |
|---|---|
| a `.proto` | `AddItem` |
| grpc-js and Connect | `addItem` |
| Ruby | `add_item` |
| Python | `AddItem` |

The key folds case and underscores in every part, `rpc:shop.v1.cartservice/additem`, so all of those are one boundary. The label keeps the spelling the source wrote, `rpc:shop.v1.CartService/AddItem`.

Two methods of one service that differ only in case or underscores cannot both be generated in most languages, so the fold never merges two methods a project can write.

A suppression rule is folded the same way, so a rule written the way the label prints matches whichever spelling the code used.

An rpc boundary has no pairing key, so the generic keyed pass leaves it alone. A client that never says its package still has to meet the method a `.proto` declares in a package, and a bucket by the full key would keep the two apart.

`rpcNamesMeet` in `@suss/ir-core` says whether two spellings refer to one method. The service and the method have to fold to the same words, and the packages have to agree, where a null package agrees with any.

`suss ask` picks out a method written in full with the same test. So `rpc:shop.v1.CartService/AddItem` picks out a client that never says `shop.v1`, and `rpc:CartService/AddItem` picks out the method in every package that declares it.

A failure reaches a gRPC client as an error with a status code from gRPC's own code space, never as a reply with an HTTP status. So none of the REST checks run on an rpc pair, and a handler's failure stays a `throw` in its summary.

## Pack helpers

`@suss/behavioral-ir` exports thirteen builder helpers, so packs don't hand-roll the three-layer structure themselves:

```ts
restBinding({ transport, method /* string | null */, path /* string | null */, recognition, declaredResponses?, host?, optionalFormat? })
functionCallBinding({ transport, recognition, module?, exportName?, package?, exportPath? })
packageExportBinding({ recognition, packageName, exportPath, transport? })
moduleExportBinding({ recognition, module, exportName })
graphqlResolverBinding({ transport, recognition, typeName /* string | null */, fieldName })
graphqlOperationBinding({ transport, recognition, operationType, operationName? })
runtimeConfigBinding({ recognition, deploymentTarget?, instanceName? })
storageBinding({ recognition, storageSystem /* string | null */, scope, container /* string | null */, accessPath?, transport? })
messageBusBinding({ recognition, messageBus, channel /* string | null */ })
metricBinding({ recognition, metricSystem, metricType /* string | null */ })
unitInvocationBinding({ recognition, deploymentTarget, instanceName /* string | null */ })
ioBinding({ recognition, target /* string | null */ })
rpcBinding({ transport, recognition, package /* string | null */, service /* string | null */, method /* string | null */ })
```

The builders throw on an empty string in an identity field. Write null when the source does not state a value.

`packageExportBinding` is a thin wrapper over `functionCallBinding` that makes call sites declarative. It defaults `transport` to `"in-process"`. `moduleExportBinding` wraps it the same way for a public export of a module `suss.json` lists, and its transport is always `"in-process"`.

## Where the words come from

A summary says what a unit can reach, and a trace says what it did reach. Neither static analysis nor observability compares the two today, and comparing them needs both sides to spell a boundary the same way.

So wherever OpenTelemetry's semantic conventions have a word for something in a binding, suss uses their word, and the rest of the vocabulary is suss's own. suss does not emit traces. A span is still a record of one execution, and a summary is still a statement about a unit.

### Values suss borrows

| suss field | values | OpenTelemetry attribute |
| --- | --- | --- |
| `storage.storageSystem` | `postgresql`, `mysql`, `sqlite`, `redis`, `aws.dynamodb` | `db.system.name` |
| `storage.scope` | the database, schema, or keyspace | `db.namespace` |
| `storage.container` | the table, bucket, or collection | `db.collection.name` |
| `message-bus.messageBus` | `aws_sqs`, `aws.sns`, `kafka` | `messaging.system` |
| `message-bus.channel` | the queue, topic, or subject | `messaging.destination.name` |
| `rest.method` | `GET`, `POST`, … | `http.request.method` |
| `rest.path` | `/users/{id}` | `http.route` |
| `graphql-operation.operationType` | `query`, `mutation`, `subscription` | `graphql.operation.type` |
| `graphql-operation.operationName` | the document's name | `graphql.operation.name` |

`aws_sqs` has an underscore and `aws.sns` has a dot because that is how the conventions spell them, one predating the other.

### Names from before the conventions

Summaries written before this used `postgres`, `dynamodb`, `sqs` and `sns`. They read back with the new names through the normalizer in `@suss/behavioral-ir`, which brought the format to schema version 5. The metric words followed at version 6.

Pack config takes the new name too. A project that passed `{ "storageSystem": "postgres" }` to the sqlalchemy, activerecord, prisma or drizzle pack now writes `postgresql`.

The CLI parses a pack config against the pack's own declaration, so the old spelling stops the run with a sentence telling you to change it.

### Field names suss keeps

An attribute name is a flat namespaced key (`db.system.name`), and an identity field is a member of a union that `semantics.name` already namespaces. Renaming the fields would leave a consumer working out the prefix anyway.

So the fields keep their names, and each protocol module declares which attribute each field goes under:

```ts
semconv: {
  storageSystem: { name: "db.system.name" },
  scope: { name: "db.namespace", placeholderValues: ["default"] },
  container: { name: "db.collection.name" },
},
```

`semconvAttributes(binding)` reads a binding through those declarations:

```ts
semconvAttributes(binding);
// { "db.system.name": "postgresql", "db.namespace": "orders",
//   "db.collection.name": "users" }
```

A field is in that projection only when suss's value is the value a span gets. So a consumer joining a summary against a trace compares strings and keeps no table of its own.

### What stays out of the projection

Three kinds of field stay out of the projection, and every protocol module says which case it is in:

| Why it stays out | Example |
|---|---|
| The conventions never named it. | A secondary index (`storage.accessPath`) is one. A `graphql-resolver` is another: the conventions describe the operation a client sent, not the resolver the server ran for one field of it. |
| suss supplied the value because no source stated one. | `storage.scope` is `"default"` when nothing said which database, and `rest.method` is `"*"` for a route that responds to every method. A span says neither, so emitting them would produce nothing but mismatches. |
| The same thing under a different string. | `service.name` and `cloud.resource_id` both point at the deployable that a `runtime-config` boundary belongs to, but `instanceName` is the deployment template's logical id, which is neither of those strings. |

An rpc method stays out for a fourth reason. OpenTelemetry writes the package, the service and the method together in `rpc.method`, and the projection takes one field to one attribute. So a reader joining a summary against a trace joins the three parts itself.

### Protocols the conventions do not cover

Whole protocols are suss's own as well. A `function-call` boundary is a call that never leaves the process, and a `metric` has a system and a type string the conventions never covered.

A metric's measurement words in its contract metadata do come from OpenTelemetry, though from the metrics data model rather than an attribute registry. `histogram` is a bucketed measurement, and `gauge`, `delta` and `cumulative` say what one measurement covers.

The conventions also miss several stores and buses: `s3`, `gcs`, `r2`, `d1` and `cloudflare-kv` on one side, and `eventbridge`, `bullmq`, `nats` and the Cloudflare triggers on the other. `transport` is a suss axis too, since a span does not report the wire behind an AWS SDK call.

A boundary that nothing crosses at run time never gets a span, so no convention outside suss has had to give it a name, and suss reads plenty of those. When you add a protocol, fill in its `semconv`, even when it is empty. The compiler requires it.

## Dispatching on semantics

Each protocol is one module under `@suss/ir-core`'s `semantics/` directory, which defines its schema and its `BoundaryBehavior` together. The registry composes the modules into the `Semantics` union and the runtime lookup. Each behavior defines three things:

| Behavior | What it gives | Example |
|---|---|---|
| `identityKey` | the name a reader sees and a suppression targets, or null when the source never stated one | `"GET /users/{id}"`, `"* /api/users"`, `"bus:aws_sqs order.placed"` |
| `pairingKey` | the bucket that pairing groups by, which contains what both sides always know | A REST bucket contains the path alone, so `GET /users` and `* /users` both land in `rest /users`. |
| `sidesAgree` | a check on the part the bucket left out | `GET` agrees with `GET` and with `"*"`. `default#order.placed` agrees with `order.placed` and disagrees with `staging#order.placed`. |

`boundaryKey`, `pairingKey` and `semanticsAgree` in `packages/ir-core/src/boundaryKey.ts` are thin lookups over the registry. Adding a protocol means adding one module and one line in each registry list, and a compile-time check fails when the two lists differ.

The definitions ship with ir-core rather than with packs, because a published summary has to mean the same thing to a reader who never installed the pack that wrote it.

The passes that pair through their own machinery still do so. `pairGraphqlOperations` walks selection sets, and the per-domain checker modules (`message-bus/`, `runtime-config/`, `storage/`) filter by `semantics.name`.

`identityKey` returns null for the `runtime-config` and `storage` variants, and `message-bus` keys and pairs through the generic pass as well. `rpc` has an identity key and no pairing key, so the generic pass never buckets it.

### Grounding a deploy-time name

A queue URL, a function name and a table name only exist once a stack is deployed. So the source reaches them through a variable, and the template says what that variable is. Two more behaviors cover that:

| Behavior | What it gives |
|---|---|
| `nameReference` | where to look up this boundary's name, or null when the source stated a name outright |
| `groundName` | the same boundary with the deployment's values filled in |

What `groundName` fills in depends on the variant:

| Variant | What `groundName` does |
|---|---|
| `rest` | puts a base URL back into the front of a path, and drops a host that can be the project's own |
| `unit-invocation` | swaps the callee for the resource the template points the variable at |
| `storage` | swaps the container for the string the deployment sets it to |

`groundBinding` in `packages/ir-core/src/boundaryKey.ts` is the lookup, and `deploymentOf` in `@suss/behavioral-ir` supplies the values. Everything that reads a boundary name for a person to see goes through the pair: the pairing pass, `suss infer intent` when it writes a document, and `checkIntentAgreement` when it reads one back.

If only one of them took that step, the drafter would write a name the checker then disagreed with.

A run with no template in it resolves nothing, and neither does a run where two deployments of the same code set a variable differently. Both leave the boundary spelled the way the source spells it, and a document drafted from that run spells it the same way.

### Metadata namespaced by semantics

Two sets of keys are already namespaced this way: `metadata.http.{declaredContract, bodyAccessors, statusAccessors}` for REST, and `metadata.graphql.{declaredContract, schemaSdl}` for GraphQL. The same naming convention applies across all semantics:

| Namespace | What it contains |
|---|---|
| `metadata.http.*` | keys scoped to REST |
| `metadata.graphql.*` | keys scoped to GraphQL |
| `metadata.sourceDocument.label` | which document a summary was read out of, so summaries from one document can find each other. The GraphQL schema goes on the summary standing for the schema document, and its resolvers reach it through the shared label. |
| `metadata.runtimeContract.*` | runtime-config env var lists |
| `metadata.storageContract.*` | the field declarations for a storage container, and whether they are the complete set |
| `metadata.rpc.*` | what an rpc key leaves out: a method's streaming kind, the request and reply messages a `.proto` declares, each message's field numbers, how the library spells a field, and which registration a handler came from |

Keys outside those namespaces are semantics-neutral, such as `metadata.derivedFromWrapper` from the wrapper-expansion post-pass. `metadata.codeScope` is semantics-neutral too. It says which source files a boundary covers, for any boundary whose provider and consumer need pairing that takes scope into account.

### Future semantics variants

One variant is still to come: `{ name: "kafka-message"; topic: string }` for Kafka topics beyond the `message-bus` variants already covered by SQS, BullMQ and NATS.

A `lambda-invoke` variant was planned here, and `unit-invocation` shipped in its place. Keying on a function name plus a qualifier would have made one identity per cloud and per published copy of a function, and what both sides of an invoke can spell is the platform and the name.

A new variant ships as another member of the discriminated union, and the variants already there do not change. Anything that would move REST's method and path out of `semantics` needs a variant of its own.

## Boundaries compose

A production invocation often crosses more than one boundary. An HTTP client hitting Route53 → ALB → API Gateway → Lambda → Express handler crosses five boundaries, one composed on the next.

Each hop has a provider side, which is what it exposes upstream, and a consumer side, which is what it calls downstream. Pairing two sides at a time handles each hop the same way today's REST pairing does.

The plan is to model each cloud-infra component as a separate code unit with its own `BoundaryBinding` on each side. For that to work, three things need to be true:

1. **Binding identities need to be composable.** An API Gateway binding's `path: "/users/*"` needs to match against an Express server's mount point. Today's exact-path matching doesn't handle wildcards or prefix rewrites across hops.
2. **Contract packs need to emit both sides.** Today's `contract-aws-apigateway` only emits the public-facing side. Richer versions need to emit what API Gateway calls downstream as well, so the checker can pair the downstream side of one hop against the upstream side of the next.
3. **Transformations between hops have no IR representation.** Path rewrites, header additions, and changes to the body's structure between a unit's input binding and its output binding are the missing IR primitive. A proxy that strips a path prefix before forwarding changes the binding identity across the hop, and there is currently no way to declare that mapping.

A `binding.role: "proxy" | "handler" | "transform"` enum was considered and rejected. Transformation is a continuum, so it is better modelled as a transformation descriptor, such as path-rewrite rules or a list of headers to add, than as a category enum.

Assembling multi-hop chains belongs in the query layer. Once pairing works two sides at a time over binding identities detailed enough to describe each hop, walking a chain is graph traversal over the pairing results. An MCP tool or a query CLI can do that over the summary store.

The work ahead is in the IR: a transformation descriptor, and contract packs that emit the consumer side of each infrastructure component.

## What's shipped vs what's deferred

Shipped:

1. `BoundaryBinding` has `transport`, `semantics`, and `recognition` as top-level fields. `@suss/behavioral-ir` exports thirteen binding builder helpers, and every pack and contract source builds its bindings through them.
2. Eleven `semantics` variants: `rest`, `function-call`, `graphql-resolver`, `graphql-operation`, `runtime-config`, `storage`, `message-bus`, `metric`, `unit-invocation`, `io`, `rpc`.
3. Metadata namespaced under `metadata.http.*` and `metadata.graphql.*`, with `metadata.runtimeContract.*` and `metadata.storageContract.*` for the newer semantics.
4. Checker modules for HTTP/REST, GraphQL (contract agreement and operation pairing), message-bus, storage, runtime-config, unit-invocation, and Storybook stories.
5. `boundaryKey` dispatches on `semantics.name`. Summaries without a matchable key go to `unmatched.unpairable`, and each entry says why.

The dispatch registry has also shipped. Each variant declares its behavior (`identityKey`, `pairingKey`, `sidesAgree`) in its own module under `packages/ir-core/src/semantics/`, and `registry.ts` composes them with a compile-time completeness check.

Deferred:

1. A `kafka-message` semantics variant.
2. Composable binding identities and transformation descriptors for multi-hop infra chains, described in the section above.
3. Operation-level consumer-side GraphQL pairing beyond root-field selection. Nested type checking through the SDL is wired, and full variable-type comparison against resolver arguments is not.
4. Everything that writes or pairs an `rpc` binding. The semantics, its builder and its metadata ship, and no pack, contract reader or checker pass uses them yet.

## Related decisions

- Four decisions built the model on this page: the checker reads pack metadata rather than hardcoding frameworks, a summary states its `BOUNDARY_ROLE`, packs supply the accessor that reads a status off a response, and the three layers on this page were written down. The [status design record](https://github.com/nimbuscloud-ai/suss/blob/main/design/status.md) keeps the log as the work happens.
- [Architecture](/theory/architecture), the current package dependency graph and protocol assumptions.
- [Pack patterns](/packs/patterns), how packs describe recognition today, and the extension points for when semantics becomes a top-level axis.
- [Contract sources](/packs/contract-sources), where boundary layering through the AWS API Gateway contract reader is a precursor to explicit boundary composition.
