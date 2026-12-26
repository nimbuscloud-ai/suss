# @suss/framework-bigquery-ruby

Storage pack for [google-cloud-bigquery](https://googleapis.dev/ruby/google-cloud-bigquery/latest/) in Ruby.

```sh
suss extract -f rails -f bigquery-ruby
```

Pass `-f bigquery-ruby` alongside a Ruby discovery pack (such as `-f rails`, `-f sidekiq`, `-f activejob`, `-f graphql-ruby`, `-f aws-lambda-ruby`, `-f rspec`, or `-f minitest`) to attach BigQuery dataset and table accesses to your actions, jobs, resolvers, and tests.

```ruby
class AccountsController < ApplicationController
  def index
    bigquery = Google::Cloud::Bigquery.new
    rows = bigquery.query(
      "SELECT id, name FROM `analytics-prod.core.dim_account` WHERE tier = @tier",
      params: { tier: params[:tier] }
    )
    bigquery.dataset("core").table("report_runs").insert([{ ran_at: Time.now }])
    render json: { count: rows.count }
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `Google::Cloud::Bigquery.new` or `Google::Cloud.bigquery` | tracks the client across local variables, `@instance` variables, and project helper methods that return it |
| `bigquery.query(sql)` or `bigquery.query_job(sql)` (or on `bigquery.dataset("core")`) | parses BigQuery SQL (including constants across files and `#{...}` interpolations) into reads and writes on `gcp.bigquery:<dataset>/<table>`, taking `<dataset>` from `.dataset(...)` when the SQL writes an unqualified table name |
| `.data` or `.exists?` on `dataset.table("t")` (or `dataset.data("t")` / `dataset.exists?("t")`) | a read on `gcp.bigquery:<dataset>/<t>` |
| `.insert`, `.insert_async`, `.load`, `.load_job`, `.delete` on `dataset.table("t")` (or on `dataset` with `"t"` first) | a write on `gcp.bigquery:<dataset>/<t>` (`table.load("gs://...")` records the write on the destination BigQuery table) |

Extracted accesses pair with `google_bigquery_table` schemas from `suss contract --from terraform` in `suss check` and answer `suss ask 'what reads gcp.bigquery:core/dim_account'`.

## Options

This pack doesn't take any options.

## What it can't read

- Because Ruby has no parameter type annotations, a BigQuery client passed into a method as a parameter (`def run(bq)`) isn't traced back to `Google::Cloud::Bigquery` and records an unfollowed call instead of a table access.
- `table.copy` and `table.extract` aren't matched, and non-SQL row writes (`insert`, `load`) don't extract individual column names from row hashes.
- DDL or transaction statements (`CREATE TABLE`, `BEGIN`, `COMMIT`) don't produce table accesses.
- A SQL query whose table name comes from an unresolved parameter or runtime input is recorded with a hole for the part suss can't read, such as `fct_{table}`, or with no table at all.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-bigquery-ruby.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
