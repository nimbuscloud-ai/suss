# @suss/contract-serverless

Contract reader for [Serverless Framework](https://www.serverless.com/framework/docs) service files (`serverless.yml`, `serverless.yaml`, or `serverless.json`).

```sh
suss contract --from serverless serverless.yml -o summaries/sls.json
suss extract -f aws-lambda -f aws-sqs -f node -o summaries/code.json
suss check --dir summaries/
```

```yaml
service: orders
provider:
  name: aws
  runtime: nodejs20.x
  environment:
    ORDERS_TABLE: prod-orders
functions:
  createOrder:
    handler: src/handlers/createOrder.handler
    events:
      - httpApi: POST /api/orders
  processOrders:
    handler: src/handlers/processOrders.handler
    events:
      - sqs:
          arn: ${env:AUDIT_QUEUE_ARN}
```

## What suss reads

| You write | suss records |
|---|---|
| `provider.runtime` and `provider.environment` | service-wide Lambda defaults inherited by functions |
| `functions.<name>` | deployable function unit with handler entry and env vars |
| `events[].httpApi` and `events[].http` | API Gateway HTTP route summaries |
| `events[].sqs` and `events[].sns` | queue and topic consumer bindings |
| `events[].schedule` and `events[].eventBridge` | scheduled invocation and EventBridge rule bindings |
| `resources.Resources` | CloudFormation resource summaries |
| `${self:...}` | value resolved inside the service file |
| `${env:...}`, `${opt:...}`, `${cf:...}`, `${ssm:...}` | symbolic deploy-time reference |

Generated summaries pair against AWS code packs (`-f aws-lambda`, `-f aws-sqs`, `-f aws-sns`, `-f aws-eventbridge`, `-f aws-dynamodb`, `-f node`) and HTTP clients (`-f fetch`, `-f axios`) in `suss check`, and answer `suss ask 'what calls POST /api/orders'`.

## Options

On the CLI, `suss contract --from serverless <file-or-dir>` accepts `-o <file>` and `--allow-empty`. From Node, `serverlessFileToSummaries(servicePath, { source?, projectRoot?, onUnread? })` and `serverlessToSummaries(document, { source?, onUnread? })` accept an `onUnread` callback to collect skipped wiring instead of printing to stderr.

## What it can't read

- Programmatic `serverless.ts` or `serverless.js` files aren't executed (when a directory contains both a parseable file and a `.ts`/`.js` file, the parseable file is read; otherwise the reader reports the program file and exits).
- Serverless plugins, `package.individually` scopes, per-stage overrides, and event kinds outside `httpApi`, `http`, `sqs`, `sns`, `schedule`, and `eventBridge` (such as `kinesis`, `alb`, `websocket`, or `cognitoUserPool`) aren't translated.
- HTTP routes whose method or path depends on a deploy-time variable are skipped, and EventBridge rules in `resources:` aren't cross-linked to `events[].sqs` consumers.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-serverless.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
