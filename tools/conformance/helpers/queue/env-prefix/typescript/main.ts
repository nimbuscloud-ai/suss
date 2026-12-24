import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

async function publish(name: string): Promise<void> {
  const stage = process.env.STAGE;
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${stage}-${name}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

export async function orders(): Promise<void> {
  await publish("orders");
}

export async function users(): Promise<void> {
  await publish("users");
}
