# @suss/framework-aws-eventbridge

Framework pack for [Amazon EventBridge](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/eventbridge/) (`@aws-sdk/client-eventbridge`) publishers in TypeScript and JavaScript.

```sh
suss extract -f node -f aws-eventbridge
```

Pass `-f aws-eventbridge` alongside `-f aws-lambda`, a route pack (such as `-f express` or `-f fastify`), or `-f node` to attach EventBridge publishes to your handlers and functions.

```ts
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";

const eb = new EventBridgeClient({});

export async function emitOrderPlaced(order: { id: string; total: number }) {
  await eb.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: process.env.ORDER_EVENT_BUS_NAME,
          Source: "orders.service",
          DetailType: "OrderPlaced",
          Detail: JSON.stringify(order),
        },
      ],
    }),
  );
}
```

## What suss reads

| You write | suss records |
|---|---|
| `eb.send(new PutEventsCommand({ Entries }))` | one EventBridge send per item in `Entries`, with `Detail` as the payload and literal `Source` as the routing key (matched against CloudFormation `AWS::Events::Rule` event patterns in `suss check`) |
| `EventBusName` and `DetailType` | records `${bus}#${detailType}` (defaulting `EventBusName` to `"default"`, and resolving `process.env.*` bus references through the caller's CloudFormation `Environment` block) |
| `DetailType` built from a string-literal union or enum | one send per possible `DetailType` value (up to 16 values, collapsing to a placeholder pattern beyond 16) |

## Options

This pack doesn't take a config file. Setting the removed `producers` key in a config file stops the run and points you to a dependency stub; any other key stops the run with an unknown-option error.

When an external package wraps EventBridge publishing behind a custom class or function, declare a stub under `suss/stubs/` (see [Design notes](./DESIGN.md) for channel encoding and receiver-method stubs):

```yaml
# suss/stubs/acme-events.yaml
package: "@acme/events"
statements:
  - kind: performs-call
    export: publishEvent
    system: aws.events
    spec: { subject: { at: 0 }, payload: { at: 1 } }
```

## What it can't read

- Target Lambda payload reads (`event.detail`) aren't extracted yet; `suss check` pairs EventBridge sends against CloudFormation rules and schedules without comparing `Detail` fields.
- Entries whose `DetailType` comes from an unconstrained runtime string variable record the send without a channel name.
- AWS SDK v2 calls (`new AWS.EventBridge().putEvents(...).promise()`) aren't read.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-eventbridge.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
