# @suss/framework-aws-dynamodb

Storage pack for [Amazon DynamoDB](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-lib-dynamodb/) (`@aws-sdk/lib-dynamodb` and `@aws-sdk/client-dynamodb`) in TypeScript and JavaScript.

```sh
suss extract -f node -f aws-dynamodb
```

Pass `-f aws-dynamodb` alongside `-f aws-lambda`, a route pack (such as `-f express` or `-f fastify`), or `-f node` to attach DynamoDB table accesses to your handlers and functions.

```ts
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export async function markShipped(orderId: string, shippedAt: string) {
  await doc.send(new GetCommand({ TableName: "orders", Key: { orderId } }));
  await doc.send(
    new UpdateCommand({
      TableName: "orders",
      Key: { orderId },
      UpdateExpression: "SET #s = :status, shippedAt = :at",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":status": "shipped", ":at": shippedAt },
    }),
  );
}
```

## What suss reads

| You write | suss records |
|---|---|
| `GetCommand`, `GetItemCommand`, `QueryCommand`, `ScanCommand` | a read on `TableName` (and `IndexName` when set), with read attributes from `ProjectionExpression` (all attributes when omitted) and key attributes from `Key` or `KeyConditionExpression` |
| `PutCommand`, `PutItemCommand`, `UpdateCommand`, `UpdateItemCommand`, `DeleteCommand`, `DeleteItemCommand` | a write on `TableName`, with written attributes from `Item` or `UpdateExpression` (`SET`, `REMOVE`, `ADD`, `DELETE`) and key attributes from `Key` |
| `BatchGetCommand`, `BatchGetItemCommand`, `BatchWriteCommand`, `BatchWriteItemCommand` | one read or write per table key in `RequestItems`, collecting `Keys`, `Key`, and `Item` attributes from each table's entry |
| `ExpressionAttributeNames: { "#s": "status" }` | resolves `#alias` placeholders in `ProjectionExpression`, `KeyConditionExpression`, and `UpdateExpression` |
| `TableName` in a local variable, class field (`` `${stage}-orders` ``), or `process.env.ORDERS_TABLE` | resolves template patterns (`{stage}-orders`, paired with CloudFormation `!Sub`) and runtime environment references (`{ORDERS_TABLE}`) |
| project helpers sending `"X-Amz-Target": \`DynamoDB_20120810.${op}\`` | discovers custom SigV4 HTTP helpers automatically and reads `TableName`, `IndexName`, keys, and attributes at each call site |

## Options

```sh
suss extract -f node -f aws-dynamodb=suss.dynamodb.json
```

```json
{
  "requiresImport": ["@acme/aws-signer"]
}
```

`requiresImport` (optional) lists extra module names that admit a file for extraction when call sites to a custom HTTP signing helper don't import `@aws-sdk/lib-dynamodb` or `@aws-sdk/client-dynamodb`. If an older config file still sets `requestFunctions`, suss prints a warning telling you to delete it and keeps going. Any other key in a config file stops the run with an unknown-option error.

## What it can't read

- `FilterExpression` attributes aren't recorded on reads.
- SDK transaction commands (`TransactWriteCommand`, `TransactWriteItemsCommand`, `TransactGetCommand`, and `TransactGetItemsCommand`, which pass `TransactItems` arrays) and AWS SDK v2 calls (`new AWS.DynamoDB.DocumentClient().get(...)`) aren't matched.
- Custom HTTP signing helpers match call sites by function name across relative imports. An unrelated function with the same name in a read file could also match.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-dynamodb.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
