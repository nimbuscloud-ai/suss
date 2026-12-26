---
title: How packs work
description: A pack is a data object that describes how one library is written. The adapter reads a project's handlers, clients and effects through it.
---

# How packs work

A pack is a data object that describes how one library is written. It says where the library registers handlers, what returning a response looks like, and which calls reach a database.

Adding a new framework to suss means writing data. The language adapter reads your source through the packs a run loads.

## Example

Take a Hono route:

```ts
// src/orders.ts
import { Hono } from "hono";

const app = new Hono();

app.post("/orders/:id/refund", async (c) => {
  const order = await loadOrder(c.req.param("id"));
  if (!order) {
    return c.json({ error: "no such order" }, 404);
  }
  if (order.refundedAt) {
    return c.text("already refunded", 409);
  }
  const refund = await refundOrder(order);
  return c.json(refund, 201);
});
```

Run the Hono pack over it:

```bash
suss extract --dir src -f hono -o summaries.json
suss inspect summaries.json
```

```
src/orders.ts
└─ POST /orders/{id}/refund  (hono handler | line 7)
       if  !loadOrder()
         -> 404 { error }
           + c.req.param
           + src/orders-store.loadOrder →
       elif  loadOrder().refundedAt
         -> 409 "already refunded"
           + c.req.param
           + src/orders-store.loadOrder →
       else
         -> 201 Refund (src/orders-store.ts)
           + c.req.param
           + src/orders-store.loadOrder →
           + src/orders-store.refundOrder →
```

The pack supplied three facts about Hono:

| Fact | What Hono does |
|---|---|
| How routes are registered | As `app.post(path, handler)`. The method comes from the registration and the path from its first argument. |
| How a handler responds | It calls `c.json(body, status)` on its first parameter. Hono sends 200 when the status is left off. |
| What the handler takes | One parameter, the context. |

Everything else in that output came from reading the code: the two guards, the calls into `orders-store`, and what each branch returns.

## Required fields

The three facts above are the three pattern fields every `PatternPack` has to declare. Here they are as [`@suss/framework-hono`](https://github.com/nimbuscloud-ai/suss/blob/main/packages/framework/hono/src/index.ts) writes them, shortened to one verb and one response method:

```ts
export function honoFramework(): PatternPack {
  return {
    name: "hono",
    protocol: "http",
    languages: ["typescript", "javascript"],

    discovery: httpRouteDiscovery({
      importModule: "hono",
      importNames: ["Hono", "OpenAPIHono"],
      methods: [".get", ".post" /* ... */],
      mount: { method: "route", prefixPosition: 0, targetPosition: 1 },
    }),

    terminals: [
      {
        kind: "response",
        match: {
          type: "parameterMethodCall",
          parameterPosition: 0,
          methodChain: ["json"],
        },
        extraction: {
          statusCode: { from: "argument", position: 1 },
          body: { from: "argument", position: 0 },
          defaultStatusCode: 200,
        },
      },
    ],

    inputMapping: {
      type: "positionalParams",
      params: [{ position: 0, role: "context" }],
    },
  };
}
```

| Field | What it says |
|---|---|
| `name` | The pack that recognized a unit, as a summary records it |
| `protocol` | The transport the boundary crosses |
| `languages` | The languages the pack reads |
| `discovery` | How to find the units |
| `terminals` | What producing an output looks like |
| `inputMapping` | How the unit's arguments arrive |

[Pack patterns](/packs/patterns/) has every variant of each field.

## Optional fields

A pack can also declare optional fields for things a library does that the three pattern fields don't cover:

| Field | What it covers |
|---|---|
| `contractReading` | A framework with declared response schemas |
| `requestRecognizers` | The requests a client sends |
| `invocationRecognizers`, `accessRecognizers` | Calls that produce an effect |
| `subUnits` | Callbacks the runtime schedules |
| `requiresImport` | Files that never import the library, which the pack skips |

## Declared calls

A pack fills the recognizer fields from declarations. It declares each kind of call with a builder from [`@suss/recognize`](https://github.com/nimbuscloud-ai/suss/tree/main/packages/recognize), and the builder compiles the declaration into those fields. Here is the Redis pack, cut down to two commands:

```ts
import { declaredBy, pack, storageCalls } from "@suss/recognize";

const COMMANDS = storageCalls({ system: "redis", client: declaredBy("ioredis", "redis") })
  .methods({
    get: { kind: "read", selector: { at: 0 } },
    hset: { kind: "write", selector: { at: 0 }, fields: { at: 1 } },
  })
  .example('redis.get("user_online:42")');

export function redisFramework() {
  return pack("redis", [COMMANDS], {
    languages: ["typescript", "javascript"],
    recognizedAs: "@suss/framework-redis",
  });
}
```

The declaration says where a match starts, here a receiver whose `get` one of those modules declared, which methods count, and what each one reads or writes.

The declaration doesn't refer to any TypeScript syntax. Each adapter states facts about its own language, and `@suss/recognize` works out what the declaration asks from those facts. The SQLAlchemy, pg-ruby and database-sql packs are declared the same way in Python, Ruby and Go.

Other packs declare their calls the same way:

| Pack | Declares | With |
|---|---|---|
| A storage pack, such as Redis | The commands that read or write | `storageCalls` |
| A client pack | Its requests | `httpRequests` |
| A test runner pack | Its cases | A `testCases` match |
| React Router | Its routes | A `routeTable` |

[Build a pack](/packs/recognize/) walks through every `@suss/recognize` builder with worked examples, and [Pack patterns](/packs/patterns/calls-and-hooks#declared-calls) lists the full reference.

## Pack declaration

Next to the pattern object, a pack exports a one-line description of itself:

```ts
export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-hono",
  dependencies: [{ ecosystem: "npm", name: "hono" }],
  reads: "Hono handlers, including the `c.json(body, status)` argument order.",
};
```

`suss init` reads `dependencies` to work out which packs a project needs, and the tables in the [pack catalog](/packs/catalog) are generated from `reads`.

A pack built on another one's patterns lists that pack's `-f` name under `includes`, as the SQLModel pack does with `includes: ["sqlalchemy"]`. `suss init` then suggests the outer pack alone, and a run asked for both leaves the included one out. Otherwise every call the two share would be recorded twice.

## Pack kinds

`kind` on the declaration puts a pack in one of three groups, and the catalog has a table per group. Contract readers are a fourth kind of thing, and they aren't a `PatternPack` at all.

| Kind | What it reads | Examples |
|---|---|---|
| Framework | The units a framework defines | A route handler, a React component, a GraphQL resolver, a queue consumer |
| Client | The call sites on the other side | `fetch`, axios, the Apollo hooks, Python's `requests`, Ruby's Net::HTTP |
| Effects | Calls inside units another pack already found | A Prisma query inside a Hono handler |
| Contract reader | Something the project declares, such as a spec | `suss contract --from openapi orders.yaml` |

Without a framework pack for your server, suss never finds your handlers at all.

Client packs bind a call to the method and path it sends. The checker pairs it against whoever serves that route.

Effects packs fire on calls inside units another pack already found. `-f prisma` alone comes back empty. Run with `-f hono` as well, and it attaches a storage read to the query inside the handler.

Because effects packs fire wherever the call is, they work across framework boundaries. Each pack can be written without any other pack in mind.

A contract reader turns a spec into the same summaries the extractor writes. [Contract sources](/packs/contract-sources) lists all ten.

## Configuration

`suss init` reads a project's dependencies and says which packs match:

```bash
$ suss init
✓ Found 3 things to read in /projects/orders-api

  Your code
    hono             hono in dependencies
    fetch            TypeScript sources, and fetch reads what the language itself ships

  What your code reaches
    node             TypeScript sources, and node reads what the language itself ships
```

In a terminal, it then offers to write `suss.json` at the project root. When the output is piped or the run is in CI, it prints the commands instead, and `--plain` prints them either way.

```json
{
  "version": 1,
  "read": [
    {
      "kind": "extract",
      "language": "typescript",
      "packs": ["hono", "fetch", "node"]
    }
  ]
}
```

`suss extract` without `-f` reads that file and prints the command it worked out:

```
$ suss extract -o summaries.json
Reading what suss.json says.
  suss extract --lang typescript -f hono -f fetch -f node
Wrote 5 summaries to /projects/orders-api/summaries.json in 0.30s
```

`-f` overrides the file for one run, and it's repeatable: `suss extract -f hono -f prisma`. A `-f` name the CLI doesn't ship resolves as a package. To run a pack you wrote yourself, pass its package name, such as `-f @acme/suss-pack-itty-router`, or list that name under `packs` in `suss.json`. The file [takes package names only](/reference/cli/extract#custom-packs).

Commit `suss.json`. Everyone who works on the project needs the same packs.

## Argument values

A pack lists argument positions, and the adapter works out the value at each one. It follows a value through a property read, an array element, an alias, an import and a barrel. For example, `app.get(USERS, handler)` finds `/users`, and `` app.get(`${BASE}/items/:id`, handler) `` finds `/api/items/:id` when `BASE` is `"/api"`.

A pack doesn't read the syntax tree for any of this. `npm run check:readers` fails a pack that calls ts-morph, such as its `getInitializer`, `getSymbol` or `getLiteralValue`.

## Limitations

A pack can't supply a value that the code only works out at run time. This handler passes the upstream response's status straight through:

```ts
app.post("/webhooks/inbound", async (c) => {
  const result = await forward(await c.req.json());
  return c.json(result.body, result.status);
});
```

The terminal matched, and the status didn't resolve:

```
src/webhooks.ts
└─ POST /webhooks/inbound  (hono handler | line 7)
       -> result.status any
         + c.req.json
         + src/upstream.forward →
   
     Reaches:
       reads POST /inbound  through forward
       writes POST /inbound  through forward
```

`any` here means the status is whatever `forward` returns, and the `Reaches` block shows the outbound call the fetch pack found behind it. A field the pack couldn't read stays null, and suss still records the crossing.

That matters on the other side of the boundary. When a consumer is paired against `result.status any`, the checker can see that the provider never commits to a status code. It can tell that apart from a provider that doesn't respond at all.

A pack also covers only one library. The Hono pack doesn't mention Prisma, and the Prisma pack doesn't mention Hono. The run joins them, because every pack in a run fires on every unit any of them found.

## Next steps

- [Pack catalog](/packs/catalog), every pack that ships and what each one reads
- [Write a pack](/packs/write-a-pack), building one for a framework suss doesn't read yet
- [Pack patterns](/packs/patterns/), every pattern variant and the code it matches
