import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

async function loadRow(table: string): Promise<void> {
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

export async function loadItem(isArchived: boolean): Promise<void> {
  let table = "orders";
  if (isArchived) {
    table = "archived_orders";
  }
  await loadRow(table);
}
