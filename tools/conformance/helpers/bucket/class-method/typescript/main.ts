import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";

const s3 = new S3Client({
  region: "us-east-1",
  endpoint: "http://127.0.0.1:18769",
  forcePathStyle: true,
  credentials: { accessKeyId: "test", secretAccessKey: "test" },
});

class BucketStore {
  async readObject(bucket: string) {
    return s3.send(new GetObjectCommand({ Bucket: bucket, Key: "item.json" }));
  }
}

const store = new BucketStore();

export async function orders() {
  return store.readObject("orders-bucket");
}

export async function users() {
  return store.readObject("users-bucket");
}
