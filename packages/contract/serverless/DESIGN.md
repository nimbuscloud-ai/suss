# @suss/contract-serverless design notes

How `@suss/contract-serverless` translates Serverless Framework service files into behavioral summaries.

## SAM translation

Serverless Framework compiles a service file into a single CloudFormation stack. Rather than duplicating summary builders, this reader rewrites the service into SAM resources and delegates to `@suss/contract-cloudformation` with `recognition: "serverless"`:

- `provider.runtime` and `provider.environment` become `Globals.Function.Runtime` and `Globals.Function.Environment`, giving inherited variables `globals` provenance.
- Each entry under `functions.<name>` becomes an `AWS::Serverless::Function` keyed by `<name>`, with `CodeUri: "."` and `codeScope` workspace set from the service directory.
- `events[].httpApi` and `events[].http` become `HttpApi` and `Api` SAM events, with implicit `AWS::Serverless::HttpApi` or `AWS::Serverless::Api` resources added when referenced.
- `events[].sqs`, `events[].sns`, `events[].schedule`, and `events[].eventBridge` map onto their corresponding SAM `Events` entries.

## Two provenance labels for one stack

The translated functions block and the `resources.Resources` block deploy into one stack, but get distinct provenance labels using the nested-stack convention:

- `serverless:<file>` for the functions block.
- `serverless:<file>#resources` for the `resources.Resources` block.

Keeping the prefix before `#` identical lets flow analysis scope both documents to the same service while distinguishing which block declared each resource.

## Variable resolution

`createVariableResolver` resolves `${self:...}` references (with fallbacks) against the document before translation. Deploy-time references (`env:`, `opt:`, `cf:`, `ssm:`, `param:`, `file(...)`, or plugin sources) keep their symbolic token (such as `env:AUDIT_QUEUE_ARN`) for queue and topic bindings, while CloudFormation intrinsics like `${AWS::Region}` inside `Fn::Sub` pass through unchanged.

An environment variable keeps the whole reference, as in `orders-${opt:stage}`. The CloudFormation reader then records the value with a hole, `orders-{opt:stage}`, which is also how the Terraform reader writes it. Without the braces, `STAGE: ${opt:stage}` would look like a stage called `opt:stage`.

`${self:provider.stage}` is the stage the file gives, also when somebody deploys with `--stage`. The framework reads `self:` from the file as written, and `${sls:stage}` is the reference that follows the option.

## Package dependencies

Depends on `@suss/contract-cloudformation`, `@suss/manifest-aws`, `@suss/behavioral-ir`, and `yaml`.
