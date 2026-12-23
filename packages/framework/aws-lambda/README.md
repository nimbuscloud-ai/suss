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
| HTTP API and REST API events in the template (TypeScript and JavaScript) | one HTTP route handler per verb and path, paired in `suss check` when the template declares an explicit API Gateway resource (such as `AWS::Serverless::HttpApi` or `AWS::Serverless::Api`) |
| AppSync resolvers routed to a Lambda | one GraphQL resolver per `Query`, `Mutation`, or `Subscription` field across TypeScript, JavaScript, Python, and Ruby |
| SQS, SNS, S3, Schedule, and EventBridge events in the template | binds the handler to that message bus (or `unit:lambda <LogicalId>` when invoked directly by name) |
| `return { statusCode, body }` (inline or via a project response helper) | the HTTP status code and response body shape, unwrapping `JSON.stringify(...)` |
| `return { batchItemFailures }`, returning an object, falling off the end of a non-HTTP handler, or `throw err` | partial batch failures, non-HTTP completion paths, and thrown errors |
| `event.headers`, `event.queryStringParameters`, `event.pathParameters`, `event.body` | which request headers, query parameters, path parameters, and body the handler reads |
| a test on `event.httpMethod`, `event.requestContext.http.method`, `event.routeKey`, `event.resource`, `event.path`, or `event.rawPath` | which of the function's events each response is for, so `suss check` compares a `GET /orders/{id}` client with the responses for that event alone |
| `wrapHandler(fn)` from `@sentry/aws-serverless`, or `@aws-lambda-powertools/` / `aws_lambda_powertools` imports | unwraps Sentry `wrapHandler(fn)` (alongside project wrapper factories) and marks `POWERTOOLS_*` environment variables as read |
| `lambda.send(new InvokeCommand({ FunctionName, Payload }))`, `InvokeAsyncCommand` | a direct Lambda invocation, stripping ARNs to function names and pairing `process.env.*` references in `suss check` when the template sets the variable on the calling function |

A handler can be exported either way, `export const handler` or `exports.handler` and `module.exports = { handler }`. When the template points to a function suss doesn't find, the run prints the template's line:

```text
Not read: template.yaml:14: the function src/orders.handler, because suss didn't find it in src/orders.js. If the file has it, suss can't read the way it's made there, and that's worth reporting.
```

It doesn't print one for a function whose code is inline, in an archive or in S3, or for one without a `Runtime` whose file isn't there.

## Options

This pack doesn't take any options. If an older config file still sets `subjectFactories`, suss prints a warning telling you to delete it and keeps going. Any other key in a config file stops the run with an unknown-option error.

## What it can't read

- Handlers outside a SAM `AWS::Serverless::Function` (`template.yaml`, `template.yml`, `template.json`) or a Serverless Framework file (`serverless.yml`, `serverless.yaml`, `serverless.json`), including plain CloudFormation `AWS::Lambda::Function` resources from CDK synth and Terraform functions, aren't discovered.
- SAM `Events` on the implicit API (without an explicit `AWS::Serverless::HttpApi` or `AWS::Serverless::Api` resource) produce no contract routes to pair against, and catch-all `ANY` routes record the handler as a non-HTTP Lambda entry.
- When one function serves several events, suss can't tell which event a response is for when the test combines two parts of the event, as `` `${event.httpMethod} ${event.resource}` `` and `event.httpMethod ?? event.requestContext.http.method` do. `suss check` then compares a client with the responses for every event, and can report one that belongs to another route.
- Python (`-f aws-lambda-python`) and Ruby (`-f aws-lambda-ruby`) handlers don't parse `{ statusCode, body }` response envelopes into HTTP route bindings, and Python handlers bound to an external adapter call (`handler = Mangum(app)`) or an imported re-export aren't extracted.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aws-lambda.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
