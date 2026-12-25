import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

type Action = (table: string) => Promise<void>;

async function loadRow(table: string): Promise<void> {
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

async function skip(_table: string): Promise<void> {}

const actions: Record<string, Action> = { load: loadRow, skip };

export async function orders(): Promise<void> {
  await loadRow("orders");
}

export async function users(action: string): Promise<void> {
  await actions[action]("users");
}
