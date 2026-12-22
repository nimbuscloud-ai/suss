# Design of `@suss/framework-aws-lambda`

The [README](./README.md) lists what this pack reads for AWS Lambda projects.

## Manifest discovery and cache inputs

Unlike web framework packs that discover routes from code calls, `awsLambdaFramework` uses a `manifest` discovery pattern (`templatesForFiles` and `handlersForFile` in `templateIndex.ts`):

- **Template search and Serverless translation**: for each source file, the pack walks upward to the nearest SAM template (`template.yaml`, `template.yml`, `template.json`) or Serverless Framework manifest (`serverless.yml`, `serverless.yaml`, `serverless.json`), preferring SAM when both sit in one directory. Serverless Framework files are translated into SAM resources via `@suss/contract-serverless` (`translateService`) so function logical IDs match the declared contract side. Nested CloudFormation stacks are loaded through `@suss/manifest-aws` (`loadTemplateTree`), qualifying child logical IDs by stack path.
- **Manifest gating without `requiresImport`**: `requiresImport` is empty on purpose. Plain JavaScript handlers don't import types from `aws-lambda`; gating on `aws-lambda` would miss JavaScript Lambdas. The template acts as the gate by naming the exact module and export in `CodeUri` and `Handler`.
- **Cache invalidation**: `discoveryInputs: templatesForFiles` hashes every root and nested template document (including broken or missing child stack paths) into the extraction cache key so editing a template invalidates cached summaries on the next run.

## HTTP vs non-HTTP terminals and queue pairing

A single Lambda export can back HTTP routes, AppSync fields, and asynchronous event sources. `typescriptUnits` separates them:

- **HTTP route units** use `HTTP_TERMINALS` (`return { statusCode, body }` with `unwrapJsonStringify: true`, `return { batchItemFailures }`, and `throw`). When a handler delegates response construction to a project helper (`return json(200, order)` or `return json(order, 200)`), `@suss/adapter-typescript` follows the call and maps helper parameters to `statusCode` and `body`. Keeping bare `returnShape` off `HTTP_TERMINALS` preserves unread-return gaps on malformed HTTP responses. `ANY` routes are omitted from HTTP route units because one REST binding can't represent every verb.
- **Non-HTTP accounting units** (`recognized-not-http`) cover SQS, SNS, S3, Schedule, EventBridge, and `ANY` events (plus handlers without declared events), using `NON_HTTP_TERMINALS` so plain returned objects and function fallthroughs (which acknowledge queue batches) produce transitions. When every event on the handler maps to a single bus (`aws_sqs`, `aws.sns`, `s3`, or `eventbridge`), `channelInfo` records that bus with `channel: null`, and `withDeclaredDelivery` in `@suss/behavioral-ir` joins it with the CloudFormation event-source summary by deployable unit. That join replaced the retired `subjectFactories` option, which bound consumers to message subjects rather than queues and prevented queue-level pairing.

## Direct Lambda invocations

`invokeDeclarations()` in `invokes.ts` uses `unitInvokes` from `@suss/recognize` to match `InvokeCommand` (`Payload`) and `InvokeAsyncCommand` (`InvokeArgs`) from `@aws-sdk/client-lambda`. Full or partial ARNs in `FunctionName` are trimmed to the function name so environment-specific account and region segments don't block pairing. When `FunctionName` reads `process.env.WORKER_FN`, `deployedRefs` in `@suss/behavioral-ir` resolves `WORKER_FN` through the caller Lambda's `Environment.Variables` (`!Ref` or `!GetAtt`) to the target function's logical ID.

## Python and Ruby handler entry points

`awsLambdaPython` (`-f aws-lambda-python`) and `awsLambdaRuby` (`-f aws-lambda-ruby`) feed `pythonHandlerEntries` and `rubyHandlerEntries` into `declaredDiscovery`. Dotted Python module paths (`orders.app.handler` -> `orders/app.py::handler`, including same-file aliases `handler = run_nightly`) and Ruby singleton class paths (`app.Billing::Handler.process` -> `Billing::Handler.process` in `app.rb`) create `handler` summaries stamped with their `deployableUnit` (`lambda`) and start the call-graph walk. AppSync root fields (`Query`, `Mutation`, `Subscription`) receive `graphql-resolver` bindings over `aws-https`, while HTTP envelope extraction isn't implemented yet in the Python or Ruby adapters.
