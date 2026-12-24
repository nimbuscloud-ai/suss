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
  // biome-ignore lint/style/noParameterAssign: the write to the parameter is what this case is for
  table = `app_${table}`;
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

export async function orders(): Promise<void> {
  await loadRow("orders");
}

export async function users(): Promise<void> {
  await loadRow("users");
}
