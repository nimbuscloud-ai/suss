import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function readObject(bucket: string) {
  return s3.send(new GetObjectCommand({ Bucket: bucket, Key: "item.json" }));
}

export async function orders() {
  return readObject("orders-bucket");
}

export async function users() {
  const args = ["users-bucket"] as const;
  return readObject(...args);
}
