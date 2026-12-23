# @suss/contract-aws-apigateway

Shared AWS API Gateway resource semantics for REST (v1) and HTTP (v2) APIs, used by `@suss/contract-cloudformation` and `@suss/contract-serverless`.

```sh
suss contract --from cloudformation template.yaml -o summaries/cfn.json
```

```ts
import {
  httpApiToSummaries,
  restApiToSummaries,
} from "@suss/contract-aws-apigateway";

const summaries = restApiToSummaries(restApiConfig);
```

## What suss reads

| Configuration setting | suss records |
|---|---|
| `integration.statusCodes` | one response transition per declared backend status |
| authorizer or `apiKeyRequired` | `401` and `403` auth failure transitions |
| `requestValidation` on REST v1 | `400` validation failure transition |
| `throttle` with positive limits | `429` rate-limit transition |
| non-`mock` backend integration | `502` and `504` gateway error transitions |
| `cors` block | `OPTIONS` preflight summary returning `204` |

Multiple settings that produce the same status (such as an authorizer and `apiKeyRequired` both producing `403`) merge into one transition with `metadata.causes` listing each contributor. Generated summaries pair against HTTP clients (`-f fetch`, `-f axios`) in `suss check`.

## Options

This package doesn't have a standalone CLI `--from` flag; `suss contract --from cloudformation` and `suss contract --from serverless` invoke it after normalizing their templates. From Node, `restApiToSummaries(RestApiConfig)` and `httpApiToSummaries(HttpApiConfig)` take normalized API config objects directly.

## What it can't read

- Raw CloudFormation, SAM, Serverless, or Terraform files directly (manifest readers must normalize configs into `RestApiConfig` or `HttpApiConfig` first).
- Empty or `$default` HTTP API route keys, and `502`/`504` transitions on `mock` or `unknown` integrations.
- Per-caller authorization decisions (records that an authorizer can return `401` or `403`, not which callers succeed).

## More

- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-aws-apigateway.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
