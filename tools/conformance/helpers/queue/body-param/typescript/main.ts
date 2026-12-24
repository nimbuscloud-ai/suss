import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

async function publish(
  queue: string,
  body: Record<string, unknown>,
): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${queue}`,
      MessageBody: JSON.stringify(body),
    }),
  );
}

export async function enqueueOrder(): Promise<void> {
  await publish("orders", { orderId: "o-1", total: 42 });
}

export async function enqueueUser(): Promise<void> {
  await publish("users", { userId: "u-1", active: true });
}
