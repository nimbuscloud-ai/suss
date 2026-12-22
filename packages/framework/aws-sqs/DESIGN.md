# Design of `@suss/framework-aws-sqs`

The [README](./README.md) lists what this pack reads for SQS producers and consumers.

## Consumer body reads and queue joining

An SQS Lambda handler's code doesn't name the queue it drains; the CloudFormation or SAM `Events: { Type: SQS }` mapping declares the queue. `receiveDeclaration()` matches `JSON.parse(record.body)` (or `record["body"]`, with or without a reviver) when `record` comes from iterating `Records` (`for...of`, `.map`, `.forEach`) or carries the `SQSRecord` type from `aws-lambda`.

The resulting receive interaction leaves `channel` empty and joins by `codeScope` to the enclosing handler's consumer binding from `@suss/contract-cloudformation`. Property reads and destructuring patterns on the `JSON.parse(...)` expression or its single assigned variable determine the consumer's read field set (using the wire property name rather than local destructure aliases, and ignoring property writes, method calls, object rest spreads, computed keys, reassigned variables, and whole-object argument handoffs).

## `QueueUrl` environment resolution and file admission

On the producer side, `QueueUrl: process.env.ORDERS_QUEUE_URL` records `{ORDERS_QUEUE_URL}`. During `suss check`, `resolveProducerChannels` in `@suss/checker` resolves `ORDERS_QUEUE_URL` through the producing Lambda's `Environment.Variables` block (`deployedRefs`) to the CloudFormation queue's logical ID.

To avoid parsing unrelated files, `sqsFramework` admits files that import `@aws-sdk/client-sqs`, `aws-lambda`, or any stubbed dispatcher package, plus files whose source text contains both `Records` and `JSON.parse` (covering handlers that type their event inline without importing `aws-lambda`).

## Custom dispatcher stubs

Dependency stubs under `suss/stubs/` with `kind: performs-call` and `system: aws.sqs` populate `options.producers` (`configuredSends(producer, "aws_sqs")`) in two shapes:

1. **Receiver method**: `spec: { receiver: "CommandDispatcher", method: "dispatch", subjectArg: 0, bodyArg: 1 }` matches calls on instances of `CommandDispatcher` exported from `package`. Omit `bodyArg` for batch methods that don't take a single body object.
2. **Exported function or class method**: `export: "publishEntry"` (or `export: "Ledger.append"` for `new Ledger().append(...)`, matching `suss infer stub` output) with `spec: { subject: { at: 0 }, payload: { at: 1 } }`, including namespace imports (`import * as ledger`).

In both forms, subjects held in constants or `process.env.SUBJECT ?? "order.placed"` fallbacks evaluate to their string value, string-literal union types expand to one send per union member, and unresolved runtime parameters record a send with `channel: null`.
