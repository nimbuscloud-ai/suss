# Design of `@suss/contract-prisma`

The [README](./README.md) lists what this contract reader produces from single-file and multi-file Prisma schemas.

## Exhaustive storage contracts, defaults, and migration origin

Every `model` and `view` becomes a `library` summary (`confidence: { source: "declared", level: "high" }`) carrying `metadata.storageContract` with `fieldSet: "exhaustive"`. Relation fields and `_count` are included with `derived: true` so Prisma Client `select` and `include` queries pass exhaustive field checks without treating relation names as physical columns.

`migrationsOriginOf` checks for a directory containing `migration_lock.toml` next to the schema (and one directory higher for multi-file schema folders). Whether `origin` is `"migrations"` governs properties that differ between Prisma-managed tables and introspected external databases:

- `@default(autoincrement())` and `@default(dbgenerated(...))` set `default: true` unconditionally.
- Client-side ID generators (`uuid()`, `cuid()`, `nanoid()`, `ulid()`) set `default: false` because the database column itself has no `DEFAULT`.
- `@default(now())` and literal defaults set `default: true` when `origin === "migrations"`, and omit `default` otherwise (since Prisma Client always supplies the value on `create`, leaving whether the underlying SQL column has a `DEFAULT` unknown).
- Scalar list columns (`String[]`) set `nullable: true` when `origin === "migrations"` and omit `nullable` otherwise.

## Multi-file schemas and implicit many-to-many tables

`prismaSchemaFiles` reads all `.prisma` files recursively when given a directory. When given a single `.prisma` file whose sibling `.prisma` files share a single `datasource` block across the directory, it loads the siblings together so cross-file model and enum references resolve.

When two list relation fields point at each other and neither side declares `@relation(fields: [...])`, `implicitManyToManyRelations` synthesizes the Prisma-managed join table (`_<RelationName>` when named, or `_<First>To<Second>` sorted alphabetically) with primary foreign-key columns `A` and `B` and links `joinContainer` onto both relation fields so `connect`, `disconnect`, and `set` writes map to that join table.
