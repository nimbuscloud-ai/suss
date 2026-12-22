# Design of `@suss/framework-drizzle`

The [README](./README.md) lists what this pack reads for Drizzle ORM projects.

## Anchor calls on builder chains

Drizzle queries are written as method chains of arbitrary length (`db.select().from(orders).where(...).limit(10)`). Rather than matching every link in a chain, each `@suss/recognize` declaration anchors on the single call that names the target table and reads upstream or downstream calls from there:

| Query form | Anchor call | How the rest of the chain is read |
|---|---|---|
| `db.select({...}).from(orders).where(...)` | `.from(orders)` | `.about({ to: "receiver" })` checks `select` / `selectDistinct` on the `DRIZZLE` client and reads `.where(...)` chained after `.from(...)` |
| `db.insert(orders).values({...})` | `db.insert(orders)` | reads keys of `.values(...)` chained on `insert` |
| `db.update(orders).set({...}).where(...)` | `db.update(orders)` | reads keys of `.set(...)` and columns in `.where(...)` |
| `db.delete(orders).where(...)` | `db.delete(orders)` | records `["*"]` fields and columns in `.where(...)` |
| `db.query.orders.findMany({...})` | `.findMany()` / `.findFirst()` | steps back through `<tableKey>` and `.query` to the `DRIZZLE` client |
| `` db.execute(sql`...`) `` | `db.execute(stmt)` | parses SQL in the configured `storageSystem` dialect |

Storing an intermediate builder in a local variable (`const q = db.select(); q.from(orders)`) resolves through the same `receiver` / `chained` ops as an inline chain.

## SQL table names

Table identifiers are followed to their `constructedFrom({ from: ["drizzle-orm"], named: ["pgTable", "mysqlTable", "sqliteTable"] })` call, and the SQL table name comes from that factory's first string argument. If an identifier can't be traced to a table factory, `unsettledName: "nothing"` drops the table name (`container: null`) rather than using the variable's identifier, avoiding accidental pairing with an unrelated table that happens to share a variable spelling.

For relational queries (`db.query.orders.findMany()`), the property name `orders` is the key in the `schema` object passed to `drizzle(client, { schema })`. That export name can differ from the SQL table name (`export const accountDim = pgTable("dim_account", ...)`). TypeScript types `db.query.orders` using that schema export, allowing `{ to: "receiver", origin: TABLE }` to follow the key back to the `pgTable` call and extract `"dim_account"`.

## Pairing with Prisma contracts

Drizzle emits SQL table names (`dim_account`), whereas `@suss/contract-prisma` names models in PascalCase (`AccountDim`). When a repository migrates or shares a database across Prisma and Drizzle, `@suss/contract-prisma` records `@@map("dim_account")` under `storageContract.physicalTable`, and `@suss/checker` pairs storage accesses against both the model name and `physicalTable`.
