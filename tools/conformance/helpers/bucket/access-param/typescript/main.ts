import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function touch(mode: "read" | "write", bucket: string) {
  if (mode === "write") {
    return s3.send(
      new PutObjectCommand({ Bucket: bucket, Key: "item.json", Body: "{}" }),
    );
  }
  return s3.send(new GetObjectCommand({ Bucket: bucket, Key: "item.json" }));
}

export async function readOrders() {
  return touch("read", "orders-bucket");
}

export async function writeOrders() {
  return touch("write", "orders-bucket");
}
