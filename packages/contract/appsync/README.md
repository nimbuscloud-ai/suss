# @suss/contract-appsync

Contract reader for [AWS AppSync](https://docs.aws.amazon.com/appsync/) APIs declared in CloudFormation or SAM templates.

```sh
suss contract --from appsync template.yaml -o summaries/appsync.json
suss contract --from graphql-documents src/queries -o summaries/operations.json
suss check --dir summaries/
```

```yaml
Resources:
  Api:
    Type: AWS::AppSync::GraphQLApi
    Properties:
      Name: orders
      AuthenticationType: API_KEY
  Schema:
    Type: AWS::AppSync::GraphQLSchema
    Properties:
      ApiId: !GetAtt Api.ApiId
      Definition: |
        type Order { id: ID!, total: Float! }
        type Query { order(id: ID!): Order }
  OrderResolver:
    Type: AWS::AppSync::Resolver
    Properties:
      ApiId: !GetAtt Api.ApiId
      TypeName: Query
      FieldName: order
      DataSourceName: !Ref OrdersLambda
```

## What suss reads

| You write | suss records |
|---|---|
| `AWS::AppSync::Resolver` | one resolver summary at `gql:Type.field` |
| `AWS::AppSync::GraphQLSchema` | argument and return shapes from inline or local SDL |
| `AWS::Serverless::GraphQLApi` | inline schema, resolvers, functions, and data sources |
| `AWS::CloudFormation::Stack` or `Application` | child stack resources with parent `!Ref` parameters |

Generated summaries pair against GraphQL clients (`-f apollo-client`, `--from graphql-documents`) in `suss check`, and answer `suss ask 'what calls gql:Query.order'`.

## Options

On the CLI, `suss contract --from appsync <template>` accepts `-o <file>` and `--allow-empty`. From Node, `appsyncFileToSummaries(filePath, { source?, baseDir?, projectRoot?, warnings? })` and `appsyncToSummaries(template, { source?, baseDir? })` accept an optional `baseDir` for relative schema paths and a `warnings` array to collect unfollowed nested stacks instead of printing to stderr.

## What it can't read

- VTL mapping templates on raw `AWS::AppSync::Resolver` resources and the JS/VTL code behind SAM resolver `CodeUri` paths aren't opened (`CodeUri` and `Runtime` are recorded as metadata only).
- Resolvers whose `TypeName` or `FieldName` uses an intrinsic such as `!Ref` or `Fn::Join` are skipped, and pipeline `Functions` entries that aren't static references leave the pipeline chain empty.
- Remote `s3://` or `http(s)://` schemas, `!GetAtt Child.Outputs.*` stack outputs, and `AuthenticationType` authorization rules aren't fetched or modeled as transitions.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-appsync.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
