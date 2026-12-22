# @suss/framework-aws-s3

Storage pack for [Amazon S3](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/s3/) (`@aws-sdk/client-s3`) object operations in TypeScript and JavaScript.

```sh
suss extract -f node -f aws-s3
```

Pass `-f aws-s3` alongside `-f aws-lambda`, a route pack (such as `-f express` or `-f fastify`), or `-f node` to attach S3 bucket reads and writes to your handlers and functions.

```ts
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const s3 = new S3Client({});
const bucket = process.env.INVOICES_BUCKET ?? "invoices-prod";

export async function storeInvoice(tenantId: string, id: string, pdf: Uint8Array) {
  const key = `invoices/${tenantId}/${id}.pdf`;
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: pdf }));
  return getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }));
}
```

## What suss reads

| You write | suss records |
|---|---|
| `GetObjectCommand`, `HeadObjectCommand`, `ListObjectsV2Command`, `ListObjectsCommand` | a read on `Bucket`, recording `Key` (or `Prefix` on listing commands) as the addressed object path |
| `PutObjectCommand`, `DeleteObjectCommand`, `DeleteObjectsCommand`, `CopyObjectCommand` | a write on `Bucket`, recording `Key` when present |
| `CreateMultipartUploadCommand`, `UploadPartCommand`, `CompleteMultipartUploadCommand`, `AbortMultipartUploadCommand` | a write on `Bucket` and `Key` for each command in a multipart upload |
| `s3.send(command)` or `getSignedUrl(s3, command)` | matches any call receiving an `@aws-sdk/client-s3` command instance (once per command, including project re-exports and local variables) |
| `Bucket` in a class field, template (`` `${stage}-media` ``), fallback (`?? "invoices-prod"`), or `process.env.MEDIA_BUCKET` | resolves template bucket patterns (`{stage}-media`), fallback literals, and runtime environment references (`{MEDIA_BUCKET}`, grounded against deployment config in `suss check`) |
| `` Key: `invoices/${tenantId}/${id}.pdf` `` | records template keys as `invoices/{tenantId}/{id}.pdf` |

## Options

This pack doesn't take any options.

## What it can't read

- Helpers that don't take an `@aws-sdk/client-s3` command instance, such as `new Upload({ client, params }).done()` from `@aws-sdk/lib-storage` or `createPresignedPost(...)` from `@aws-sdk/s3-presigned-post`, aren't matched.
- `DeleteObjectsCommand({ Bucket, Delete: { Objects } })` records the write on `Bucket` without individual keys from `Delete.Objects`, and `CopyObjectCommand` records the destination `Bucket` without recording a read on `CopySource`.
- AWS SDK v2 calls (`new AWS.S3().getObject(...).promise()`) aren't read.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-s3.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
