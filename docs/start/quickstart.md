---
title: Quickstart
description: Work out which packs a project needs, read its source, and print what every route, query and queue does on each path.
---

# Quickstart

suss reads a project's source and compares both sides of every route, table and queue it finds. It doesn't run your code, and you don't annotate anything first.

## Try it on your own repository

Run one command at the root of your project:

```bash
npx @suss/cli check
```

suss picks the packs your project needs from its dependencies, reads each service and contract, and prints any disagreements between them. Run `npx @suss/cli map` instead to open the routes, tables, env vars and findings as one local HTML page in your browser, or `npx @suss/cli init` to save the packs it picked to `suss.json`.

## Worked example

<!-- suss:example install -->

::: details The example project: a small Hono API with a Prisma schema

The output on this page comes from this project, on Prisma 5.22.0, which is what `^5.0.0` installs.

`package.json`:

```json
{
  "name": "orders-api",
  "private": true,
  "type": "module",
  "dependencies": {
    "@prisma/client": "^5.0.0",
    "hono": "^4.0.0"
  },
  "devDependencies": {
    "prisma": "^5.0.0"
  }
}
```

`prisma/schema.prisma`:

<!-- suss:file prisma/schema.prisma -->

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model Order {
  id        Int      @id @default(autoincrement())
  reference String   @unique
  total     Int
  placedAt  DateTime
}
```

`src/api.ts`:

```ts
import { PrismaClient } from "@prisma/client";
import { Hono } from "hono";

const app = new Hono();
const db = new PrismaClient();

app.get("/orders/:reference", async (c) => {
  const order = await db.order.findUnique({
    where: { reference: c.req.param("reference") },
    select: { id: true, reference: true, total: true },
  });

  if (!order) {
    return c.json({ error: "no such order" }, 404);
  }

  return c.json(order);
});

app.post("/orders", async (c) => {
  const body = await c.req.json();

  if (typeof body.total !== "number") {
    return c.json({ error: "total is required" }, 400);
  }

  const order = await db.order.create({
    data: {
      reference: body.reference,
      total: body.total,
      placedAt: new Date(),
    },
  });

  return c.json({ reference: order.reference }, 201);
});

export default app;
```

Install it, and generate the Prisma client:

```bash
npm install
npx prisma generate
```

:::

Run three commands in the project:

```bash
npx @suss/cli init
npx @suss/cli extract -o summaries/code.json
npx @suss/cli inspect summaries/code.json
```

```
src/api.ts
├─ GET /orders/{reference}  (hono handler | line 7)
│      if  !db.order.findUnique()
│        -> 404 { error }
│          + c.req.param
│          + db.order.findUnique
│          + reads postgresql:Order
│      else
│        -> 200 { id, reference, total }
│          + c.req.param
│          + db.order.findUnique
│          + reads postgresql:Order
│
└─ POST /orders  (hono handler | line 20)
       if  typeof body.total !== "number"
         -> 400 { error }
           + c.req.json
       else
         -> 201 { reference }
           + c.req.json
           + db.order.create
           + writes postgresql:Order

prisma/schema.prisma
└─ postgresql:Order  (prisma library | line 1)
     Serves: id (Int), reference (String), total (Int), placedAt (DateTime)

3 summaries.
```

Under each route you get the branches it takes, the condition that leads to each one, and the status and body it returns there. The `+` lines are the calls that branch makes, and the tables it reads and writes.

The 200 body lists the three columns the query selects. `POST /orders` writes the `Order` table only on the branch that returns 201. The last entry is the `Order` table as `schema.prisma` declares it.

Two more commands go further:

- `npx @suss/cli check` compares each route with the code that calls it. See [Compare it against the schema](#compare-it-against-the-schema).
- `npx @suss/cli map` writes the whole project as one page you can open in a browser. See [Map the project](#map-the-project).

## Pick the packs

suss reads code through one pack per library. `init` looks at your dependency manifest and at the schemas and deploy templates on disk, then lists what it can read:

```bash
npx @suss/cli init
```

<!-- suss:excerpt -->

```
  Your code
    hono             hono in dependencies
    fetch            TypeScript sources, and fetch reads what the language itself ships

  What your code reaches
    prisma           @prisma/client in dependencies
    node             TypeScript sources, and node reads what the language itself ships

  Declared contracts
    prisma           a Prisma schema at prisma/schema.prisma
```

Then it prints the commands for what it found. At a terminal, it offers to set them up for you. When the output is piped somewhere or the run is in CI, it prints the commands and stops.

<!-- suss:excerpt -->

```
   suss extract -f hono -f fetch -f prisma -f node -o summaries/code.json
   suss contract --from prisma prisma/schema.prisma -o summaries/prisma.json
```

## Read the code

```bash
npx @suss/cli extract -f hono -f fetch -f prisma -f node -o summaries/code.json
```

```
Wrote 2 summaries to summaries/code.json in 0.24s
```

Each summary describes one unit of code that suss read. Here each unit is a route handler. In another project it might be a queue consumer or a Lambda.

The file is JSON, and `inspect` prints it in a form you can read.

Those `-f` flags are the ones `init` printed. If you leave them off, `extract` reads the packs from `suss.json`. When there is no such file, it picks the same ones `init` would have.

When `suss.json` lists more than one read, such as a Python API and a TypeScript client, a bare `extract` runs all of them and prints one array.

Add `-o summaries/code.json` to write that array to a file, or `--out-dir summaries` to get one file per read.

That's why the run at the top of this page wrote 3 summaries. Without a `suss.json`, the bare `extract` there also ran the contract read `init` found. Its output lists `prisma/schema.prisma`. The command above passes the packs with `-f`. It reads only the code.

On a Prisma project, run `npx prisma generate` before `extract`. The Prisma pack knows a query by the type of the client it runs on. It needs the client that command writes.

Without the generated client, `extract` lists `prisma` under Pack health as not having read anything, and the schema doesn't pair with anything.

## Map the project

```bash
npx @suss/cli map
```

<!-- suss:excerpt -->

```
suss map wrote .suss/map.html
  Routes        2 · 1 write a table
  Tables        1
  Env vars      0
  Checked       1 of 3 boundaries · 1 finding
  Not followed  0 calls in 0 functions · 0 routes affected
```

`map` reads the project, runs `check` over it, and writes one HTML page with what it found. The page shows the routes and the tables they touch, the env vars, what `check` compared, and any calls suss couldn't follow.

Open `.suss/map.html` in a browser. It doesn't load anything from the network. It works from disk, and you can send it to someone as a file.

The [lobsters example](https://suss.sh/examples/lobsters.html) is the same page for a bigger project, and [`suss map`](/reference/cli/map) lists the flags.

## Compare it against the schema

`check` needs both sides of a boundary in the same folder. `init` already printed the command that turns `schema.prisma` into the other side of every Prisma query, and the project also has a client that calls one of its routes.

`src/client.ts`:

```ts
export async function loadOrder(reference: string) {
  const response = await fetch(`/orders/${reference}`);

  if (response.status === 200) {
    return { state: "ready", order: await response.json() };
  }

  return { state: "error" };
}
```

```bash
npx @suss/cli extract -f hono -f fetch -f prisma -f node -o summaries/code.json
npx @suss/cli contract --from prisma prisma/schema.prisma -o summaries/prisma.json
npx @suss/cli check --dir summaries/ --all
```

```
Compared 2 of 3 boundaries:
  GET /orders/{reference}
    orders-api::src/api.ts::get#GET /orders/{reference} <-> orders-api::src/client.ts::loadOrder
  postgresql:Order
    prisma/schema.prisma::Order <-> orders-api::src/api.ts::get#GET /orders/{reference}
    prisma/schema.prisma::Order <-> orders-api::src/api.ts::post#POST /orders

Providers without a client to compare against:
  POST /orders
    orders-api::src/api.ts::post#POST /orders

────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:7)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: hono (http) GET /orders/:reference
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /orders/{reference}"
      provider: { transitionId: "get:response:404:ca40ca7" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] boundaryFieldUnused
  Order declares "placedAt" and code here writes to it, but the queries don't read it. suss counts a column as read only when a query selects it or filters on it, so before you treat the write as pointless, look for code that takes "placedAt" off a record it already fetched.
  provider: prisma/schema.prisma::Order (prisma/schema.prisma:1)
  consumer: prisma/schema.prisma::Order (prisma/schema.prisma:1)
  boundary: prisma (postgresql)
────────────────────────────────────────────────────────────
2 findings: 0 error, 2 warning, 0 info

If a finding here is wrong, report it. Nothing is posted until you submit the form: https://github.com/nimbuscloud-ai/suss/issues/new?template=wrong_finding.yml&title=Wrong+finding%3A+&version=0.41.0&node=22&os=macOS
```

Two boundaries had both sides in this run:

- At the route, `loadOrder` treats every status other than 200 the same way. A missing order and a failed request both end up on the screen as one generic error.
- At the table, both handlers are compared against the schema. `POST /orders` writes `placedAt`, and the project never selects or filters on it.

`POST /orders` has no caller here. suss didn't compare anything across that route. An empty finding list doesn't by itself mean the two sides agreed.

Every finding gives you the boundary, both sides, a file and line to open, and a rule you can paste if you decide to live with it. The [findings catalog](/reference/findings) explains what each kind means.

## Next steps

- [Add suss to a project](/guides/add-to-project) for a repository with
  more than one service, or a language other than TypeScript.
- [Troubleshooting](/guides/fix-an-empty-run) if `init` didn't
  match a pack, or `extract` came back empty.
- [Read a pull request](/start/read-a-pull-request) diffs two of these
  runs and posts what changed as a comment.
- [Use suss with your coding agent](/start/use-with-your-agent) lets a
  coding agent ask the same questions over MCP.
- [Four ideas](/start/four-ideas) explains the four words the rest of the
  documentation leans on.
