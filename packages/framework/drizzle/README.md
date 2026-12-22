# @suss/framework-drizzle

Storage pack for [Drizzle ORM](https://orm.drizzle.team/) in TypeScript and JavaScript.

```sh
suss extract -f express -f drizzle
```

```ts
import { eq } from "drizzle-orm";
import { pgTable, text, uuid } from "drizzle-orm/pg-core";

export const orders = pgTable("orders", { id: uuid("id"), status: text("status") });

export async function cancelOrder(id: string) {
  await db.update(orders).set({ status: "cancelled" }).where(eq(orders.id, id));
}
```

## What suss reads

| You write | suss records |
|---|---|
| `db.select({ id: orders.id }).from(orders).where(...)` | a read on SQL table `"orders"` (and `selectDistinct`), with the selected object's keys as fields (`["*"]` when omitted) and columns in `.where(...)` as the selector |
| `db.insert(orders).values({ ... })` | a write on `"orders"`, with `.values(...)` keys as fields (`["*"]` when omitted) |
| `db.update(orders).set({ ... }).where(...)` | a write on `"orders"`, with `.set(...)` keys as fields and `.where(...)` columns as the selector |
| `db.delete(orders).where(...)` | a write of `["*"]` on `"orders"`, with `.where(...)` columns as the selector |
| `db.query.orders.findMany({ columns, with })`, `.findFirst(...)` | a read on the SQL table behind `orders` in the Drizzle schema, recording `columns` and `with` keys (`["*"]` when omitted) |
| `` db.execute(sql`SELECT ... FROM ${orders}`) `` | SQL reads and writes parsed per table, resolving interpolated `pgTable`, `mysqlTable`, and `sqliteTable` declarations to their SQL names |
| `drizzle(...)` clients, `ctx.db` wrappers, transaction `tx` parameters | calls across any Drizzle driver, matched by Drizzle's types (or `drizzle(...)` calls when dependencies aren't installed) |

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

- Pass `-f drizzle` alongside a pack that discovers routes or entrypoints. Drizzle calls attach to enclosing units rather than creating units themselves.
- Join clauses (`.leftJoin(items, ...)`) and self-join aliases (`alias(orders, "o")`) don't record an extra access for the joined or aliased table.
- Relational queries (`db.query.orders.findMany()`) resolve the table when `drizzle(client, { schema })` takes a module namespace (`import * as schema`) or spread, not an inline `{ schema: { orders } }` object literal.
- When a `.where(...)` condition comes from a variable or helper function, suss records the access without a selector. SQLite driver shortcuts (`db.run`, `db.get`, `db.all`) aren't read as raw SQL; use `db.execute(...)`.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-drizzle.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
