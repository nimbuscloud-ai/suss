# @suss/framework-pg

Storage pack for [node-postgres (`pg`)](https://node-postgres.com/) in TypeScript and JavaScript.

```sh
suss extract -f node -f pg
```

Pass `-f pg` alongside a route pack (such as `-f express`, `-f fastify`, or `-f hono`) or `-f node` for standalone exported functions.

```ts
import { Pool } from "pg";

const pool = new Pool();

export async function findOrder(id: string) {
  const result = await pool.query(
    "SELECT id, total FROM orders WHERE id = $1",
    [id],
  );
  return result.rows[0];
}
```

## What suss reads

| You write | suss records |
|---|---|
| `pool.query(sql, values)` on `Pool`, `Client`, or `await pool.connect()` | SQL reads (`SELECT`) and writes (`INSERT`, `UPDATE`, `DELETE`) per table, including one entry per table on joins |
| `pool.query({ text, values })` | the same SQL read or write from a query config object |
| `SELECT id, total FROM orders WHERE status = $1` | a read of `id` and `total` on `orders`, filtered by `status` (pairing with ORM or schema definitions for `orders`) |
| `` pool.query(`SELECT id FROM ${ORDERS_TABLE} WHERE id = $1`, [id]) `` | resolves constant table names interpolated after `FROM`, `JOIN`, `INSERT INTO`, or `UPDATE` (including quoted identifiers) |
| `` client.query(sql`SELECT id FROM orders WHERE id = ${id}`) `` | tagged-template SQL passed to `.query(...)`, such as `pg-template-tag` |

## Options

This pack doesn't take any options.

## What it can't read

- When a table name is interpolated from a runtime parameter (such as `` `SELECT * FROM ${table}` ``) or a statement doesn't touch a table (`BEGIN`, `COMMIT`, `SET`), suss skips recording a table access.
- Bare tagged templates without `.query(...)` (such as `` sql`SELECT ...` `` from the `postgres` package) aren't read by this pack.
- Every `pg` query in a run shares the default Postgres connection scope, even when an app opens pools against two separate databases.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-pg.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
