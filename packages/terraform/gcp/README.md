# @suss/terraform-gcp

Google Cloud provider resource definitions (`>=4 <8`) for `@suss/contract-terraform`, loaded automatically by `suss contract --from terraform`.

```sh
suss contract --from terraform infra/terraform -o summaries/infra.json
suss check --dir summaries/
```

```ts
import { terraformFileToSummaries } from "@suss/contract-terraform";
import { googleTerraform } from "@suss/terraform-gcp";

const summaries = terraformFileToSummaries("infra/terraform/monitoring", {
  packs: [googleTerraform()],
});
```

## What suss reads

| Resource | suss records |
|---|---|
| `google_storage_bucket` | `gcs` bucket store |
| `google_bigquery_dataset`, `google_bigquery_table` | `gcp.bigquery` dataset and typed table schema |
| `google_bigtable_table` | `gcp.bigtable` table store |
| `google_sql_database_instance`, `google_redis_instance` | Cloud SQL or Memorystore store declaration |
| `google_spanner_database`, `google_firestore_database` | Spanner or native Firestore store declaration |
| `google_pubsub_topic`, `google_pubsub_subscription` | `gcp_pubsub` topic or subscription channel |
| `google_logging_metric` | `cloud-monitoring` metric provider |
| `google_monitoring_alert_policy` | alert consumer checked against the metric's value shape |
| `google_cloud_run_v2_service`, `google_cloud_run_v2_job` | Cloud Run deployable unit with container env vars |
| `google_cloudfunctions2_function` | Cloud Functions deployable unit with entry point and env vars |

## Options

This pack doesn't take any options. Entries match provider version pins in `required_providers` against `>=4 <8` (configurations without a version pin match every entry).

## What it can't read

- Table or key-namespace names inside Cloud SQL, Memorystore Redis, Spanner `ddl`, or Firestore collections, as well as `google_sql_database` (which reads its engine from the parent instance) and Datastore-mode Firestore databases.
- Platform-published metrics (such as `run.googleapis.com/request_latencies`), `BOOL`/`STRING`/`MONEY` metric value types, SLO burn-rate call conditions without a `metric.type`, and `google_monitoring_uptime_check_config`.
- BigQuery schemas loaded from external files or variables, or container source directories without `--code-scope`.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-terraform-gcp.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
