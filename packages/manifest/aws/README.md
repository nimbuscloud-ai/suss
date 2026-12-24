# @suss/manifest-aws

Shared CloudFormation and SAM template parser for `@suss/contract-cloudformation`, `@suss/contract-appsync`, `@suss/contract-serverless`, and `@suss/framework-aws-lambda`.

```ts
import {
  loadTemplateTree,
  readServerlessFunctions,
} from "@suss/manifest-aws";

const tree = loadTemplateTree("template.yaml");
```

## What suss reads

| Function | Returns |
|---|---|
| `loadCloudFormationTemplate(file)` | parsed YAML or JSON template with intrinsic tags |
| `loadTemplateTree(file)` | root and local nested stacks with `!Ref` parameters |
| `resourcesWithGlobals(doc)` | SAM functions with `Globals.Function` defaults applied |
| `readServerlessFunctions(doc)` | parsed SAM handler paths, routes, and event triggers |
| `readFunctionCode(resource)` | whether a function's code is in a folder, in the template's folder, built elsewhere, or not in any file |
| `readAppSyncResolvers(doc)` | AppSync resolver-to-Lambda mappings |
| `resolveQueueChannel` / `readEventPattern` | normalized queue names and EventBridge match fields |

## Options

This package is a plain-data parser library without a standalone CLI `-f` or `--from` flag. Consumers pass a file path to `loadTemplateTree(filePath)` (which bounds recursion at `MAX_STACK_DEPTH`) or `loadCloudFormationTemplate(filePath)`.

## What it can't read

- Doesn't emit `BehavioralSummary[]` itself (summary construction stays in `@suss/contract-cloudformation`, `@suss/contract-appsync`, and `@suss/framework-aws-lambda`).
- Doesn't follow nested stacks at `s3://` / `https://` URLs, intrinsic locations, missing local files, or stacks nested deeper than `MAX_STACK_DEPTH` (recorded in `tree.unfollowed`).

## More

- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-manifest-aws.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
