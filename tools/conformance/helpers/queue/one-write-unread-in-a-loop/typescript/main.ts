import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

export async function orders(given: readonly string[] = []): Promise<void> {
  let queue = "orders";
  for (const next of given) {
    queue = next;
  }
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}
