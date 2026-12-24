import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

async function publish(queue = "orders"): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

export async function defaultOrders(): Promise<void> {
  await publish();
}

export async function users(): Promise<void> {
  await publish("users");
}
