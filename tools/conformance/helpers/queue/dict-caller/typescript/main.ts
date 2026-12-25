import { SendMessageCommand, SQSClient } from "@aws-sdk/client-sqs";

const sqs = new SQSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18766",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});
const QUEUE_BASE = "http://127.0.0.1:18766/000000000000";

type Action = (queue: string) => Promise<void>;

async function publish(queue: string): Promise<void> {
  await sqs.send(
    new SendMessageCommand({
      QueueUrl: `${QUEUE_BASE}/${queue}`,
      MessageBody: JSON.stringify({ ok: true }),
    }),
  );
}

async function skip(_queue: string): Promise<void> {}

const actions: Record<string, Action> = { publish, skip };

export async function orders(): Promise<void> {
  await publish("orders");
}

export async function users(action: string): Promise<void> {
  await actions[action]("users");
}
