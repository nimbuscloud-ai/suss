import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

async function publish(domain: string, action: string): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${domain}-${action}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

export async function createOrder(): Promise<void> {
  await publish("orders", "create");
}

export async function deleteUser(): Promise<void> {
  await publish("users", "delete");
}
