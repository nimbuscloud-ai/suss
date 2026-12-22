# @suss/framework-prisma

Storage pack for [Prisma](https://www.prisma.io/) client queries in TypeScript and JavaScript.

```sh
suss extract -f express -f prisma
```

```ts
import { PrismaClient } from "@prisma/client";

const db = new PrismaClient();

export async function listOrders(customerId: string) {
  return db.order.findMany({
    where: { customerId },
    select: { id: true, total: true, items: { select: { sku: true } } },
  });
}
```

## What suss reads

| You write | suss records |
|---|---|
| `db.order.findMany({ where, select })` | a read on model `Order` (and `findUnique`, `findUniqueOrThrow`, `findFirst`, `findFirstOrThrow`, `count`, `aggregate`, `groupBy`), with `select` keys as fields (`["*"]` without `select`) and `where` keys as the selector |
| `db.order.create({ data })`, `.update(...)`, `.upsert(...)`, `.delete(...)` | a write on `Order` (and `createMany`, `updateMany`, `deleteMany`), reading written fields from `data`, `create`, and `update` |
| `include: { items: true }`, nested `select`, or relation filters in `where` | a separate read across that relation path, matched against the related model in your schema |
| nested writes under `data` (`create`, `connectOrCreate`, `update`, `upsert`, `delete`, `connect`, `disconnect`, `set`, and `*Many`) | separate reads and writes across the relation, including foreign-key updates |
| `where: { tenant_slug: { tenant, slug } }`, `AND`, `OR`, `NOT` | the underlying columns of compound unique keys (from your Prisma schema or `_`-joined keys) and logical filters |
| `db.$transaction(async (tx) => ...)`, `$extends(...)`, `class Db extends PrismaClient` | calls on transaction clients, extended clients, subclasses, and custom generator `output` directories (even before `prisma generate` has run) |
| `db.$queryRaw`, `$executeRaw`, `$queryRawUnsafe`, `$executeRawUnsafe` | SQL reads and writes parsed per table in your database's dialect |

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

- Pass `-f prisma` alongside a pack that discovers routes or entrypoints (such as `-f express`, `-f fastify`, `-f hono`, `-f nextjs`, or `-f package-exports`). Prisma calls attach to enclosing units rather than creating units themselves.
- When `data` is passed in from a function parameter instead of an object literal or local value, suss records `["*"]` for the written fields.
- For columns inside a compound unique key or nested under `AND`, `OR`, or `NOT`, suss records the column names in the selector without tracking where their values came from.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-prisma.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
