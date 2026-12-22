# Design of `@suss/framework-prisma`

The [README](./README.md) lists what this pack reads for Prisma projects.

## Client recognition and custom generator outputs

Typed Prisma queries take the form `<client>.<delegate>.<method>(options)`. Because projects wrap, subclass, and re-export `PrismaClient`, the receiver origin accepts four ways of reaching a client:

1. `typed({ from: ["@prisma/client", ".prisma/client"] })`: covers `new PrismaClient()`, `$extends(...)` clients, `ctx.prisma` wrappers, and custom generator `output` types.
2. `inherits({ from: CLIENT_MODULES, named: ["PrismaClient"] })`: covers subclasses such as NestJS `class PrismaService extends PrismaClient`, traced through import facts even before `prisma generate` has run.
3. `constructedFrom({ from: CLIENT_MODULES, named: ["PrismaClient"] })`: covers clients instantiated in the project before `prisma generate` runs, when TypeScript still sees the client's type as `any`.
4. `handedBy("$transaction", CLIENT, { parameter: 0 })`: covers the `tx` parameter inside `prisma.$transaction(async (tx) => ...)` callbacks (inline arrows, function expressions, or named functions). Array transactions (`prisma.$transaction([...])`) make each query directly on `prisma` and match through the first three origins.

When a Prisma schema sets a custom `output` directory on its generator, imports use relative or `tsconfig` path aliases instead of `@prisma/client`. Prisma 7's `prisma-client` generator also omits `schema.prisma` from the generated folder. `generatedModules` marks both directories containing `schema.prisma` and every generator `output` directory parsed from the project's schema as `@prisma/client`. `generatedClientInputs` hashes the schema files, Prisma config files, and generated `.d.ts` / `.ts` files into the extraction cache key so re-running `prisma generate` invalidates cached summaries.

## Schema discovery

`generatedClient.ts` locates the active schema for each calling file's nearest project root (`package.json` or `prisma.config.*`) in Prisma's lookup order:

1. A string `schema` path in `prisma.config.{ts,mts,cts,js,mjs,cjs}` or `.config/prisma.ts`.
2. `prisma.schema` in `package.json`.
3. `--schema` passed to `prisma generate` in `package.json` `scripts`.
4. `prisma/schema.prisma`, then `schema.prisma` (including multi-file schema folders).

When `storageSystem` isn't passed in pack options, `storageSystemOf` reads the `datasource` provider per file from that project's schema and falls back to `"postgresql"`. That keeps two apps in one monorepo (for example one on SQLite and one on Postgres) paired with their respective schema contracts.

## Fields, selectors, compound keys, and value slots

Prisma delegate names lowercase the model's first letter (`db.orderLine` for `model OrderLine`). `.container({ of: [DELEGATE], naming: "upperFirst" })` restores PascalCase to match `@suss/contract-prisma`.

- **Reads** take `select` keys plus `include` keys when `select` is present; queries without `select` return all scalar columns and record `["*"]`.
- **Writes** take the union of scalar keys across `data`, `create`, and `update` (excluding keys whose value is a nested relation operation object), falling back to `["*"]` when the payload isn't a statically readable object.
- **Selectors** walk `where` through `ValueOps` (resolving locals, imports, spreads, helper return objects, and mapped arrays). `AND`, `OR`, and `NOT` flatten into the same model's selector. Compound unique keys (`where: { domain_key: { domain, key } }`) expand into their constituent columns using `@@unique` definitions parsed from the project schema, or by matching `key` against the inner object's keys joined with `_` when the schema isn't available.
- **Value provenance (`PRISMA_SLOTS`)** declares `selector: [["where"]]` and `field: [["data"], ["create"], ["update"]]` on writes so summaries record which handler inputs flow into `where` and write payloads. Those paths stop one level under `where`, leaving values nested inside compound keys or `AND` / `OR` / `NOT` without slot provenance.

## Relation effects

A call site names the relation field (`include: { items: true }` or `data: { items: { create: ... } }`) without naming the target model. The pack emits a separate `RelatedAccess` effect for each traversed `relationPath`, and `@suss/checker` resolves that path against the model's `@suss/contract-prisma` summary (including implicit many-to-many join tables).

- In `where`, an object whose keys aren't column operators (`equals`, `in`, `gte`, `contains`, and siblings) is treated as a relation filter (`some`, `every`, `none`, `is`, `isNot`, or direct to-one filter) and emitted as a related `read` rather than a column on the outer selector.
- Nested writes (`create`, `createMany`, `connectOrCreate`, `update`, `updateMany`, `upsert`, `delete`, `deleteMany`, `connect`, `disconnect`, `set`) emit related writes for row payloads, `lookup: true` related reads for `where` / `connect` / `disconnect` / `set` selectors, and `relationKey: true` effects whenever the operation changes a foreign-key join so the checker fills in the foreign-key columns from the schema contract.
