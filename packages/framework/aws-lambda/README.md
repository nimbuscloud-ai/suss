# @suss/framework-aws-lambda

Framework pack for AWS Lambda handlers in TypeScript, JavaScript, Python, and Ruby.

```sh
suss extract -f aws-lambda
```

Use `-f aws-lambda` for TypeScript and JavaScript, `--lang python -f aws-lambda-python` for Python, or `--lang ruby -f aws-lambda-ruby` for Ruby. Pass AWS service packs such as `-f aws-sqs`, `-f aws-sns`, `-f aws-eventbridge`, `-f aws-dynamodb`, or `-f aws-s3` alongside `-f aws-lambda` to record SDK calls inside your handlers.

```ts
import type { APIGatewayProxyEventV2 } from "aws-lambda";

export const handler = async (event: APIGatewayProxyEventV2) => {
  const id = event.pathParameters?.id;
  if (!id) {
    return { statusCode: 400, body: JSON.stringify({ error: "missing id" }) };
  }
  return { statusCode: 200, body: JSON.stringify({ id }) };
};
```

## What suss reads

| You write | suss records |
|---|---|
| `Handler` in `template.yaml` or `serverless.yml` (including nested stacks) | discovers each handler in TypeScript or JavaScript (`orders.handler`), Python (`orders.app.handler`), and Ruby (`src/orders.handler` or `app.Billing::Handler.process`) |
| HTTP API and REST API events in the template (TypeScript and JavaScript) | one HTTP route handler per verb and path, paired against the template's declared routes in `suss check` |
| AppSync resolvers routed to a Lambda | one GraphQL resolver per `Query`, `Mutation`, or `Subscription` field across TypeScript, JavaScript, Python, and Ruby |
| SQS, SNS, S3, Schedule, and EventBridge events in the template | binds the handler to that message bus (or `unit:lambda <LogicalId>` when invoked directly by name) |
| `return { statusCode, body }` (inline or via a project response helper) | the HTTP status code and response body shape, unwrapping `JSON.stringify(...)` |
| `return { batchItemFailures }`, returning an object, falling off the end of a non-HTTP handler, or `throw err` | partial batch failures, non-HTTP completion paths, and thrown errors |
| `event.headers`, `event.queryStringParameters`, `event.pathParameters`, `event.body` | which request headers, query parameters, path parameters, and body the handler reads |
| `wrapHandler(fn)` from `@sentry/aws-serverless` and `@aws-lambda-powertools/` (or `aws_lambda_powertools`) | unwraps Sentry handlers (alongside project wrapper factories) and marks `POWERTOOLS_*` environment variables as read |
| `lambda.send(new InvokeCommand({ FunctionName, Payload }))`, `InvokeAsyncCommand` | a direct Lambda invocation, stripping ARNs to function names and resolving `process.env.*` references through the caller's `Environment` block |

## Options

This pack doesn't take any options. If an older config file still sets `subjectFactories`, suss prints a warning telling you to delete it and keeps going. Any other key in a config file stops the run with an unknown-option error.

## What it can't read

- Handlers without an ancestor SAM template (`template.yaml`, `template.yml`, `template.json`) or Serverless Framework file (`serverless.yml`, `serverless.yaml`, `serverless.json`), such as CDK or Terraform functions without a synthesized SAM template, aren't discovered.
- Catch-all `ANY` HTTP routes in a template don't produce an HTTP route summary on the code side; the handler is recorded as a non-HTTP Lambda entry instead.
- Python (`-f aws-lambda-python`) and Ruby (`-f aws-lambda-ruby`) handlers don't yet parse `{ statusCode, body }` response envelopes into HTTP route bindings, and Python handlers bound to a call or re-export (`handler = Mangum(app)`) aren't extracted.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-lambda.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
