import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";

const doc = DynamoDBDocumentClient.from(
  new DynamoDBClient({
    region: "us-east-1",
    endpoint: "http://127.0.0.1:18767",
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
  }),
);

class TableClient {
  constructor(private readonly prefix: string) {}

  async loadRow(name: string): Promise<void> {
    await doc.send(
      new GetCommand({
        TableName: `${this.prefix}${name}`,
        Key: { id: "1" },
      }),
    );
  }
}

const client = new TableClient("app_");

export async function orders(): Promise<void> {
  await client.loadRow("orders");
}

export async function users(): Promise<void> {
  await client.loadRow("users");
}
