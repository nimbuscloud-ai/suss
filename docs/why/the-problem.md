---
title: The problem
description: Code arrives faster than anyone can read it, and a change that passes review, the type checker and the tests can still break a caller.
---

# The problem

Code arrives faster than anyone can read it. Once a team is working with coding agents, the pull requests get bigger and they arrive more often.

A reviewer falls back on the diff and on the tests, and neither one closes that gap:

- A diff shows you which lines of text changed, and you still have to work out what the service does now. A field dropped from one response object looks like a single edited line among all the rest.
- A test only checks what its author thought to check. When the model that wrote the change also wrote the tests, all they confirm is that the change does what the model meant.

The reviewer needs a description of what the change does that didn't come from whoever wrote it. suss reads the source and writes that description. It doesn't use AI. The same source gives the same description every time.

## Example

This Express route grew a branch. While a payment is pending, the response leaves `receiptUrl` out.

```ts
// src/routes.ts
router.get("/orders/:id", async (req, res) => {
  const order = await db.findOrder(req.params.id);

  if (order.status === "pending") {
    res.json({ id: order.id, status: order.status });
    return;
  }

  res.json({ id: order.id, status: order.status, receiptUrl: order.receipt });
});
```

The caller reads `receiptUrl` off every 200:

```ts
// src/receiptLink.ts
export async function receiptLink(id: string) {
  const response = await client.get(`/orders/${id}`);

  if (response.status === 200) {
    return response.data.receiptUrl;
  }

  throw new Error("could not load the order");
}
```

Both files compile, and they'll keep compiling however many branches the route grows. `response.data` is `any`, both replies are valid JSON, and there isn't a test for a pending order. `receiptLink` returns `undefined` for every pending order.

## The report

Read both files, then print what suss found:

```bash
suss extract -f express -f axios -o summaries/all.json
suss inspect summaries/all.json
```

```
src/receiptLink.ts
└─ GET /orders/{id}  (axios client | line 5)
       if  client.get().status === 200
         -> return
           + client.get
       else
         -> throw Error
           + client.get

src/routes.ts
└─ GET /orders/{id}  (express handler | line 5)
       if  db.findOrder().status === "pending"
         -> 200 { id, status }
           + db.findOrder
       else
         -> 200 { id, status, receiptUrl }
           + db.findOrder

     Could not follow:
       The call to db.findOrder lands on a declaration without a body. What runs there is missing from this summary

2 summaries.
```

suss worked that description out from the source, and it also reports where it fell short. `db.findOrder` is declared here without a body. Part of the route went unread.

The route returns 200 with two different bodies, and the caller handles both of them in one branch. `suss check` reports that:

```bash
suss check --dir summaries/ --all
```

```
[WARNING] unhandledProviderCase
  Provider transition get:response:200:667e122 for status 200 has body field receiptUrl that other transitions lack, but the consumer has no branch that tests for this field
  provider: src/routes.ts::get (src/routes.ts:5)
  consumer: src/receiptLink.ts::receiptLink (src/receiptLink.ts:5)
  boundary: express (http) GET /orders/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /orders/{id}"
      provider: { transitionId: "get:response:200:667e122" }
      reason: TODO say why you accept this
```

The same run reports one more finding, at info: the route returns 200 in two different situations, and the caller treats them the same. The caller never reads `status`, the field that tells them apart.

## Other boundaries

A route is one kind of boundary. suss reads the same sort of description from a queue consumer or from a table a query selects from.

It then compares that against whatever is on the other side, such as the deploy template that wires up the queue or the schema that declares the table. [Cross-boundary checking](/why/cross-boundary-checking) explains how that comparison works.

## Repeatability and privacy

suss reads the code without running it and without using AI. The same source gives the same answer on every run, and every claim points at a file you can open.

Your code stays on your machine. The only network call suss makes without being asked is a check for a newer release, only in an interactive terminal, and `SUSS_NO_UPDATE_NOTICE` turns it off.

### Speed

suss caches what it read for each file. After the first read, it reads again only the files that changed. The MCP server reads a file again whenever it changes. What it returns describes the tree as it is now.

Reading lobsters, a public Rails app with a JavaScript front end, with suss 0.40 on an Apple M2 Max:

<div class="suss-facts">
  <div><b>7.5 s</b><span>First read: 200 routes, Ruby and TypeScript</span></div>
  <div><b>1.9 s</b><span>Second read, no files changed</span></div>
  <div><b>3.1 s</b><span>Read again after editing one controller</span></div>
</div>

Large TypeScript projects take longer. A first read of a large public NestJS server takes about three minutes of CPU time and 12 GB of memory, and the [changelog](/reference/changelog) has the numbers for each release.

## Limits {#where-suss-stops}

- TypeScript is the furthest along. In Python and Ruby, suss reads routes, database calls, outbound HTTP, background jobs and tests, with fewer packs than TypeScript has. See [Read Python or Ruby](/guides/python-and-ruby). In Go it reads routes, database calls and outbound HTTP through the standard library. See [Go](/reference/compatibility#go).
- One run reads one repository. To check across two repositories, you publish one side's summaries and hand them to the other side's run. See [Work across services](/guides/work-across-services).
- Tracking a boundary over time and alerting on a regression are up to whatever you build on top of the summaries.
- suss describes what the code does, and it doesn't decide whether that's correct. If a handler returns 200 on every path where it should return 404, suss produces a summary that its caller agrees with.
- To state what should happen, your team writes an intent document. See [Check against your intent](/guides/check-against-intent).
- Some code is too dynamic to read statically. suss marks a condition it couldn't take apart as opaque, and it lists the calls it couldn't follow. Both show up in the output.
- suss reads code. It can't see a deploy's runtime configuration or the data in your database.
- suss reads a library only through a pack for it, and a library without a pack is a gap until someone [writes one](/packs/write-a-pack). The [pack catalog](/packs/catalog) lists the packs that ship today, and [Compatibility](/reference/compatibility) has the rest of the limits.

[Compared to other tools](/why/compared) goes through what your type checker, linter, specs and contract tests each see, and what suss adds.
