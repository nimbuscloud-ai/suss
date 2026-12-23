# @suss/terraform-aws

AWS provider resource definitions (`>=4 <7`) for `@suss/contract-terraform`, loaded automatically by `suss contract --from terraform`.

```sh
suss contract --from terraform infra/terraform -o summaries/infra.json
suss check --dir summaries/
```

```ts
import { terraformFileToSummaries } from "@suss/contract-terraform";
import { awsTerraform } from "@suss/terraform-aws";

const summaries = terraformFileToSummaries("infra/terraform/dynamodb", {
  packs: [awsTerraform()],
});
```

## What suss reads

| Resource | suss records |
|---|---|
| `aws_dynamodb_table` | `aws.dynamodb` table and secondary index boundaries |
| `aws_s3_bucket` | `s3` bucket store |
| `aws_rds_cluster`, `aws_db_instance` | `postgresql` or `mysql` store from `engine` |
| `aws_elasticache_cluster`, `aws_elasticache_replication_group` | `redis` store |
| `aws_sqs_queue`, `aws_sns_topic`, `aws_cloudwatch_event_bus` | SQS, SNS, or EventBridge channel |
| `aws_kinesis_stream`, `aws_kinesis_firehose_delivery_stream` | Kinesis or Firehose stream channel |
| `aws_cloudwatch_log_metric_filter` | `cloudwatch` metric provider |
| `aws_cloudwatch_metric_alarm` | `cloudwatch` metric alarm consumer |
| `aws_lambda_function`, `aws_ecs_task_definition` | deployable unit with env vars and entry point |

## Options

This pack doesn't take any options. Entries match provider version pins in `required_providers` against `>=4 <7` (configurations without a version pin match every entry).

## What it can't read

- Networking and IAM resources (`aws_iam_policy`, subnets, security groups), bucket admin resources (`aws_s3_bucket_versioning`, `aws_s3_bucket_lifecycle_configuration`), `aws_rds_cluster_instance`, and `aws_mq_broker`.
- Table or key-namespace names inside RDS, ElastiCache, or Kinesis (those declare the store or channel without claiming specific table accesses).
- Alarm `metric_query` blocks, percentile `extended_statistic` (`pNN.NN`) reductions, secret contents, or source directories for `filename` / `s3_key` / container images without `--code-scope`.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-terraform-aws.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
