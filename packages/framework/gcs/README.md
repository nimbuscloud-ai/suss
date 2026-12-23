# @suss/framework-gcs

Storage pack for [Google Cloud Storage](https://cloud.google.com/nodejs/docs/reference/storage/latest) (`@google-cloud/storage`) in TypeScript and JavaScript.

```sh
suss extract -f node -f gcs
```

Pass `-f gcs` alongside a route pack (such as `-f hono` or `-f express`) or `-f node` to attach bucket reads and writes to your handlers and functions.

```ts
import { Storage } from "@google-cloud/storage";

const storage = new Storage();

export async function archiveReport(id: string, pdf: Buffer) {
  const bucket = storage.bucket("reports-prod");
  await bucket.file(`reports/${id}.pdf`).save(pdf);
  return bucket.file(`reports/${id}.pdf`).getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + 900_000,
  });
}
```

## What suss reads

| You write | suss records |
|---|---|
| `.download()`, `.createReadStream()`, `.getMetadata()`, `.exists()`, `.isPublic()` on `storage.bucket(name).file(path)` | a read on `gcs:<name>` with the addressed object path (`reports/{id}.pdf` for template strings) |
| `storage.bucket(name).getFiles(...)` | a read on `gcs:<name>` at the bucket level |
| `.save(...)`, `.createWriteStream(...)`, `.delete()`, `.copy(...)`, `.move(...)`, `.rename(...)`, `.setMetadata(...)`, `.makePublic()`, `.makePrivate()`, or `bucket.upload(...)` | a write on `gcs:<name>` (recording the `.file(path)` object path when called on a `File`) |
| `.getSignedUrl({ action })` | a write when `action` is `"write"`, `"delete"`, or `"resumable"`, and a read when `action` is `"read"` or omitted |
| `storage.bucket(...)` kept in a variable, constructor field (`` `${stage}-raw` ``), or project helper parameter | traces the bucket receiver back to its declaration (`{stage}-raw`, or `{bucketName}` grounded when callers in the run pass a literal bucket name) |

Extracted accesses pair with `google_storage_bucket` resources from `suss contract --from terraform` in `suss check`, and answer `suss ask 'what reads gcs:reports-prod'` and `suss ask 'what writes gcs:reports-prod'`.

## Options

This pack doesn't take any options.

## What it can't read

- `@google-cloud/storage` type declarations must be installed in `node_modules` so suss can verify that `bucket`, `file`, and terminal methods belong to the library rather than project code.
- Bucket and file methods outside the list above (such as `deleteFiles`, `combine`, `createResumableUpload`, and `setStorageClass`) aren't matched, and `copy` or `move` records only the source `File` receiver's bucket rather than the destination argument.
- When a bucket name comes from a parameter whose callers aren't in the extracted summaries, the access stays parameterized (`gcs:{loc.bucket}`) and doesn't pair with a concrete bucket name.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-gcs.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
