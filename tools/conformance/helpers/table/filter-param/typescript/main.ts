import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

async function find(
  table: string,
  filter: Record<string, string>,
): Promise<void> {
  await doc.send(new GetCommand({ TableName: table, Key: filter }));
}

export async function findOrder(): Promise<void> {
  await find("orders", { order_id: "o-1" });
}

export async function findUser(): Promise<void> {
  await find("users", { email: "a@b.c" });
}
