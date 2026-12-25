import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function readObject(area: string, kind: string) {
  return s3.send(
    new GetObjectCommand({ Bucket: `${area}-${kind}`, Key: "item.json" }),
  );
}

export async function orderExports() {
  return readObject("orders", "exports");
}

export async function userAvatars() {
  return readObject("users", "avatars");
}
