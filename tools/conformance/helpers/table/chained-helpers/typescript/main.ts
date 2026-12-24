import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

async function rawLoad(table: string): Promise<void> {
  await doc.send(new GetCommand({ TableName: table, Key: { id: "1" } }));
}

async function appLoad(name: string): Promise<void> {
  await rawLoad(`app_${name}`);
}

export async function orders(): Promise<void> {
  await appLoad("orders");
}

export async function users(): Promise<void> {
  await appLoad("users");
}
