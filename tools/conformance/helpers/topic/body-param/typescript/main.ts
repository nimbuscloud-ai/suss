import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";

const TOPIC_PREFIX = "arn:aws:sns:us-east-1:000000000000:";
const sns = new SNSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18770",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function publish(topic: string, payload: Record<string, unknown>) {
  return sns.send(
    new PublishCommand({
      TopicArn: `${TOPIC_PREFIX}${topic}`,
      Message: JSON.stringify(payload),
    }),
  );
}

export async function publishOrder() {
  return publish("orders", { orderId: "1", total: 10 });
}

export async function publishUser() {
  return publish("users", { active: true, userId: "2" });
}
