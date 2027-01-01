---
title: Protocol assumptions
description: What the checker takes for granted about HTTP, GraphQL, storage and the message bus, and where each assumption stops being true.
---

# Protocol assumptions

Every comparison the checker makes rests on a claim about how the protocol behaves. "The provider returns 404 and the consumer has no branch for it" is a statement about HTTP as much as about the two files. It treats the status the handler wrote as the status the caller receives.

Where a claim like that stops being true, the finding stops meaning what its description says, and the output doesn't show the difference.

Here are two examples:

- An OpenAPI reader that takes whichever media type a document lists first will compare a JSON caller against an XML schema and report the two as agreeing.
- Storage that treats a table name plus the scope `default` as enough to identify a table will check two services' `users` queries against each other's schema, at error severity.

Each entry below opens with the claim. It goes on to say where in the checker the claim matters, and what a finding means once the claim stops being true.

## Identity

These claims decide when two sides describe one boundary.

### REST endpoint identity

The checker treats a method and a normalized path as one endpoint within a service.

`pairSummaries` buckets REST summaries on `rest <path>` and decides the method inside the bucket. The key doesn't contain a host, a base URL, or the service. `servedBy` then picks among the routes a call reaches by service. A route's service is the `location.workspace` of the code that serves it:

- A caller whose own service serves the route pairs with that route, and with any spec that describes it.
- Otherwise, when one service serves the route, the caller pairs with it.
- When more than one does, the caller doesn't pair, and the run reports `ambiguousProvider`.

A route without a workspace belongs to the unnamed service. Python and Ruby don't give a route a workspace. A client-side route doesn't belong to any service, because a call never reaches it.

#### Which service a document describes

An OpenAPI document belongs to the package whose folder it's in. Code is in the same service when its workspace is that package's name, or when its file is in that folder:

- Code is compared with its own service's document. A service without one is compared with the operations of another document that the document's own service doesn't serve.
- One service can be split over several packages, with the document in one of them and most of the routes in the others. All of those routes are compared with the document.
- A document at the top of the repository, or in a folder no package contains, counts for every service.
- When a caller's service has neither a route nor a document for the path, and two services have one or the other, the run reports `ambiguousProvider`.

A call's host decides before the package does:

- When a document that has the path lists the host under `servers`, the call is compared with that document and the routes it describes, whichever package they're in.
- A document that only lists other hosts is left out.
- The package decides when the call has no host, when no document lists it, and when several do. `localhost` counts as no host.
- A handler doesn't have a host, so only the package says which documents describe it.

`checkContractAgreement` groups declared contracts on `METHOD /normalized/path`, and leaves out a comparison between two services.

Folders are compared only inside a git repository. Outside one, suss can't tell which folder Python, Ruby, Go or Rust code is in.

The claim stops holding when two Python or Ruby services serve one path. Both routes belong to the unnamed service. The run reports `ambiguousProvider` for them as it does for two routes in one app. Its description then says the framework picks one by the order the routes are declared. For two services that's wrong.

### Route templates

Both sides should state the path as a route template.

`pathShape` reduces every parameter to its position. `/users/{id}` and `/users/:userId` both key as `/users/{}`. A parameter matches a parameter in the same place and never matches a literal segment. `/users/me` stays apart from `/users/{id}`.

That leaves the claim on the consumer's side. A client summary that recorded the URL it built, `/users/123`, keys as itself and doesn't pair with any route, and suss stays quiet about it. The summary lands in the unmatched list, where a reader has to notice it.

Whether a client pack should record the template it interpolated or the string it produced is up to the pack.

### Wildcard methods

A wildcard route serves whatever method the caller sends.

`methodsAgree` pairs `"*"` with any stated method, and doesn't pair a null method with anything, because a source that never stated a method didn't make a claim to agree with.

### Channel identity

One subject means one channel. A side that doesn't say which bus it's on meets that subject on any bus.

`busesAgree` returns true when either side is null. A send that states its queue but not its bus pairs with that subject wherever it's declared. Two accounts, or a staging bus and a production bus in one template, pair with each other on the subject alone.

The subject itself compares byte for byte, because AWS compares detail-types and queue ids that way. A producer that writes `ordersqueue` doesn't pair with a queue declared as `OrdersQueue`.

### The `#` separator

A `#` in a channel string separates a bus from a subject.

`parseChannel` splits on the first `#` whatever the bus is, although only EventBridge writes two things into one channel string. SQS and Kafka don't allow `#` in a name. The split is harmless there.

BullMQ takes an arbitrary string, and a queue called `orders#priority` pairs with one called `priority`.

### Store identity

Inside one service, a store is identified by its system, its scope, its container and its access path.

`nameCovering` makes these comparisons, in order:

1. It compares the system, the scope and the access path for equality.
2. It matches the container through `namesAgree`. A name built at deploy time can cover what the code reached.
3. It asks `sameService`, which reads `location.workspace`.

A summary that doesn't state a workspace is treated as a single-project run and pairs with anything. A shared utility file still pairs that way.

Two databases behind one scope, a staging instance and a production instance, are one store here. [#412](https://github.com/nimbuscloud-ai/suss/issues/412) tracks that part.

### Metric identity

A metric's system and its type string identify one series.

`MetricSemantics` has three fields, and they don't include a tag, a dimension, a unit, or a region. An alert filtering on `service="a"` pairs with a declaration for `service="b"`.

The pass indexes providers into a `Map` keyed on the identity. A second declaration of one series replaces the first, and the reading gets compared against whichever came last.

### GraphQL root type names

The checker expects a GraphQL schema's root types to be called Query, Mutation and Subscription.

`rootTypeNameFor` maps an operation type to one of those three strings and looks it up in the SDL index. A schema that renames a root type with `schema { query: RootQuery }` has no `Query` for the walk to find. The walk returns without checking anything under the operation.

## HTTP status and body

### Response status

The status a handler returns is the status the caller sees.

Every finding about a status assumes this. A middleware that maps an error, or an API gateway response mapping, can change the number between the two sides, and neither of them is in the pair.

When it fails, a finding reports a status the caller never receives, or stays quiet about one every caller receives. Summaries can't decide this, because the pairing never puts the rewriting unit between the two sides.

Answering it needs the chain of hops `flow/` already builds for routing, with each hop's own effect on the status attached, and suss doesn't read that chain for statuses today.

### Response body

The value a handler returns is the response body.

`checkBodyCompatibility` and `checkResponseMisread` compare the consumer's reads against `transition.output.body`. For a framework handler that's the body.

For a Lambda behind API Gateway it's the body under proxy integration. Under a non-proxy integration a mapping template decides what goes on the wire, and the handler's return value is that template's input.

When it fails, every body-field finding at that boundary describes a shape the caller never receives. Summaries can't decide this either. The readers don't record the integration type on the boundary. A proxy handler and a non-proxy handler produce the same summary.

### Computed status

A status the code computes counts as one outcome, and its value is unknown.

`hasOpaqueStatus` reports `lowConfidence` at info, and the transition drops out of the comparison. `return res.status(error.status ?? 500)` states two outcomes: whatever the caught error contains, and 500. One opaque record covers both. The 500 never gets covered, and it never gets reported.

### Field presence

A field the consumer reads is there under that name, with whatever type the consumer wants.

`providerCoversConsumerFields` walks field presence. The consumer's leaves are `unknown`, because the IR records which fields were read and not what was expected of them, and an unknown leaf matches anything. These all agree:

- A provider that sends `id` as a string where the consumer does arithmetic on it.
- A provider that sends `email: null` on every response.
- Two sides that use the same field names and different encodings. [#387](https://github.com/nimbuscloud-ai/suss/issues/387) tracks that part of it.

### Fall-through path

A consumer's fall-through path runs on 2xx responses only.

A consumer branch without a guard on it is the success path. Widening it to the whole space would call a 404 handled by code that never mentions it.

### `catch` coverage

A `catch` covers every failure only when the client rejects on a non-2xx status.

axios and ky reject. The caller never sees a response to guard on, and every failure arrives at the `catch`. `fetch` returns the response instead. There, the same `catch` doesn't cover any of them.

A pack declares which of the two its client does, in `metadata.http.failureDelivery`.

### Consumer independence

A consumer counts as a statement made apart from the contract.

`checkContractConsistency` skips comparing a provider against a contract marked `derived`, because both came from the same source. It never skips the consumer, on the grounds that a consumer is always an independent observation.

A client generated from the same OpenAPI document agrees with that document by construction. The comparison only shows that the generator ran. That's [#391](https://github.com/nimbuscloud-ai/suss/issues/391).

### Provider completeness

The provider's transitions are every response it can send.

A framework's own 500 on an uncaught throw isn't one of them unless the pack recorded a gap for it. A `lowConfidence` from an `unreadOutcome` gap is how a missing branch reaches the reader.

## Storage

### Field names

A field the query selects is the field the store knows by that name.

`declaredFields.has(field)` compares strings. A Prisma `@map` or a SQL `AS` gives a name in the code that differs from the name in the schema. The comparison then reports an error-severity `boundaryFieldUnknown` about a column that exists.

### Exhaustive field sets

A contract that calls its field set exhaustive has seen the whole schema.

`fieldSetIsComplete` is `contract.fieldSet === "exhaustive"`, and only an exhaustive contract can call a selected field unknown. A reader that parsed part of a schema and still declared the set exhaustive turns every field it missed into an error.

### Secondary access paths

A secondary access path copies only part of an item.

A read without a field list asks for the whole item, and the rule says a secondary way in can't serve that. The behaviour it describes is a DynamoDB global secondary index with a `KEYS_ONLY` or `INCLUDE` projection.

The rule doesn't read the projection or limit itself to DynamoDB. A GSI projecting `ALL` or a PostgreSQL index would each report the same error.

Only the CloudFormation and Terraform DynamoDB readers emit an access path today. The wider claim doesn't fire yet.

### Selectors outside the key

The store refuses a request keyed on anything but its key fields.

The `boundarySelectorMismatch` description says the store refuses the request and the code fails when it runs. DynamoDB does. A SQL database runs `WHERE email = ?` against a table whose primary key is `id` without complaint.

The rule fires for any store whose contract declares `identifies`, and only the DynamoDB readers declare it today.

### Field reads

A field counts as read when a query asks for it by name.

The pass counts a read from what the query asked for and from the columns it picks rows by. A field the code takes off a record the query already returned is invisible to it.

A codebase that selects whole rows and picks fields out of them in the application leaves every column it never filters on looking unread.

The finding's own text warns you about this: "suss counts a column as read only when a query selects it or filters on it, so before you treat the column as dead, look for code that takes it off a record it already fetched". The warning still fires on that evidence. [#510](https://github.com/nimbuscloud-ai/suss/issues/510) is where field-level access tracing would fix it properly.

### Closed world

Every reader of a field is inside the run.

Even with a read counted correctly, `boundaryFieldUnused` only sees code in the analysed repository. A migration and an analytics query are both outside the run, and either one turns the warning into a claim about a field that has readers.

## Message bus

### At-least-once delivery

A queue delivers each message at least once.

SQS standard queues and SNS subscriptions both redeliver. The pass doesn't ask whether a consumer can take the same message twice. A handler that appends a row or charges a card per message has a bug that suss doesn't report. That's filed as [#516](https://github.com/nimbuscloud-ai/suss/issues/516).

### Shared channels

Any producer on a channel could have sent any message a consumer receives.

`collectProducerFields` unions the fields of every producer whose channel pairs, and compares the consumer's reads against that union. One channel that takes two message types is ordinary, and a field only the other producer sends hides a `boundaryFieldUnknown` that would have been correct.

### Receive scope

Every receive inside a consumer's code is on that consumer's channel.

`collectReceives` filters by whether the summary runs in the scope, and never consults the receive effect's own channel. A function wired to two queues has both of its receives compared against each channel's producer union.

### Message envelopes

The body the checker compares is the top-level object a producer builds.

`readObjectBodyFields` reads the keys of an object literal. SQS wraps the payload in a JSON string under `body`, and EventBridge puts it under `detail`. Where a pack doesn't unwrap the envelope for both sides, the two field sets being compared are at different levels.

### Declared subscriptions

A declared subscription means messages get consumed.

A handler bound to a subject counts the channel as consumed. suss doesn't check the permission to send or receive, or whether the code behind the subscription is deployed. `metadata.messageBus.enabled` is treated as the deployed state of a rule.

### Rule patterns

A rule whose pattern resolved exactly receives everything on the subject.

Prefix matching and content filtering come through as `unresolvable` and get reported as `unsupportedSemantics` at info. A filter that narrows delivery without stopping it never takes part in pairing.

## Runtime config

### Config reads

Every config read is an environment variable on that unit's runtime config channel.

`lookupConfigReads` flattens every semantics bucket in the interaction index and casts the records, with a comment saying that in practice the semantics are always runtime-config. The pass doesn't check it, and the `instanceName` and `deploymentTarget` a finding prints come from a cast of the runtime's binding.

A pack that recognized AWS Secrets Manager or SSM Parameter Store as a config read would have its keys reported as environment variables the runtime doesn't provide, at error severity.

Only the node runtime pack and the Cloudflare Workers env-bindings pack emit `config-read` today. Both write runtime-config semantics. The claim is true for now.

A read of the runtime itself, `__dirname` or `process.cwd`, used to be a config read and got reported that way. It's a `metadata-read` now, which this pass never looks at.

### Variable identity

A variable is identified by its name alone.

The comparison is `providedSet.has(read.name)`. A runtime declaring `DATABASE_URL: ""` satisfies any read of `DATABASE_URL`, and the pass doesn't compare the value or its format against what the code does with it.

### Provided variables

The provided set is everything the process receives.

The stub layer that builds a runtime provider is responsible for folding in the variables the platform injects, `AWS_REGION` and its neighbours. The pass can't verify that it did, and a stub that missed them makes every `boundaryFieldUnknown` at that runtime a false one.

### Unclaimed reads

A name read outside every closure counts as read by every runtime in the run.

A dynamic import and a `require` call are both absent from the module graph. A read that isn't claimed by any entry closure may still run somewhere.

`unclaimedReadNames` gives such a read to every scoped runtime, which keeps the unused warning away from a variable whose reader the run couldn't place. It also stops the warning when the only code reading that name belongs to a different runtime in the same template.

## GraphQL

### Types outside the schema index

A selection stops at a type the schema index doesn't contain.

`objectTypes` contains object types, object extensions and interfaces. A union field's type is absent from it, and so is a fragment condition whose type the SDL never declares. The walk returns without reporting anything about the selection under it.

A typo'd `... on Doge` and a correct selection through a union come out the same way.

### Federated subgraphs

Every subgraph in a run belongs to one graph, and the run has all of them.

suss reads the schemas of the subgraphs as one schema. When a subgraph is in another repository, a selection of a field only it declares is reported as unknown, at error severity, although the gateway serves it. A subgraph whose schema neither links the federation spec nor uses `@key` counts as a service outside the graph.

### Operations per document

A document defines one operation.

`parseFirstOperation` reads the first operation definition and the rest of the document goes unexamined. A file that ships two named queries has one of them checked.

### Interface extensions

An interface's fields are the ones its own definition declares.

`extend interface` is missing from the SDL kinds the index accepts, while `extend type` is there. A field added to an interface by extension gets reported as one the schema doesn't declare, at error severity, against a selection that's correct. This is filed as [#517](https://github.com/nimbuscloud-ai/suss/issues/517).

## Limits of summaries

Four of the claims above can't be checked from summaries at all. Each one needs something the IR doesn't record today.

| Claim | What it needs |
|---|---|
| The status the caller sees | the chain of hops between the two sides, with each hop's own effect on the status. `flow/` builds that chain for routing, but suss doesn't attach status behaviour to a hop. |
| The response body under a non-proxy integration | the integration type on the boundary, which the readers don't record |
| Deployment state on a message bus | the account rather than the template: whether a subscription was confirmed, and whether the code behind it is deployed |
| Whether the run is the whole world | what reads a store or a variable outside the analysed repository, which is a cross-repository question |

## Known issues

| Claim that fails | Issue |
|---|---|
| Routes without a workspace, as Python and Ruby write them, all count as one service. | none yet |
| A client that recorded a built URL doesn't pair with any route, and the run stays quiet about it. | none yet, because the fix belongs in the client packs and the pairing key stays as it is |
| At-least-once delivery, and a consumer that can't take a repeat | [#516](https://github.com/nimbuscloud-ai/suss/issues/516) |
| A field added by `extend interface` gets reported as undeclared. | [#517](https://github.com/nimbuscloud-ai/suss/issues/517) |
| The media type is dropped from the body comparison. | [#387](https://github.com/nimbuscloud-ai/suss/issues/387) |
| A generated client gets compared against the document it came from. | [#391](https://github.com/nimbuscloud-ai/suss/issues/391) |
| A database instance isn't part of a table's identity. | [#412](https://github.com/nimbuscloud-ai/suss/issues/412) |
