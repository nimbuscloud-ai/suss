# @suss/framework-bigquery-python

Storage pack for [Google BigQuery](https://cloud.google.com/python/docs/reference/bigquery/latest) (`google-cloud-bigquery` and `apache-airflow-providers-google` `BigQueryHook`) in Python.

```sh
suss extract -f fastapi -f bigquery-python
```

Pass `-f bigquery-python` alongside a Python discovery pack (such as `-f fastapi`, `-f flask-restx`, `-f celery`, `-f aws-lambda-python`, or `-f pytest`) to attach BigQuery dataset and table accesses to your routes, tasks, handlers, and tests.

```python
from fastapi import FastAPI
from google.cloud import bigquery

app = FastAPI()
client = bigquery.Client()

@app.get("/accounts")
def list_accounts(tier: str):
    sql = "SELECT id, name FROM `analytics-prod.core.dim_account` WHERE tier = @tier"
    return list(client.query(sql))
```

## What suss reads

| You write | suss records |
|---|---|
| `client.query(sql)` or `client.query_and_wait(sql)` (positional or `query=`, including clients from `hook.get_client()`, imported module clients, and clients passed to project helpers) | parses BigQuery SQL (f-strings, constants, and concatenations) into reads and writes on `gcp.bigquery:<dataset>/<table>` with columns and `WHERE` filter fields |
| `hook.get_records(sql)`, `.get_first(sql)`, `.get_pandas_df(sql)`, `.run_query(sql)` on Airflow's `BigQueryHook` (positional or `sql=`) | parses BigQuery SQL into reads and writes on `gcp.bigquery:<dataset>/<table>` |
| `hook.insert_job(configuration={"query": {"query": sql}})` | parses the nested `configuration.query.query` SQL string on `BigQueryHook` |
| `client.get_table(table)`, `client.list_rows(table)` | a read on `gcp.bigquery:<dataset>/<table>` when `table` resolves to a string table ID |
| `client.insert_rows(table, rows)`, `client.insert_rows_json(table, rows)`, `client.delete_table(table)`, `hook.delete_table(table_id)` | a write on `gcp.bigquery:<dataset>/<table>` from the first argument (`table=` or `table_id=`) |
| `client.load_table_from_dataframe(df, dest)` (and `load_table_from_json`, `load_table_from_uri`, `load_table_from_file`) | a write on `gcp.bigquery:<dataset>/<table>` from the second argument (`destination=`) |

Extracted accesses pair with `google_bigquery_table` schemas from `suss contract --from terraform` in `suss check` and answer `suss ask 'what reads gcp.bigquery:core/dim_account'`.

## Options

This pack doesn't take any options.

## What it can't read

- Passing a `Table` or `TableReference` object (such as `client.dataset("core").table("events")`) instead of a `"project.dataset.table"` string to `get_table`, `list_rows`, `insert_rows*`, `delete_table`, or `load_table_from_*` isn't resolved to a table name.
- Non-SQL table methods record the read or write on the table without extracting column names from DataFrames or JSON row payloads.
- External `.sql` files read at runtime and DDL or transaction statements (`CREATE TABLE`, `BEGIN`, `COMMIT`) don't produce table accesses.
- A SQL statement whose table name comes from an unresolved runtime parameter is recorded with a hole for the part suss can't read, such as `fct_{table}`, or with no table at all.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-bigquery-python.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
