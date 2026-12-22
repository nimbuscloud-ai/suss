# @suss/framework-aws-secrets-manager

Storage pack for [AWS Secrets Manager](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/secrets-manager/) (`@aws-sdk/client-secrets-manager`) in TypeScript and JavaScript.

```sh
suss extract -f node -f aws-secrets-manager
```

Pass `-f aws-secrets-manager` alongside `-f aws-lambda`, a route pack (such as `-f hono` or `-f express`), or `-f node` to attach secret reads and writes to your handlers and functions.

```ts
import {
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";

const secrets = new SecretsManagerClient({});

export async function rotateApiKey(nextValue: string) {
  const current = await secrets.send(
    new GetSecretValueCommand({ SecretId: "prod/api/key" }),
  );
  await secrets.send(
    new PutSecretValueCommand({ SecretId: "prod/api/key", SecretString: nextValue }),
  );
  return current;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `GetSecretValueCommand({ SecretId })` | a read on `aws.secretsmanager:<SecretId>` |
| `BatchGetSecretValueCommand({ SecretIdList })` | one read per secret in `SecretIdList` when the list resolves statically, or one unnamed read on `aws.secretsmanager` when built at runtime |
| `CreateSecretCommand({ Name })` | a write on `aws.secretsmanager:<Name>` |
| `PutSecretValueCommand`, `UpdateSecretCommand`, `DeleteSecretCommand` | a write on `aws.secretsmanager:<SecretId>` |
| `SecretId: process.env.DB_SECRET_ID` | records `{DB_SECRET_ID}` as the secret reference alongside a `runtime-config` read of `DB_SECRET_ID` |

Recorded accesses answer `suss ask 'what reads aws.secretsmanager:prod/api/key'` and `suss ask 'what writes aws.secretsmanager:prod/api/key'`.

## Options

This pack doesn't take any options.

## What it can't read

- Secrets are treated as opaque blobs without internal JSON key tracking.
- Lifecycle and metadata commands outside the six above (`RotateSecretCommand`, `RestoreSecretCommand`, `DescribeSecretCommand`, `ListSecretsCommand`, `TagResourceCommand`) and AWS SDK v2 calls (`new AWS.SecretsManager().getSecretValue(...)`) aren't matched.
- Terraform and CloudFormation contract readers don't emit `aws.secretsmanager` provider summaries yet, and `suss check` doesn't compare secret names against deployment templates.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-secrets-manager.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
