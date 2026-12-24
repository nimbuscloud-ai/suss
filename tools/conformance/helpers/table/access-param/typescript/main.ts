import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

async function touch(mode: "read" | "write", table: string): Promise<void> {
  if (mode === "write") {
    await doc.send(new PutCommand({ TableName: table, Item: { id: "1" } }));
    return;
  }
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

export async function readOrders(): Promise<void> {
  await touch("read", "orders");
}

export async function writeOrders(): Promise<void> {
  await touch("write", "orders");
}
