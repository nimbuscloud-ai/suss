# Design of `@suss/framework-aws-eventbridge`

The [README](./README.md) lists what this pack reads for EventBridge publishers.

## Bus-and-detail channel encoding

`eventBridgeFramework` encodes each `PutEventsCommand` entry's channel as `${bus}#${detailType}`, keeping multiple event types apart on a shared EventBridge bus where rules filter by `DetailType`:

- **`EventBusName`**: defaults to `"default"` when omitted (`whenAbsent: "default"`). When written as `process.env.ORDER_EVENT_BUS_NAME`, `unsettled: "reference"` preserves `{ORDER_EVENT_BUS_NAME}#OrderPlaced` so `resolveProducerChannels` in `@suss/checker` can resolve `ORDER_EVENT_BUS_NAME` to the CloudFormation `AWS::Events::EventBus` logical ID through the caller Lambda's `Environment.Variables` block.
- **`DetailType`**: uses `unsettled: "nothing"` with `unsettledName: "nothing"`. When `DetailType` can't be settled at extraction time, the entire channel becomes `null` rather than emitting a half-qualified bus name that would pair across unrelated rules. When `DetailType` is constructed from a string-literal union or enum (for example `` `record.${op.toLowerCase()}` `` over `"INSERT" | "UPDATE" | "DELETE"`), `@suss/recognize` expands up to 16 concrete channels and falls back to a single pattern placeholder beyond 16.

## `Source` routing keys and CloudFormation rules

`routingKey: "Source"` records literal `Source` strings on each `message-send` interaction. During `suss check`, rules extracted by `@suss/contract-cloudformation` (`AWS::Events::Rule` and SAM `EventBridgeRule` or `Schedule` events) match sends by bus, `detail-type`, and `source`:

- A literal `Source` only pairs with rules whose `EventPattern` allows that source.
- A non-literal `Source` counts as a possible match so it suppresses false orphan-consumer warnings without claiming exact pattern agreement.

## Custom publisher stubs

Dependency stubs under `suss/stubs/` with `kind: performs-call` and `system: aws.events` populate `options.producers` (`configuredSends(producer, "eventbridge")`):

1. **Receiver method**: `spec: { receiver: "EventPublisher", method: "emit", subjectArg: 0, bodyArg: 1 }` matches calls on `EventPublisher` instances from `package` (omit `bodyArg` for batch methods that don't take a single body argument).
2. **Exported function or class method**: `export: "publishEvent"` (or `export: "Publisher.emit"`) with `spec: { subject: { at: 0 }, payload: { at: 1 } }`.

Custom wrappers typically take their bus name in constructor configuration invisible at the call site. Stubbed sends record only the subject (`"user.deleted"`) without a `${bus}#` prefix, and `@suss/checker` pairs an unprefixed subject against matching rules on any bus.
