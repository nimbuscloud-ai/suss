import { AsyncLocalStorage } from "node:async_hooks";

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

const context = new AsyncLocalStorage<string>();

async function loadRow(table: string): Promise<void> {
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

export async function orders(): Promise<void> {
  await loadRow("orders");
}

export async function users(): Promise<void> {
  await context.run("request-1", loadRow, "users");
}
