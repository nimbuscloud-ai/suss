---
title: Protocol, message and runtime findings
description: GraphQL, React and Storybook, message-bus, unit-invocation and runtime-config findings.
---

# Protocol, message and runtime findings

Findings specific to GraphQL operations, React components and Storybook stories, queues and topics, cross-unit invocations, and runtime configuration.

## GraphQL findings

Most GraphQL failures come through the generic kinds: `boundaryFieldUnknown` for a selection the schema doesn't declare, `ambiguousProvider` for one field two services implement. This kind is about how GraphQL clients ship documents.

### `graphqlUnknownFragment`

**Severity:** error.

The operation ships a document that spreads an undefined fragment, and there's no fragment registry configured. The query throws when it runs.

```
[ERROR] graphqlUnknownFragment
  GraphQL operation "useInvoiceStatusPolling.<anon>.CheckOrderInvoicesStatus" ships a document spreading "...Invoice" without a definition, and there is no fragment registry configured, so the query throws `Unknown fragment: Invoice` when it runs.
  consumer: fixtures/apollo-client/dangling-fragment/provider.tsx::useInvoiceStatusPolling.<anon>.CheckOrderInvoicesStatus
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

A handler whose channel has a wildcard, such as NestJS's `@MessagePattern("math.*")`, receives every send that the wildcard matches. When suss can't tell which broker the project uses, a send that would match on one of them isn't reported.

A wrapper such as `publish(queue, body)` counts as a send to each queue its callers pass. When a caller passes a name that isn't declared, the finding is on the wrapper, and it says that a caller passed the name.

A background job is never reported here. A job sent by its name, such as Celery's `send_task`, usually runs in another service, and one sent through its code always has that code in the run.

The finding has low confidence in three cases, and the reason says which one it is:

- The run didn't read a consumer or a declared channel on that bus. That happens in a service that only sends, such as an API gateway, when the handlers are in another repository.
- The code reads the queue's URL from a variable, and nothing in the run sets that variable for the code. It may be a queue you do declare. A template that sets it with `!Ref` settles it. A wrapper gets the same reason when a caller passes something suss can't read a name from.
- A consumer on the same bus has a channel suss couldn't read, such as NestJS's `@MessagePattern({ cmd: "find" })`. That consumer may be the one that takes the message.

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

The finding has low confidence in two cases, and the reason says which one it is:

- The run didn't read any code that sends on that bus. The senders may all be in another repository, or use a library suss doesn't read.
- Code sends to a channel on the same bus that suss couldn't read, such as `client.emit(this.topic, order)` or a queue URL in a variable that nothing sets. That send may be the missing one.

### `messageBusUnused`

**Severity:** warning.

A queue or a topic is declared in infrastructure and neither produced to nor consumed from anywhere in the project.

```
[WARNING] messageBusUnused
  aws_sqs channel "LeftoverQueue" is declared in infrastructure, but this run has no code that sends to it or receives from it. It is often left over from a feature that was removed.
  confidence: low, because this run didn't read any code that sends on aws_sqs, so it may have missed the sender
  boundary: cloudformation (aws_sqs)
```

It doesn't break anything at runtime. Whether to remove it is a judgement.

**Legitimate when:** something outside the project uses it, or it's kept on purpose for a consumer that hasn't landed.

**A bug when:** the feature it belonged to is gone. This is cleanup.

A queue that another queue redrives into, that a rule or a subscription delivers to, or that a function uses as its dead-letter queue or destination has a producer and isn't reported.

A rule's channel isn't reported when the rule has any target, even one suss doesn't read, such as a state machine.

The finding has high confidence only when the run read a sender and a consumer on that bus. It's low in two cases, and the reasons say which:

- The run didn't read one of the two sides, as in the example above. A repository that has only the templates gets a reason for each side, because the code that uses the queues is somewhere else.
- A send or a consumer on the same bus has a channel suss couldn't read. Either one may use this channel.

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

Code invokes a deployed unit by name, and the run's deployment sources don't declare a unit by that name. The name is read off the call: a literal, the resource segment of an ARN, or whatever the invoking unit's environment points the variable at. A function counts as declared when a queue, a schedule or a route also triggers it, and when only the template is in the run.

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
| The provider doesn't declare a `codeScope`, or declares one that didn't resolve to any source files. Raw CloudFormation with an S3-built artifact is the usual case. For a SAM function without a `CodeUri`, suss looks for the handler's file from the template's folder, and you get this finding when that file isn't in the run. | Add `Metadata: { SussCodeScope: src/handlers/x }` to the resource, or wire `CodeUri` through. |
| Several providers declare a directory containing the same source file, and that file doesn't say which deployed unit it belongs to. | Let a pack discover the code under a template entry so it comes with a deployed unit, or give each function a `CodeUri` covering only its own sources. |

A service that builds every function from the service root gives them all one directory. Attributing a shared helper to all of them would report one `process.env` read once per function.
