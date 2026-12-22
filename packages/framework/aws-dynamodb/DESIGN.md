# Design of `@suss/framework-aws-dynamodb`

The [README](./README.md) lists what this pack reads for DynamoDB services.

## Table name patterns and two-hop resolution

`COMMAND_CALLS` matches any call argument constructed from `@aws-sdk/lib-dynamodb` or `@aws-sdk/client-dynamodb` (`COMMAND: { to: "argument", at: { from: 0 } }`), covering both document clients and raw clients regardless of wrapper method signature.

Data-access classes typically store the command in a local variable and the table name on a constructor field (`this.tableName = \`\${stage}-orders-v1\``). `@suss/recognize` follows the command back to its constructor and the field back to `constructor`, producing `{stage}-orders-v1` (fixed text with deploy-time placeholders). CloudFormation `!Sub '${StageName}-orders-v1'` produces the matching pattern so `@suss/checker` pairs them on their fixed segments, while bare environment references (`process.env.ORDERS_TABLE` -> `{ORDERS_TABLE}`) ground against runtime `envVarValues`. Unresolvable expressions become `null` and don't pair.

## Expression parsers in the pack

While `TableName`, `IndexName`, and `RequestItems` are declarative `ArgumentPick` paths, `ATTRIBUTES` and `KEY_ATTRIBUTES` run pack-supplied `InputRule` callbacks over `ValueOps`:

- `ProjectionExpression`, `KeyConditionExpression`, and `UpdateExpression` (`SET`, `REMOVE`, `ADD`, `DELETE`, including nested paths like `a.b` or `items[0]` and functions like `if_not_exists(a, :x)`) use DynamoDB's own expression grammar alongside `ExpressionAttributeNames` `#alias` lookups.
- Keeping those parsers inside the pack (consuming adapter-agnostic `ValueOps`) avoids embedding DynamoDB expression syntax in `@suss/adapter-typescript`.

## Custom HTTP signing helpers

Edge runtimes sometimes bypass the AWS SDK and post signed JSON directly to DynamoDB. Before extraction, `REQUEST_HELPERS` (`projectHelpers`) scans project files containing `DynamoDB_20120810.` in their text. `requestFunctionOf` inspects each helper's outgoing fetch options for `"X-Amz-Target": \`DynamoDB_20120810.\${opParam}\`` and `body: reqParam` (or `body: JSON.stringify(reqParam)`), compiling a recognizer for that helper name with `WIRE_OPERATIONS` (`GetItem`, `BatchGetItem`, `Query`, `Scan`, `TransactGetItems`, `PutItem`, `UpdateItem`, `DeleteItem`, `BatchWriteItem`, `TransactWriteItems`).

Because callers import project helpers via relative paths that vary by directory depth, the generated recognizer matches on the helper's function name without an import-specifier origin check, and `options.requiresImport` admits caller files that don't import the AWS SDK.

## Partial key contracts

CloudFormation and Terraform DynamoDB table definitions declare partition and sort keys (and secondary index keys under `accessPath`) with `fieldSet: "partial"`. `@suss/checker` verifies key selectors (`boundarySelectorMismatch`) and unused key attributes without flagging non-key item attributes as unknown fields.
