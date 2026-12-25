import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";

const TOPIC_PREFIX = "arn:aws:sns:us-east-1:000000000000:";
const sns = new SNSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18770",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function publish(domain: string, event: string) {
  return sns.send(
    new PublishCommand({
      TopicArn: `${TOPIC_PREFIX}${domain}-${event}`,
      Message: JSON.stringify({ ok: true }),
    }),
  );
}

export async function orderCreated() {
  return publish("orders", "created");
}

export async function userDeleted() {
  return publish("users", "deleted");
}
