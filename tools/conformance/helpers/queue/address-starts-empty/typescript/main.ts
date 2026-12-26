import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

export async function orders(ready: boolean): Promise<void> {
  let queueUrl: string | null = null;
  if (ready) {
    queueUrl = `${QUEUE_BASE}/orders`;
  }
  if (queueUrl) {
    await sqs.send(
      new SendMessageCommand({
        QueueUrl: queueUrl,
        MessageBody: JSON.stringify({ ok: true }),
      }),
    );
  }
}
