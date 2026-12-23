# @suss/framework-aws-ssm

Storage pack for [AWS Systems Manager Parameter Store](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/ssm/) (`@aws-sdk/client-ssm`) in TypeScript and JavaScript.

```sh
suss extract -f node -f aws-ssm
```

Pass `-f aws-ssm` alongside `-f aws-lambda`, a route pack (such as `-f hono` or `-f express`), or `-f node` to attach parameter reads and writes to your handlers and functions.

```ts
import {
  GetParameterCommand,
  PutParameterCommand,
  SSMClient,
} from "@aws-sdk/client-ssm";

const ssm = new SSMClient({});

export async function updateDbHost(host: string) {
  const previous = await ssm.send(
    new GetParameterCommand({ Name: "/prod/db/host", WithDecryption: true }),
  );
  await ssm.send(
    new PutParameterCommand({ Name: "/prod/db/host", Value: host, Type: "String" }),
  );
  return previous;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `GetParameterCommand({ Name })` | a read on `aws.ssm:<Name>` |
| `GetParametersCommand({ Names })` | one read per parameter in `Names` when the array resolves statically, or one unnamed read on `aws.ssm` when built at runtime |
| `PutParameterCommand({ Name })`, `DeleteParameterCommand({ Name })` | a write on `aws.ssm:<Name>` |
| `DeleteParametersCommand({ Names })` | one write per parameter in `Names` (or one unnamed write when the list isn't static) |
| `Name: process.env.DB_HOST_PARAM` | records `{DB_HOST_PARAM}` as the parameter reference alongside a `runtime-config` read of `DB_HOST_PARAM` |

Recorded accesses answer `suss ask 'what reads aws.ssm:/prod/db/host'` and `suss ask 'what writes aws.ssm:/prod/db/host'`.

## Options

This pack doesn't take any options.

## What it can't read

- `GetParametersByPathCommand` isn't matched because `Path` addresses a hierarchy prefix rather than a single parameter name.
- Metadata commands (`DescribeParametersCommand`, `GetParameterHistoryCommand`, `AddTagsToResourceCommand`) and AWS SDK v2 calls (`new AWS.SSM().getParameter(...)`) aren't matched.
- Terraform and CloudFormation contract readers don't emit `aws.ssm` provider summaries yet, and `suss check` doesn't compare parameter names against deployment templates.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-ssm.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
