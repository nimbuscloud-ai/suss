import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function fetchObject(bucket: string) {
  return s3.send(new GetObjectCommand({ Bucket: bucket, Key: "item.json" }));
}

async function readObject(name: string) {
  return fetchObject(`app-${name}`);
}

export async function orders() {
  return readObject("orders");
}

export async function users() {
  return readObject("users");
}
