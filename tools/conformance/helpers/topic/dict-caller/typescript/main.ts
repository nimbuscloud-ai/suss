import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";

const TOPIC_PREFIX = "arn:aws:sns:us-east-1:000000000000:";
const sns = new SNSClient({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18770",
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function publish(topic: string) {
  return sns.send(
    new PublishCommand({
      TopicArn: `${TOPIC_PREFIX}${topic}`,
      Message: JSON.stringify({ ok: true }),
    }),
  );
}

const helpers: Record<string, typeof publish> = { publish };

export async function orders() {
  return publish("orders");
}

export async function users(name: string) {
  return helpers[name]("users");
}
