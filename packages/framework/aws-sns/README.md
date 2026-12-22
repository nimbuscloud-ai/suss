# @suss/framework-aws-sns

Framework pack for [Amazon SNS](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/sns/) (`@aws-sdk/client-sns`) topic publishers in TypeScript and JavaScript.

```sh
suss extract -f node -f aws-sns
```

Pass `-f aws-sns` alongside `-f aws-lambda`, a route pack (such as `-f express` or `-f fastify`), or `-f node` to attach SNS publishes to your handlers and functions.

```ts
import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";

const sns = new SNSClient({});

export async function publishOrderPlaced(orderId: string, total: number) {
  await sns.send(
    new PublishCommand({
      TopicArn: process.env.ORDER_EVENTS_TOPIC_ARN,
      Subject: "OrderPlaced",
      Message: JSON.stringify({ orderId, total }),
    }),
  );
}
```

## What suss reads

| You write | suss records |
|---|---|
| `sns.send(new PublishCommand({ TopicArn, Message, Subject }))` | a publish to `TopicArn` (or `TargetArn`) with `Message` as the payload and `Subject` as the routing key |
| `sns.send(new PublishBatchCommand({ TopicArn, PublishBatchRequestEntries }))` | one publish per item in `PublishBatchRequestEntries` to `TopicArn` (or `TargetArn`) |
| `TopicArn: process.env.ORDER_EVENTS_TOPIC_ARN` | records `{ORDER_EVENTS_TOPIC_ARN}`, resolved through the publishing Lambda's CloudFormation `Environment` block in `suss check` to pair with `AWS::SNS::Topic` subscriptions |

## Options

This pack doesn't take any options.

## What it can't read

- Subscriber payload reads (`record.Sns.Message`) aren't extracted yet; `suss check` pairs publishers with subscribed Lambdas by topic without comparing message fields.
- Direct SMS publishes (`PublishCommand({ PhoneNumber, Message })`) record a send without a topic channel, and full topic ARN literals written in code (`"arn:aws:sns:..."`) aren't trimmed to match a CloudFormation topic resource in the same stack.
- AWS SDK v2 calls (`new AWS.SNS().publish(...).promise()`) and custom SNS wrapper packages (`suss/stubs/` doesn't have an `aws.sns` stub target yet) aren't read.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-sns.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
