import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

async function loadRow(name: string): Promise<void> {
  const stage = process.env.STAGE;
  await doc.send(
    new GetCommand({ TableName: `${stage}_${name}`, Key: { id: "1" } }),
  );
}

export async function orders(): Promise<void> {
  await loadRow("orders");
}

export async function users(): Promise<void> {
  await loadRow("users");
}
