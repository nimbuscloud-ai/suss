# @suss/framework-bigquery

Storage pack for [Google BigQuery](https://cloud.google.com/nodejs/docs/reference/bigquery/latest) (`@google-cloud/bigquery`) in TypeScript and JavaScript.

```sh
suss extract -f node -f bigquery
```

Pass `-f bigquery` alongside a route pack (such as `-f hono` or `-f express`) or `-f node` to attach BigQuery dataset and table accesses to your handlers and functions.

```ts
import { BigQuery } from "@google-cloud/bigquery";

const bigquery = new BigQuery();

export async function recordAndLoadAccounts(tier: string, rows: unknown[]) {
  await bigquery.dataset("core").table("fct_event").insert(rows);
  return bigquery.query({
    query: "SELECT id, name FROM `analytics-prod.core.dim_account` WHERE tier = @tier",
    params: { tier },
  });
}
```

## What suss reads

| You write | suss records |
|---|---|
| `bigquery.query(sql)` or `bigquery.query({ query: sql })` (and `createQueryJob`, `createQueryStream`) | parses BigQuery SQL (including module constants and string templates) into one read or write per table (`gcp.bigquery:<dataset>/<table_id>`), recording selected or written columns and `WHERE` filter columns |
| `bigquery.dataset(d).table(t).getRows()` | a whole-row read on `gcp.bigquery:<d>/<t>` (tracing `dataset(d)` through local or module variables) |
| `bigquery.dataset(d).table(t).insert(rows)` or `.load(source)` | a whole-row write on `gcp.bigquery:<d>/<t>` |
| `bigquery.dataset(d).table(t).exists()` or `.delete()` | a table-level read (`exists`) or write (`delete`) on `gcp.bigquery:<d>/<t>` |

Extracted accesses pair with `google_bigquery_table` schemas from `suss contract --from terraform` in `suss check` (flagging unknown columns in SQL queries), and answer `suss ask 'what reads gcp.bigquery:core/dim_account'` and `suss ask 'what writes gcp.bigquery:core/fct_event'`.

## Options

This pack doesn't take any options.

## What it can't read

- `@google-cloud/bigquery` type declarations must be installed in `node_modules` so suss can verify that `query`, `dataset`, and `table` methods belong to the client library.
- `table.insert(rows)` and `table.load(source)` record a whole-row write without inspecting individual property names on `rows`, and `table.copy(...)` or `table.extract(...)` aren't matched.
- Calling `dataset("core").query("SELECT id FROM events")` with an unqualified table name records `gcp.bigquery:events` under the default scope rather than inheriting `"core"` from the `Dataset` receiver.
- SQL statements loaded from external files at runtime and DDL or transaction control statements (`CREATE TABLE`, `BEGIN`, `COMMIT`) don't produce table accesses.
- A query whose table name can't be resolved statically is recorded with a hole for the part suss can't read, such as `fct_{table}`, or with no table at all.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-bigquery.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
