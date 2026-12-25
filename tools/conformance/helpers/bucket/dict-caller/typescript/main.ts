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

const helpers: Record<string, typeof readObject> = { readObject };

export async function orders() {
  return readObject("orders-bucket");
}

export async function users(name: string) {
  return helpers[name]("users-bucket");
}
