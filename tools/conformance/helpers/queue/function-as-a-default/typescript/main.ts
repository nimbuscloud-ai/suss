import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

async function plain(queue: string): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

async function prefixed(queue: string): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/v2-${queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

async function withDefault(
  queue: string,
  fn: (name: string) => Promise<void> = plain,
): Promise<void> {
  await fn(queue);
}

export async function orders(): Promise<void> {
  await withDefault("orders");
}

export async function users(): Promise<void> {
  await withDefault("users", prefixed);
}
