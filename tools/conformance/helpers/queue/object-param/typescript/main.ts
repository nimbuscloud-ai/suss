import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

interface PublishOptions {
  readonly queue: string;
}

async function publish(options: PublishOptions): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${options.queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

export async function orders(): Promise<void> {
  await publish({ queue: "orders" });
}

export async function users(): Promise<void> {
  await publish({ queue: "users" });
}
