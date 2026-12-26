---
title: Storage and SQL
description: Declare store reads, store writes and raw SQL calls with storageCalls and sqlStatements across TypeScript, Python, Ruby and Go.
---

# Storage and SQL

Use `storageCalls` when a library's arguments identify the table, key or columns a call touches. Use `sqlStatements` when a call passes a SQL string and `@suss/sql` should parse the tables and columns out of that text.

Both builders run on TypeScript, Python, Ruby and Go through the same declaration language.

## Match starts

Every call chain starts with a `client` origin. The origin tells the adapter which receivers count so same-named methods on unrelated objects don't match.

| Origin | Matches | Typical language |
|---|---|---|
| `declaredBy("ioredis", "redis")` | A receiver whose method is declared by one of those modules | TypeScript |
| `constructedFrom({ from: ["PG"], named: ["connect", "Connection"] })` | A value created by calling one of those exports | TypeScript, Python, Ruby |
| `typed({ from: ["sqlalchemy.orm"], named: ["Session"] })` | A receiver annotated with a type from those modules | TypeScript, Python |
| `imported({ from: ["sqlalchemy"], named: ["text"] })` | An imported function or module itself | TypeScript, Python, Ruby |
| `returnedBy("create", origin)` | A value returned by calling `method` on another origin | TypeScript, Python, Ruby |
| `anyOf(a, b)` / `allOf(a, b)` | Any one origin, or every origin in order | TypeScript, Python, Ruby |

Use `declaredBy` in TypeScript when callers pass clients across files and type annotations exist. Use `constructedFrom` or `typed` in Python and Ruby, or in TypeScript when you want a pack to match without installed type definitions.

## Selectors, methods and containers

A `storageCalls` chain pairs a `client` with `.methods(...)`, an optional `.container(...)` and an `.example(...)`.

Each entry in `.methods(...)` declares:

- `kind`: `"read"`, `"write"`, `"nothing"`, or a `KindAsAsked` object when an argument decides the direction.
- `selector`: which argument or rule names the key or filter columns.
- `fields`: which argument or rule names the columns or hash fields touched.

Selectors are plain data:

| Selector | Reads |
|---|---|
| `{ at: 0 }` | The first positional argument |
| `{ from: 0 }` | Every positional argument from index 0 onward |
| `{ at: 0, property: ["TableName"] }` | Property `TableName` of the first argument |
| `{ at: 0, keyword: "query" }` | Keyword `query=` / `query:` when passed by name, otherwise position 0 |
| `{ at: 0, path: ["query", "text"] }` | Nested key `arg0.query.text` |

Pass `{ ignoringCase: true }` to `.methods(...)` when different client packages vary the casing of the same command, such as `hget` and `hGet`.

`.container(...)` decides which store container the effect belongs to. You can pass an argument selector (`{ at: 0, property: ["TableName"] }`), a member step (`{ of: [{ to: "member" }], naming: "upperFirst" }` for `db.user.findMany()`), a class container for ORM models, or a function over the resolved selector strings. Without `.container(...)`, the first resolved selector string is the container.

## TypeScript: Redis and node-postgres

The Redis pack uses `storageCalls` with `declaredBy`, `{ ignoringCase: true }` and a container function that splits keys on `:`. The node-postgres pack uses `sqlStatements` with two statement picks so both `pool.query(sql, values)` and `pool.query({ text: sql, values })` work:

```ts
import { declaredBy, pack, sqlStatements, storageCalls } from "@suss/recognize";

const REDIS_CALLS = storageCalls({
  system: "redis",
  client: declaredBy("ioredis", "redis", "iovalkey"),
})
  .methods(
    {
      get: { kind: "read", selector: { at: 0 } },
      hset: { kind: "write", selector: { at: 0 }, fields: { at: 1 } },
    },
    { ignoringCase: true },
  )
  .container((keys) => {
    const namespaces = new Set(keys.map((key) => key.split(":")[0] ?? key));
    if (namespaces.size !== 1) {
      return null;
    }
    const [only] = [...namespaces];
    return only === undefined || only.includes("{") ? null : only;
  })
  .example('redis.get("stock:42")');

const PG_QUERIES = sqlStatements({
  system: "postgresql",
  dialect: "postgresql",
  client: declaredBy("pg", "@types/pg"),
})
  .methods({
    query: {
      statement: [{ at: 0 }, { at: 0, property: ["text"] }],
      parameters: [{ at: 1 }, { at: 0, property: ["values"] }],
    },
  })
  .example('pool.query("SELECT sku, count FROM inventory WHERE sku = $1", [sku])');
```

`sqlStatements` takes `dialect` beside `system`. Some stores accept another database's SQL syntax. Requiring both fields stops the builder from guessing.

<!-- suss:example -->

::: details Type declarations for this example

<!-- suss:file node_modules/ioredis/package.json -->

```json
{ "name": "ioredis", "types": "index.d.ts" }
```

<!-- suss:file node_modules/ioredis/index.d.ts -->

```ts
export default class Redis {
  get(key: string): Promise<string | null>;
  hset(key: string, field: string, value: string): Promise<number>;
}
```

<!-- suss:file node_modules/pg/package.json -->

```json
{ "name": "pg", "types": "index.d.ts" }
```

<!-- suss:file node_modules/pg/index.d.ts -->

```ts
export class Pool {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}
```

:::

A Hono handler in `src/inventory.ts` checks Redis first and falls back to Postgres:

<!-- suss:file src/inventory.ts -->

```ts
import { Hono } from "hono";
import Redis from "ioredis";
import { Pool } from "pg";

const app = new Hono();
const cache = new Redis();
const pool = new Pool();

app.get("/items/:sku", async (c) => {
  const sku = c.req.param("sku");
  const cached = await cache.get(`stock:${sku}`);
  if (cached) {
    return c.json({ sku, count: Number(cached) });
  }
  const res = await pool.query(
    "SELECT sku, count FROM inventory WHERE sku = $1",
    [sku],
  );
  return c.json(res.rows[0]);
});
```

Run both packs beside `hono`:

```bash
suss extract --dir src -f hono -f redis -f pg -o summaries.json
suss inspect summaries.json
```

```
inventory.ts
└─ GET /items/{sku}  (hono handler | line 9)
       if  cache.get()
         -> 200 { sku, count }
           + c.req.param
           + cache.get
           + Number
           + reads redis:stock
       else
         -> 200 res.rows[0]
           + c.req.param
           + cache.get
           + pool.query
           + reads redis:stock
           + reads postgresql:inventory

1 summary.
```

The first branch reads `redis:stock`. The fallback branch reads both `redis:stock` and `postgresql:inventory`.

## Python: SQLAlchemy queries and raw SQL

In Python, a session parameter has a type annotation (`db: Session`), and raw SQL often passes through `sqlalchemy.text(sql)`. The SQLAlchemy pack pairs a `storageCalls` chain with `{ outermost: true }` for ORM chains and a `sqlStatements` chain using `.calls(...)` for `text(...)`:

```ts
import { imported, sqlStatements, storageCalls, typed } from "@suss/recognize";

const TEXT_SQL = sqlStatements({
  system: "postgresql",
  dialect: "postgresql",
  client: imported({ from: ["sqlalchemy"], named: ["text"] }),
})
  .calls({
    statement: { at: 0 },
    parameters: [
      { of: [{ to: "chained", method: "bindparams" }], keywords: true },
      { of: [{ to: "passedTo", at: 0 }], at: 1, keyword: "params" },
    ],
  })
  .example('text("SELECT id FROM tickets")');
```

Because `text(sql)` is called as a function instead of a method on a receiver, the chain uses `.calls(...)` instead of `.methods(...)`. The `parameters` picks follow `.bindparams(tid=...)` on the returned object and the second argument of `db.execute(text(sql), {"tid": ticket_id})`.

<!-- suss:example -->

Config file `suss.sqlalchemy.json`:

<!-- suss:file suss.sqlalchemy.json -->

```json
{ "storageSystem": "postgresql" }
```

Model in `py/models.py`:

<!-- suss:file py/models.py -->

```python
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Ticket(Base):
    __tablename__ = "tickets"
    id: Mapped[int] = mapped_column(primary_key=True)
    status: Mapped[str]
```

Route in `py/app.py`:

<!-- suss:file py/app.py -->

```python
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.orm import Session
from models import Ticket

app = FastAPI()


@app.get("/tickets/{ticket_id}")
def get_ticket(ticket_id: int, db: Session):
    ticket = db.query(Ticket).filter(Ticket.id == ticket_id).first()
    audit = db.execute(
        text("SELECT id, note FROM ticket_notes WHERE ticket_id = :tid"),
        {"tid": ticket_id},
    )
    return {"ticket": ticket, "audit": audit}
```

Extract and inspect:

```bash
suss extract --lang python --dir py -f fastapi -f sqlalchemy=suss.sqlalchemy.json -o summaries.json
suss inspect summaries.json
```

```
app.py
└─ GET /tickets/{ticket_id}  (fastapi handler | line 10)
       if  request input fails validation
         -> 422
       else
         -> 200 { ticket, audit }
           + db.query
           + db.query(Ticket).filter
           + db.query(Ticket).filter(Ticket.id == ticket_id).first
           + text
           + db.execute
           + reads postgresql:tickets
           + reads postgresql:ticket_notes

1 summary.
```

The ORM chain resolves `Ticket` through `__tablename__` to `postgresql:tickets`, and `text(...)` parses `postgresql:ticket_notes`.

## Ruby: pg gem

Ruby doesn't have type annotations. The `pg-ruby` pack starts from `constructedFrom` on `PG` and lists the gem's execution methods:

```ts
import { constructedFrom, pack, sqlStatements } from "@suss/recognize";

const CONNECTION = constructedFrom({
  from: ["PG"],
  named: ["connect", "open", "Connection"],
});

const QUERIES = sqlStatements({
  system: "postgresql",
  dialect: "postgresql",
  client: CONNECTION,
}).methods({
  exec: { statement: { at: 0 } },
  exec_params: { statement: { at: 0 } },
  query: { statement: { at: 0 } },
  prepare: { statement: { at: 1 } },
});
```

`prepare` takes a statement name first and the SQL second. Its entry uses `{ at: 1 }`.

<!-- suss:example -->

Route file `rb/config/routes.rb`:

<!-- suss:file rb/config/routes.rb -->

```ruby
Rails.application.routes.draw do
  get "/tickets/:id", to: "tickets#show"
end
```

Controller `rb/app/controllers/tickets_controller.rb`:

<!-- suss:file rb/app/controllers/tickets_controller.rb -->

```ruby
require "pg"

class TicketsController < ApplicationController
  def show
    conn = PG.connect(dbname: "support")
    row = conn.exec_params(
      "SELECT id, status FROM tickets WHERE id = $1",
      [params[:id]],
    )
    render json: row.first
  end
end
```

Extract and inspect:

```bash
suss extract --lang ruby --dir rb -f rails -f pg-ruby -o summaries.json
suss inspect summaries.json
```

```
app/controllers/tickets_controller.rb
└─ GET /tickets/{id}  (rails handler | line 4)
       -> 200
         + PG.connect
         + conn.exec_params
         + reads postgresql:tickets

1 summary.
```

## The value policy

When a declaration asks for a string, an object or a list at an argument position, `@suss/recognize` applies the same resolution rules across TypeScript, Python and Ruby:

- **Constants and local variables**: a variable assigned once resolves to its value. A variable reassigned later, or a function parameter, doesn't resolve to a single literal.
- **Single-return helpers**: when a declaration asks for an object or a list, a call to a project function with one return statement resolves to the value that function returns. A library call, a constructor, or a function with two return statements stays as written.
- **Object spreads**: spreads expand in source order. A key written twice keeps its first position and takes the later value.
- **Mapped lists**: `rows.map(toRow)` or a list comprehension resolves to one item representing what the callback returns.
- **Computed keys**: a computed property like `{ [key]: 1 }` resolves through the expression that computes `key`.
- **Unsettled names**: when a name doesn't resolve to a literal, `unsettledName` controls the fallback. The default is `"reference"`, which records a placeholder such as `{id}`. Setting `unsettledName: "nothing"` drops unresolved names instead of recording placeholders.

A pack doesn't walk the AST to follow constants or helpers. Write the argument position once, and every adapter resolves values the same way.
