import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

async function rawPublish(queue: string): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

async function appPublish(name: string): Promise<void> {
  await rawPublish(`app-${name}`);
}

export async function orders(): Promise<void> {
  await appPublish("orders");
}

export async function users(): Promise<void> {
  await appPublish("users");
}
