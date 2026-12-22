# @suss/framework-aws-sqs

Framework pack for [Amazon SQS](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/sqs/) (`@aws-sdk/client-sqs`) producers and Lambda batch consumers in TypeScript and JavaScript.

```sh
suss extract -f aws-lambda -f aws-sqs
```

Pass `-f aws-sqs` alongside `-f aws-lambda`, a route pack (such as `-f express` or `-f fastify`), or `-f node` to attach SQS sends and receives to your handlers and functions.

```ts
import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";
import type { SQSEvent } from "aws-lambda";

const sqs = new SQSClient({});

export async function enqueueOrder(orderId: string, total: number) {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: process.env.ORDERS_QUEUE_URL,
      MessageBody: JSON.stringify({ orderId, total }),
    }),
  );
}

export async function processOrders(event: SQSEvent) {
  for (const record of event.Records) {
    const { orderId } = JSON.parse(record.body);
    await fulfillOrder(orderId);
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `sqs.send(new SendMessageCommand({ QueueUrl, MessageBody }))` | a send to `QueueUrl` with `MessageBody` as the payload (resolving `process.env.*` references through the caller's CloudFormation `Environment` block in `suss check`) |
| `sqs.send(new SendMessageBatchCommand({ QueueUrl, Entries }))` | one send per item in `Entries` to `QueueUrl` |
| `JSON.parse(record.body)` over `event.Records` (or a value typed `SQSRecord` from `aws-lambda`) | a receive on the enclosing handler's queue, recording destructured and accessed fields so `suss check` compares them against producer payloads |

## Options

This pack doesn't take a config file. Setting the removed `producers` key in a config file stops the run and points you to a dependency stub; any other key stops the run with an unknown-option error.

When an external package wraps SQS sends behind a custom dispatcher class or function, declare a stub under `suss/stubs/` (see [Design notes](./DESIGN.md) for exported-function stubs and union-typed subjects):

```yaml
# suss/stubs/acme-async.yaml
package: "@acme/async"
statements:
  - kind: performs-call
    system: aws.sqs
    spec:
      receiver: CommandDispatcher
      method: dispatch
      subjectArg: 0
      bodyArg: 1
```

## What it can't read

- AWS SDK v2 calls (`new AWS.SQS().sendMessage(...).promise()`) aren't read.
- Full queue URL literals written directly in code (`QueueUrl: "https://sqs.us-east-1.amazonaws.com/..."`) aren't trimmed to a logical queue name and don't pair with a CloudFormation `AWS::SQS::Queue` resource in the same stack.
- When a consumer reassigns the variable assigned from `JSON.parse(record.body)` or passes the parsed object whole to another function without reading properties off it locally, suss skips recording received fields rather than guessing.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-sqs.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
