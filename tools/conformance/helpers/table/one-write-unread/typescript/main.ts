import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

export async function orders(given?: string): Promise<void> {
  let table = "orders";
  if (given) {
    table = given;
  }
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}
