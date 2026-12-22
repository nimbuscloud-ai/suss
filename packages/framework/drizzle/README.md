# @suss/framework-drizzle

Storage pack for [Drizzle ORM](https://orm.drizzle.team/) in TypeScript and JavaScript.

```sh
suss extract -f express -f drizzle
```

Pass `-f drizzle` alongside a route pack (such as `-f express`, `-f fastify`, `-f hono`, or `-f nextjs`) or `-f node` for standalone exported functions.

```ts
import express from "express";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";

const db = drizzle(process.env.DATABASE_URL!);
const orders = pgTable("orders", { id: uuid("id"), status: text("status") });
const app = express();

app.post("/orders/:id/cancel", async (req, res) => {
  await db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, req.params.id));
  res.status(204).end();
});
```

## What suss reads

| You write | suss records |
|---|---|
| `db.select({ id: orders.id }).from(orders)` | a read of `id` on SQL table `orders` (or all columns when `select()` is called without arguments; `selectDistinct` works the same way) |
| `db.insert(orders).values({ status: "open" })` | a write of `status` on `orders` |
| `db.update(orders).set({ status: "paid" })` | a write of `status` on `orders` |
| `db.delete(orders)` | a full-row write on `orders` |
| `.where(eq(orders.id, id))` | records `id` (and any other `orders` columns in the condition) as the columns the query filters by |
| `db.query.orders.findMany({ columns, with })`, `.findFirst(...)` | a read on the SQL table behind `orders`, recording `columns` and `with` keys |
| `` db.execute(sql`SELECT ... FROM ${orders}`) `` | SQL reads and writes per table, resolving interpolated Drizzle tables to their SQL names |
| `drizzle(...)`, `ctx.db`, transaction `tx` | queries across any Drizzle driver, including inside transactions and wrappers |

## Options

```sh
suss extract -f express -f drizzle=suss.drizzle.json
```

```json
{
  "storageSystem": "mysql",
  "scope": "default"
}
```

Both keys are optional:

- `storageSystem` (`"postgresql"`, `"mysql"`, or `"sqlite"`): defaults to `"postgresql"`. Set it when your app uses MySQL or SQLite to pair table accesses with your schema summaries.
- `scope`: connection label, `"default"` when unset.

Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- Join clauses (`.leftJoin(items, ...)`) and self-join aliases (`alias(orders, "o")`) don't record an extra access for the joined or aliased table.
- Relational queries (`db.query.orders.findMany()`) resolve the table when `drizzle(client, { schema })` takes a module namespace (`import * as schema`) or spread, not an inline `{ schema: { orders } }` object literal.
- When a `.where(...)` condition comes from a variable or helper function, suss records the table access without listing which columns it filters by.
- SQLite driver shortcuts (`db.run`, `db.get`, `db.all`) aren't read as SQL statements.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-drizzle.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
