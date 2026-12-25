import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function readObject(name: string) {
  const stage = process.env.STAGE;
  return s3.send(
    new GetObjectCommand({
      Bucket: `${stage}-${name}`,
      Key: "item.json",
    }),
  );
}

export async function orders() {
  return readObject("orders");
}

export async function users() {
  return readObject("users");
}
