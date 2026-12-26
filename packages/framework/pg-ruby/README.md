# @suss/framework-pg-ruby

Storage pack for the Ruby [pg](https://github.com/ged/ruby-pg) Postgres driver.

```sh
suss extract -f rails -f pg-ruby
```

Pass `-f pg-ruby` alongside a Ruby entrypoint pack such as `-f rails`, `-f graphql-ruby`, `-f sidekiq`, or `-f activejob` to attach Postgres table accesses to your actions, resolvers, and jobs.

```ruby
class OrdersController < ApplicationController
  def show
    conn = PG.connect(ENV["DATABASE_URL"])
    res = conn.exec_params(
      "SELECT id, total FROM orders WHERE id = $1",
      [params[:id]],
    )
    render json: res.to_a.first
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `PG.connect(...)`, `PG::Connection.new(...)`, `PG::Connection.open(...)` | tracks the connection across local variables, instance variables (`@conn`), and helper methods on the class |
| `conn.exec(sql)`, `.exec_params(sql, params)`, `.query(sql, ...)` | SQL reads (`SELECT`) and writes (`INSERT`, `UPDATE`, `DELETE`) per table, plus `async_exec`, `async_exec_params`, `sync_exec`, `sync_exec_params`, `send_query`, and `send_query_params` |
| `SELECT id, total FROM orders WHERE status = $1` | a read of `id` and `total` on `orders` filtered by `status` (paired in `suss check` when a Prisma schema contract is in the run) |
| `conn.prepare(name, sql)`, `.async_prepare(...)`, `.sync_prepare(...)` | parses the SQL statement in the second argument for its table reads and writes |
| `"SELECT name FROM accounts WHERE id = #{id}"` | resolves SQL constants across files and treats unsettled value interpolations as query parameters |
| `"SELECT id FROM archive_#{table}"` with `table` from a caller | a read of `id` on `archive_{table}`, with a hole for the part suss can't read |

## Options

This pack doesn't take any options.

## What it can't read

- Connections or SQL strings passed into a method as parameters (`def query(conn, sql)`) aren't traced, even when a caller in the run passes them.
- Statements that don't touch a table (`BEGIN`, `COMMIT`, `SET`) aren't recorded.
- `conn.exec_prepared(...)` (suss records the `prepare` call and skips executions of it), `copy_data`, and large-object calls aren't read.
- Every `pg` query in a run shares the default Postgres scope, even when an app opens connections to separate databases.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-pg-ruby.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
