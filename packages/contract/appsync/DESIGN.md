# @suss/contract-appsync design notes

Internal model and summary layout produced by `@suss/contract-appsync`.

## Summary layout

The reader emits one `resolver`-kind summary per resolver and one `library`-kind summary per API whose SDL resolved.

Each resolver summary includes:

- `identity.name` set to `Type.field` and a `graphql-resolver` boundary binding with `transport: "aws-https"` and `recognition: "appsync"`.
- Parameter inputs from the SDL field's arguments, each with `role: "args"` and the converted `TypeShape`.
- Two transitions: a default success transition returning the field's declared shape (or `unknown` when the SDL doesn't declare the field, with `schemaMatched: false`), and a throw transition for the GraphQL `errors[]` path gated by `aws:appsync:resolver-error`.
- `metadata.appsync` holding the API logical ID and name, data source logical ID, Lambda function logical ID behind that data source, resolver kind (`UNIT` or `PIPELINE`), authentication type, SAM `CodeUri` and runtime (when present), `schemaMatched`, `schemaSource`, and ordered `pipelineFunctions` steps for pipeline resolvers.

The `library` summary stores the API's SDL under `metadata.graphql.schemaSdl` with `boundaryBinding: null`. Resolvers link to it through `metadata.sourceDocument` so the checker can resolve nested field selections against the schema.

## Schema resolution and nested stacks

- Data source types normalize from `AWS_LAMBDA`, `AMAZON_DYNAMODB`, `AMAZON_ELASTICSEARCH`, `AMAZON_OPENSEARCH_SERVICE`, `HTTP`, `RELATIONAL_DATABASE`, `AMAZON_EVENTBRIDGE`, and `NONE`, falling back to `"unknown"`.
- Remote `s3://` or `http(s)://` schema locations, missing local files, and intrinsic locations are recorded under `metadata.appsync.schemaSource` with `status: "unresolved"` and `reason`.
- Child templates embedded via `AWS::CloudFormation::Stack` or `AWS::Serverless::Application` are loaded through `@suss/manifest-aws`, prefixing logical IDs with the stack path (such as `DirectoryStack/DirectoryFunction`) and resolving parent-passed `!Ref` parameters.

## Package dependencies

Depends on `@suss/behavioral-ir`, `@suss/contract-graphql` (for SDL parsing, type conversion, and loading external schema files), `@suss/manifest-aws` (for CloudFormation/SAM template trees and YAML intrinsic tags), and `graphql`.
