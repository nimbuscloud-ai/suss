# @suss/framework-prisma

Storage pack for [Prisma](https://www.prisma.io/) client queries in TypeScript and JavaScript.

```sh
suss extract -f express -f prisma
```

Pass `-f prisma` alongside a route pack (such as `-f express`, `-f fastify`, `-f hono`, or `-f nextjs`) or `-f node` for standalone exported functions.

```ts
import express from "express";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const db = new PrismaClient({ adapter });
const app = express();

app.get("/orders", async (req, res) => {
  const orders = await db.order.findMany({
    where: { customerId: String(req.query.customerId) },
    select: { id: true, total: true },
  });
  res.json(orders);
});
```

## What suss reads

| You write | suss records |
|---|---|
| `db.order.findMany()`, `.findUnique()`, `.findFirst()` | a read of all columns on `Order` (plus `findUniqueOrThrow`, `findFirstOrThrow`, `count`, `aggregate`, `groupBy`) |
| `{ where: { customerId }, select: { id: true, total: true } }` | narrows the read to `id` and `total`, filtered by `customerId` |
| `where: { tenant_slug: { tenant, slug } }`, `AND`, `OR`, `NOT` | expands compound unique keys and boolean groups into the columns they filter on |
| `db.order.create({ data })`, `.update(...)`, `.upsert(...)`, `.delete(...)` | a write on `Order` (plus `createMany`, `updateMany`, `deleteMany`), recording columns set in `data`, `create`, and `update` |
| `include: { items: true }`, nested `select`, or relation filters in `where` | a separate read on the related model |
| nested writes under `data` (`create`, `connectOrCreate`, `update`, `upsert`, `delete`, `connect`, `disconnect`, `set`) | separate reads and writes on the related model, including foreign-key changes |
| `db.$transaction(async (tx) => ...)`, `$extends(...)`, `class Db extends PrismaClient` | queries on transaction clients, extended clients, subclasses, and custom generator `output` paths |
| `db.$queryRaw`, `$executeRaw`, `$queryRawUnsafe`, `$executeRawUnsafe` | SQL reads and writes per table in your database's dialect |

## Options

```sh
suss extract -f express -f prisma=suss.prisma.json
```

```json
{
  "storageSystem": "postgresql",
  "scope": "default"
}
```

Both keys are optional:

- `storageSystem` (`"postgresql"`, `"mysql"`, or `"sqlite"`): when unset, suss reads the `datasource` provider from your Prisma schema (checking `prisma.config.*`, `package.json`, `prisma/schema.prisma`, and `schema.prisma`) and falls back to `"postgresql"`.
- `scope`: connection label, `"default"` when unset. Both values must match the schema summaries from `@suss/contract-prisma` for reads and writes to pair with your models.

Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- When `data` comes from a function parameter instead of an object literal or local value, suss treats the write as touching every column on the model.
- For columns inside a compound unique key or nested under `AND`, `OR`, or `NOT`, suss records that the query filters on those columns without tracking which input their values came from.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-prisma.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
