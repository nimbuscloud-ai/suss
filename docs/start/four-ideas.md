---
title: Four ideas
description: "Boundary, summary, check and pack: the four words the rest of the documentation is written in."
---

# Four ideas

Almost everything suss does comes down to four words:

| Word | What it means |
|---|---|
| [Boundary](#boundary) | Where two units of code meet and neither one can see the other. |
| [Summary](#summary) | What suss worked out about one unit of code. |
| [Check](#check) | A comparison of the summaries on either side of one boundary. |
| [Pack](#pack) | A description of one library, which tells suss what its calls do. |

Here they are on the project from the [Quickstart](/start/quickstart): a route, and the client that calls it.

<svg class="suss-diagram" viewBox="0 0 660 310" role="img" aria-labelledby="ideas-title ideas-desc">
  <title id="ideas-title">Pack, summary, boundary and check on one route and its client</title>
  <desc id="ideas-desc">The hono pack reads src/api.ts and the fetch pack reads src/client.ts. Each produces a summary: get returns 404 or 200, and loadOrder reads the body only on a 200. The two summaries meet at the boundary GET /orders/{reference}, and the check reports that the 404 has no branch in loadOrder.</desc>

  <defs>
    <marker id="ideas-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <path class="arrow-head" d="M0,1 L7,4 L0,7 Z" />
    </marker>
  </defs>

  <rect class="box" x="20" y="30" width="230" height="56" rx="6" />
  <text class="label-mono" x="135" y="53" text-anchor="middle">src/api.ts</text>
  <text class="note" x="135" y="72" text-anchor="middle">read by the hono pack</text>

  <rect class="box" x="410" y="30" width="230" height="56" rx="6" />
  <text class="label-mono" x="525" y="53" text-anchor="middle">src/client.ts</text>
  <text class="note" x="525" y="72" text-anchor="middle">read by the fetch pack</text>

  <line class="arrow" x1="135" y1="86" x2="135" y2="136" marker-end="url(#ideas-arrow)" />
  <line class="arrow" x1="525" y1="86" x2="525" y2="136" marker-end="url(#ideas-arrow)" />

  <text class="label-mono" x="330" y="124" text-anchor="middle">GET /orders/{reference}</text>

  <rect class="box-data" x="20" y="140" width="230" height="60" rx="6" />
  <text class="label" x="135" y="164" text-anchor="middle">Summary of get</text>
  <text class="note" x="135" y="184" text-anchor="middle">returns 404 or 200</text>

  <rect class="box-data" x="410" y="140" width="230" height="60" rx="6" />
  <text class="label" x="525" y="164" text-anchor="middle">Summary of loadOrder</text>
  <text class="note" x="525" y="184" text-anchor="middle">reads the body only on a 200</text>

  <line class="arrow" x1="252" y1="158" x2="406" y2="158" marker-end="url(#ideas-arrow)" />
  <line class="arrow" x1="408" y1="174" x2="254" y2="174" marker-end="url(#ideas-arrow)" />
  <text class="note" x="330" y="196" text-anchor="middle">the boundary</text>

  <line class="arrow" x1="330" y1="204" x2="330" y2="232" marker-end="url(#ideas-arrow)" />

  <rect class="box" x="200" y="236" width="260" height="56" rx="6" />
  <text class="label" x="330" y="259" text-anchor="middle">Check</text>
  <text class="note" x="330" y="278" text-anchor="middle">404 has no branch in loadOrder</text>
</svg>

## Boundary

A boundary is where two units of code meet and neither one can see the other. A route and the client that calls it are a boundary, and so are a query and the table it reads.

suss records every boundary in the same format. `check` prints the two sides it paired on each one:

```
Compared 2 of 3 boundaries:
  GET /orders/{reference}
    orders-api::src/api.ts::get#GET /orders/{reference} <-> orders-api::src/client.ts::loadOrder
  postgresql:Order
    prisma/schema.prisma::Order <-> orders-api::src/api.ts::get#GET /orders/{reference}
    prisma/schema.prisma::Order <-> orders-api::src/api.ts::post#POST /orders
```

## Summary

A summary is what suss worked out about one unit of code. It records the branches the code takes and the condition that picks each one, what each branch produces, and everything the code touched along the way.

`inspect` prints one summary per unit:

```
└─ POST /orders  (hono handler | line 20)
       if  typeof body.total !== "number"
         -> 400 { error }
           + c.req.json
       else
         -> 201 { reference }
           + c.req.json
           + db.order.create
           + writes postgresql:Order
```

## Check

A check compares the summaries on either side of one boundary and reports where the two disagree. Every finding gives you the boundary, both sides of it, and a file and line to open:

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:7)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: hono (http) GET /orders/:reference
```

## Pack

A pack describes one library to suss. It lists which calls in that library create a route and which run a query, and what each of those calls does.

You pick the packs for a run with `-f`, and `suss init` works out which ones your project needs:

```bash
suss extract -f hono -f prisma -o summaries/code.json
```

The [pack catalog](/packs/catalog) lists everything that ships inside `@suss/cli`. If your library is missing from that list, [Write a pack](/packs/write-a-pack) walks you through adding it.

## Where next

| You are | Read |
|---|---|
| Running it for the first time | [Quickstart](/start/quickstart) |
| Adopting it one step at a time | [Adopt it step by step](/guides/adopting-suss), then [Run suss in CI](/guides/ci-integration) |
| Looking something up | [CLI reference](/reference/cli/), [Findings catalog](/reference/findings), [Glossary](/reference/glossary), [FAQ](/reference/faq) |
| Reading Python or Ruby | [Read Python or Ruby](/guides/python-and-ruby) |
| Consuming the output | [Summary format](/reference/summary-format), then [IR types](/reference/ir) |

The [Glossary](/reference/glossary) has the rest of the vocabulary: transition, predicate, subject, effect, gap.
