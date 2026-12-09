---
title: Command objects and query chains
description: Declare packs for command-object SDKs, chained query builders, and libraries that accept deferred callbacks.
---

# Command objects and query chains

Many libraries don't pass a key or table as a flat positional argument. They wrap requests in command objects, spread a query across chained methods, or take a callback that runs later. `@suss/recognize` handles all three with `CallStep` hops and callback picks.

## Command objects

SDKs such as AWS SDK v3 route every operation through one `send(command)` method:

```ts
await db.send(
  new GetRecordCommand({
    TableName: "tickets",
    Key: { id },
    ProjectionExpression: "id, title",
  }),
);
```

At the call site, the method name is always `send`. The actual operation, table name and fields are on the `GetRecordCommand` argument.

Use `.about(...)` to shift the chain's subject from `db.send(...)` onto the command construction, and `.input(...)` to locate the single request object the command takes:

```ts
import { constructedFrom, pack, storageCalls } from "@suss/recognize";
import type { CallStep, InputRule, StorageMethod } from "@suss/recognize";

const COMMAND: CallStep = {
  to: "argument",
  at: { from: 0 },
  origin: constructedFrom("vault-sdk"),
};

const READ_FIELDS: InputRule = ({ input }) => {
  const projection = input.property("ProjectionExpression")?.text() ?? null;
  if (projection === null) {
    return ["*"];
  }
  return projection
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
};

const WRITE_FIELDS: InputRule = ({ input }) =>
  input.property("Item")?.entries().map((entry) => entry.key) ?? [];

const KEY_FIELDS: InputRule = ({ input }) =>
  input.property("Key")?.entries().map((entry) => entry.key) ?? [];

const GET_RECORD: StorageMethod = {
  kind: "read",
  selector: KEY_FIELDS,
  fields: READ_FIELDS,
};

const PUT_RECORD: StorageMethod = {
  kind: "write",
  selector: KEY_FIELDS,
  fields: WRITE_FIELDS,
};

const COMMANDS = storageCalls({ system: "vault" })
  .about(COMMAND)
  .input({ at: 0 })
  .container({ at: 0, property: ["TableName"] })
  .methods({
    GetRecordCommand: GET_RECORD,
    PutRecordCommand: PUT_RECORD,
  })
  .example('db.send(new GetRecordCommand({ TableName: "tickets", Key: { id } }))');
```

Here is how the links work together:

- `.about(COMMAND)` looks through every argument (`at: { from: 0 }`) for one constructed from `vault-sdk`. Every link after `.about(...)` runs against that command construction instead of `send(...)`, while the recorded effect still points at the `db.send` call site.
- `.input({ at: 0 })` passes the command's first argument as `input: ValueOps` to every `InputRule`.
- `.container({ at: 0, property: ["TableName"] })` reads the table name off the command input.
- For batch commands that touch several tables in one map (such as `RequestItems: { tickets: [...], users: [...] }`), use `.containersIn({ at: 0, property: ["RequestItems"] })`. The chain emits one effect per key and passes that table's entry as `entry` to the `InputRule`.

The built-in `aws-dynamodb` pack uses this exact pattern:

<!-- suss:example -->

Handler in `src/records.ts`:

<!-- suss:file src/records.ts -->

```ts
import { Hono } from "hono";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";

const app = new Hono();
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));

app.get("/tickets/:id", async (c) => {
  const id = c.req.param("id");
  const res = await db.send(
    new GetCommand({
      TableName: "tickets",
      Key: { id },
      ProjectionExpression: "id, title, status",
    }),
  );
  return c.json(res.Item);
});

app.post("/tickets", async (c) => {
  const body = await c.req.json();
  await db.send(
    new PutCommand({
      TableName: "tickets",
      Item: { id: body.id, title: body.title, status: "open" },
    }),
  );
  return c.json({ id: body.id }, 201);
});
```

Extract and inspect:

```bash
suss extract --dir src -f hono -f aws-dynamodb -o summaries.json
suss inspect summaries.json
```

```
records.ts
├─ GET /tickets/{id}  (hono handler | line 12)
│      -> 200 res.Item
│        + c.req.param
│        + db.send
│        + reads aws.dynamodb:tickets
│
└─ POST /tickets  (hono handler | line 24)
       -> 201 { id }
         + c.req.json
         + db.send
         + writes aws.dynamodb:tickets

2 summaries.
```

## Query builder chains

A fluent query builder spreads one query across three or four calls:

```ts
await db
  .select({ id: tickets.id, title: tickets.title })
  .from(tickets)
  .where(eq(tickets.id, id));

await db
  .update(tickets)
  .set({ status })
  .where(eq(tickets.id, id));
```

Each piece lives on a different call in the chain: the operation on `.select(...)` or `.update(...)`, the table on `.from(tickets)` or `.update(tickets)`, the written columns on `.set(...)`, and the filter columns on `.where(...)`.

Pick one anchor call that appears once per query, then step forward (`{ to: "chained", method: "..." }`) or backward (`{ to: "receiver" }`) to read the rest:

```ts
import {
  anyOf,
  constructedFrom,
  storageCalls,
  typed,
} from "@suss/recognize";
import type { CallStep, FieldsReadPick, OneArgument } from "@suss/recognize";

const CLIENT = anyOf(
  typed({ from: ["query-kit"] }),
  constructedFrom({ from: ["query-kit"], named: ["createDb"] }),
);

const TABLE_FACTORY = constructedFrom({
  from: ["query-kit"],
  named: ["defineTable"],
});

const TABLE_CALL: CallStep = { to: "argument", at: 0, origin: TABLE_FACTORY };
const FROM: CallStep = { to: "chained", method: "from" };
const WHERE: OneArgument = { of: [{ to: "chained", method: "where" }], at: 0 };

const SELECTS = storageCalls({
  system: "postgresql",
  client: CLIENT,
  unsettledName: "nothing",
})
  // Anchor on `.from(t)` and shift the subject back to `.select(...)`
  .about({ to: "receiver" }, { calledAs: ["from"] })
  .methods({
    select: {
      kind: "read",
      fields: { keysOf: { at: 0 }, otherwise: ["*"] },
      selector: { fieldsRead: WHERE, off: { of: [FROM], at: 0 } },
    },
  })
  .container({ of: [FROM, TABLE_CALL], at: 0 })
  .slots("none")
  .example("db.select({ id: tickets.id }).from(tickets).where(eq(tickets.id, id))");

const UPDATES = storageCalls({
  system: "postgresql",
  client: CLIENT,
  unsettledName: "nothing",
})
  .methods({
    update: {
      kind: "write",
      fields: {
        keysOf: { of: [{ to: "chained", method: "set" }], at: 0 },
        otherwise: ["*"],
      },
      selector: { fieldsRead: WHERE, off: { at: 0 } } satisfies FieldsReadPick,
    },
  })
  .container({ of: [TABLE_CALL], at: 0 })
  .slots("none")
  .example("db.update(tickets).set({ status }).where(eq(tickets.id, id))");
```

Three data picks do the heavy lifting without writing custom AST code:

- `keysOf: { at: 0 }` (with `otherwise: ["*"]`) reads the property names of `{ id: tickets.id, title: tickets.title }` or `{ status }`, falling back to `["*"]` when `.select()` is called without a projection object.
- `fieldsRead: WHERE, off: { at: 0 }` walks `eq(tickets.id, id)` and records every property accessed off the table object (`id`).
- `TABLE_CALL` follows `tickets` back to `defineTable("tickets", ...)` and reads its first argument as the SQL table name.

When a query builder lacks a fixed anchor method (as in Python's `db.query(Ticket).filter(...).order_by(...).first()`), pass `{ outermost: true }` to `storageCalls(spec, { outermost: true })` so the chain fires once on the final call. Use `{ to: "chainStart" }` to step back to `db.query(Ticket)`.

Here is the same pattern running through the `drizzle` pack:

<!-- suss:example -->

Schema in `src/schema.ts`:

<!-- suss:file src/schema.ts -->

```ts
import { pgTable, text } from "drizzle-orm/pg-core";

export const tickets = pgTable("tickets", {
  id: text("id").primaryKey(),
  title: text("title"),
  status: text("status"),
});
```

Routes in `src/routes.ts`:

<!-- suss:file src/routes.ts -->

```ts
import { Hono } from "hono";
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { tickets } from "./schema.js";

const app = new Hono();
const db = drizzle({} as any);

app.get("/tickets/:id", async (c) => {
  const id = c.req.param("id");
  const rows = await db
    .select({ id: tickets.id, title: tickets.title })
    .from(tickets)
    .where(eq(tickets.id, id));
  return c.json(rows[0]);
});

app.patch("/tickets/:id", async (c) => {
  const id = c.req.param("id");
  const { status } = await c.req.json();
  await db.update(tickets).set({ status }).where(eq(tickets.id, id));
  return c.json({ ok: true });
});
```

Extract and inspect:

```bash
suss extract --dir src -f hono -f drizzle -o summaries.json
suss inspect summaries.json
```

```
routes.ts
├─ GET /tickets/{id}  (hono handler | line 9)
│      -> 200 rows[0]
│        + c.req.param
│        + db.select
│        + db.select({ id: tickets.id, title: tickets.title }).from
│        + eq
│        + db.select({ id: tickets.id, title: tickets.title }).from(tickets).where
│        + reads postgresql:tickets
│
└─ PATCH /tickets/{id}  (hono handler | line 18)
       -> 200 { ok }
         + c.req.param
         + c.req.json
         + db.update
         + db.update(tickets).set
         + eq
         + db.update(tickets).set({ status }).where
         + writes postgresql:tickets

2 summaries.
```

## Deferred callbacks

When a library accepts a function to run later, callers often mix positional arguments and options objects across versions or overloads:

```ts
poll("tickets", () => fetchTickets());
poll({ key: "tickets", run: fetchTickets });
poll("tickets", { run: () => fetchTickets() });
```

List the candidate `CallbackPick` entries in priority order. Use `written: "callback"` for optional positional positions so an options object in that slot doesn't stop the search, and `written: "here"` to read an options property:

```ts
import { callbacks, constructedFrom, pack } from "@suss/recognize";

const POLL = callbacks({ client: constructedFrom("poll-kit") })
  .methods({
    poll: {
      callback: [
        { written: "here", at: 0, property: ["run"] },
        { written: "callback", at: 1 },
        { written: "here", at: 1, property: ["run"] },
      ],
    },
  })
  .schedules({
    via: "asWritten",
    unread: {
      missing: "missing-poll-callback",
      other: "non-literal-poll-callback",
    },
  })
  .unitWhenInPlace({
    kind: "scheduled-callback",
    name: ["parent", "callee", "countPerCallee"],
  })
  .example('poll({ key: "tickets", run: fetchTickets })');

export default function pollKitPack() {
  return pack("poll-kit", [POLL], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@acme/suss-pack-poll-kit",
  });
}
```

When the caller passes a named function (`run: fetchTickets`), `.schedules(...)` links the enclosing unit to `fetchTickets`. When the caller writes an arrow function inline (`run: () => fetchTickets()`), `.unitWhenInPlace(...)` splits that callback into a `scheduled-callback` sub-unit so any HTTP requests or storage calls inside it are extracted as that callback's own behavior. See [Callbacks and rendered props](/packs/recognize/callbacks-and-props) for a live `suss inspect` run.
