import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

async function listPrefix(bucket: string, prefix: string) {
  return s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
}

export async function listOrders() {
  return listPrefix("archive-bucket", "orders/");
}

export async function listUsers() {
  return listPrefix("archive-bucket", "users/");
}
