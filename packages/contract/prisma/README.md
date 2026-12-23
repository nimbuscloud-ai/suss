# @suss/contract-prisma

Contract reader for [Prisma](https://www.prisma.io/) schemas (`schema.prisma` files and multi-file schema folders).

```sh
suss contract --from prisma prisma/schema.prisma -o summaries/db.json
suss extract -f node -f prisma -o summaries/code.json
suss check --dir summaries/
```

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model Order {
  id     Int     @id @default(autoincrement())
  status String  @default("open")
  total  Int
  tags   Tag[]

  @@map("orders")
  @@index([status])
}
```

## What suss reads

| You write | suss records |
|---|---|
| `datasource` with `provider = "postgresql"`, `"postgres"`, `"mysql"`, or `"sqlite"` | sets the storage system (`postgresql`, `mysql`, or `sqlite`) on every model, view, and join table in the schema (reading multi-file `.prisma` folders together) |
| `model` and `view` blocks with scalar, enum, or list fields | one exhaustive storage contract per model or view with field types (or `@db.*` native types), `@map` column names, `@@map` physical SQL table names, nullability, `@id` / `@@id`, `@unique` / `@@unique`, and `@@index` entries |
| `@default(...)` and a sibling `migrations/migration_lock.toml` | marks database-generated defaults (`autoincrement()`, `dbgenerated()`, and `now()` or literals when Prisma Migrate manages the database) |
| relation fields and `@relation(fields: [...])` | records foreign-key targets on scalar key columns, derived relation and `_count` fields for Prisma Client `select` / `include` checks, and `_<RelationName>` or `_<A>To<B>` join tables for implicit many-to-many relations |

Generated summaries pair with ORM packs (`-f prisma`, `-f drizzle`, `-f typeorm`) and raw SQL packs (`-f pg`, `-f pg-ruby`, matching `@@map` SQL table names) in `suss check`, and answer `suss ask 'what reads postgresql:Order'`. Parsing uses `@mrleebo/prisma-ast` without requiring a generated Prisma client or database connection.

## Options

On the CLI, `suss contract --from prisma <file-or-dir>` accepts `-o <file>` and `--allow-empty`. From Node, `prismaSchemaFileToSummaries(schemaPath, { scope?, source?, origin?, projectRoot? })` and `prismaSchemaToSummaries(text, options)` accept `scope` (defaulting to `"default"`, useful to isolate multiple Prisma schemas in one monorepo) and `origin: "migrations"`.

## What it can't read

- Non-relational datasources such as `provider = "mongodb"` don't produce storage summaries (exiting 1 on the CLI unless `--allow-empty` is passed).
- `Unsupported("...")` fields, composite types, `@db.*(...)` type arguments (such as length `255` on `@db.VarChar(255)`), individual `enum` member names, and PostgreSQL `@@schema("...")` qualifiers aren't modeled.
- Custom migration directories configured via `migrations.path` in `prisma.config.ts` aren't detected automatically; only a folder containing `migration_lock.toml` beside (or one level above) the schema sets `origin: "migrations"`.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-prisma.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
