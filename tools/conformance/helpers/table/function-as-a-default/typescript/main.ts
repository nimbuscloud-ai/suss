import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

async function plain(table: string): Promise<void> {
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

async function archived(table: string): Promise<void> {
  await doc.send(
    new GetCommand({ TableName: `archive_${table}`, Key: { id: "1" } }),
  );
}

async function withDefault(
  table: string,
  fn: (name: string) => Promise<void> = plain,
): Promise<void> {
  await fn(table);
}

export async function orders(): Promise<void> {
  await withDefault("orders");
}

export async function users(): Promise<void> {
  await withDefault("users", archived);
}
