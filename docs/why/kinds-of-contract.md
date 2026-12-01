---
title: Kinds of contract
description: What kind of truth an artifact about code can tell you, the three contracts that meet at every boundary, and where a finding's severity comes from.
---

# Kinds of contract

"Contract" is the most overloaded word in suss. At one boundary it means three different things, and the severity of a finding depends on which of the three it was compared against.

Take an invoice endpoint:

- The API document declares that `GET /invoices/:id` returns 200, 404 or 500.
- The handler never produces a 500, and somebody in the web app wrote a retry path for one anyway.
- The panel that renders the invoice treats every 200 as a live invoice, and the handler returns voided invoices as 200 too.

Each of those statements is true on its own. The trouble shows up when you put two of them side by side.

## The three contracts, in one run

Here is that endpoint as three files. The contract is a ts-rest router, so the declaration lives in the repository beside the code. An OpenAPI document read with `suss contract --from openapi` does the same job.

```ts
// src/contract.ts
export const contract = c.router({
  getInvoice: {
    method: "GET",
    path: "/invoices/:id",
    responses: {
      200: c.type<{ id: string; total: number; state: string }>(),
      404: c.type<{ error: string }>(),
      500: c.type<{ error: string }>(),
    },
  },
});
```

```ts
// src/handler.ts
export const router = s.router(contract, {
  getInvoice: async ({ params }) => {
    const invoice = await findInvoice(params.id);

    if (!invoice) {
      return { status: 404 as const, body: { error: "not found" } };
    }

    if (invoice.voidedAt) {
      return {
        status: 200 as const,
        body: { id: invoice.id, total: 0, state: "void" },
      };
    }

    return {
      status: 200 as const,
      body: { id: invoice.id, total: invoice.total, state: "open" },
    };
  },
});
```

```ts
// src/invoicePanel.ts
export async function loadInvoice(id: string) {
  const response = await fetch(`/invoices/${id}`);

  if (response.status === 200) {
    const invoice = await response.json();
    return { total: invoice.total };
  }

  throw new Error("could not load invoice");
}
```

Read both sides with `suss extract -f ts-rest -f fetch -o summaries/all.json`, which writes three summaries, then print them:

```bash
suss inspect summaries/all.json
```

```
src/db.ts
└─ findInvoice  (reachable library | line 5)
       -> return Invoice (src/db.ts)

src/handler.ts
└─ GET /invoices/{id}  (ts-rest handler | line 8)
     Contract: 200, 404, 500
       if  !findInvoice()
         -> 404 { error }
           + src/db.findInvoice →
       elif  findInvoice().voidedAt
         -> 200 { id, total, state }
           + src/db.findInvoice →
       else
         -> 200 { id, total, state }
           + src/db.findInvoice →

       !! Declared response 500 is never produced by the handler

src/invoicePanel.ts
└─ GET /invoices/{id}  (fetch client | line 1)
       if  fetch().status === 200
         -> return { total }
           + fetch
           + response.json
       else
         -> throw Error
           + fetch

3 summaries.
```

All three contracts are in that output:

| Contract | Where it is in the output |
|---|---|
| the declaration | `Contract: 200, 404, 500`, read off the router |
| the handler's | the branches listed under the handler |
| the panel's | the branches listed under the client, the ones the panel depends on |

`check` compares them pairwise:

```bash
suss check --dir summaries/
```

```
Compared 1 of 2 boundaries.

  1 boundary had nothing to pair with, so nothing was checked across it.
  Run the same command with --all to list them.

────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/handler.ts::getInvoice (src/handler.ts:8)
  consumer: src/invoicePanel.ts::loadInvoice (src/invoicePanel.ts:1)
  boundary: ts-rest (http) GET /invoices/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /invoices/{id}"
      provider: { transitionId: "getInvoice:response:404:6fc36d1" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[ERROR] providerContractViolation
  Declared response 500 is never produced by the handler
  provider: src/handler.ts::getInvoice (src/handler.ts:8)
  consumer: src/invoicePanel.ts::loadInvoice (src/invoicePanel.ts:1)
  boundary: ts-rest (http) GET /invoices/:id
────────────────────────────────────────────────────────────
[WARNING] consumerContractViolation
  Contract declares response 404 but consumer does not handle it
  provider: src/handler.ts::getInvoice (src/handler.ts:8)
  consumer: src/invoicePanel.ts::loadInvoice (src/invoicePanel.ts:1)
  boundary: ts-rest (http) GET /invoices/:id
────────────────────────────────────────────────────────────
[WARNING] consumerContractViolation
  Contract declares response 500 but consumer does not handle it
  provider: src/handler.ts::getInvoice (src/handler.ts:8)
  consumer: src/invoicePanel.ts::loadInvoice (src/invoicePanel.ts:1)
  boundary: ts-rest (http) GET /invoices/:id
────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider transition getInvoice:response:200:1c1d37b for status 200 produces body with state = "void", but no consumer branch tests for this value
  provider: src/handler.ts::getInvoice (src/handler.ts:8)
  consumer: src/invoicePanel.ts::loadInvoice (src/invoicePanel.ts:1)
  boundary: ts-rest (http) GET /invoices/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /invoices/{id}"
      provider: { transitionId: "getInvoice:response:200:1c1d37b" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider transition getInvoice:response:200:d7ed9b6 for status 200 produces body with state = "open", but no consumer branch tests for this value
  provider: src/handler.ts::getInvoice (src/handler.ts:8)
  consumer: src/invoicePanel.ts::loadInvoice (src/invoicePanel.ts:1)
  boundary: ts-rest (http) GET /invoices/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /invoices/{id}"
      provider: { transitionId: "getInvoice:response:200:d7ed9b6" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
7 findings: 1 error, 5 warning, 1 info

Not shown: 1 unhandledProviderCase (info). Run the same command with --all to see it.
```

The 500 is an error, and five findings are warnings. The one at info says the handler returns 200 in two different situations that the panel treats the same.

The difference comes from what each side of the comparison is: a specification, an observation or a derivation.

## Three kinds of truth

Every artifact about code tells you one of three sorts of thing. suss treats an artifact differently depending on which sort it is.

| Kind of truth | What it tells you | Examples | Completeness |
|---|---|---|---|
| **Specification** | what should happen | OpenAPI, TypeScript interfaces, Storybook stories, Prisma schemas, CloudFormation templates | Under-specified. Declares what is allowed, and rarely when each case fires |
| **Observation** | what did happen, once | Snapshots, Pact recordings, Playwright tests, production logs | Point samples. Covers only what was tested |
| **Derivation** | what the code does, across all paths | A suss `BehavioralSummary` | Complete over paths, limited by analyzer fidelity |

The `BehavioralSummary` is the only artifact suss produces itself, and it fills the derivation row. Every declared contract and every contract source suss reads is a specification or an observation.

The findings come from comparing one kind against another:

- **Derivation ⊄ Specification**: the code takes a path the specification never declares. The handler produces a 500 that OpenAPI does not mention.
- **Specification ⊄ Derivation**: the specification declares a case the code cannot reach. That is the error in the run above.
- **Observation ⊄ Derivation**: something happened that the code should not be able to produce. This is rare, and it is usually a bug.
- **Derivation ⊄ Observation**: the code reaches paths no test covered. That tells you where your coverage is thin.

## The three contracts at a boundary

Every boundary has all three of these, whether or not anyone writes them down. [Cross-boundary checking](/why/cross-boundary-checking) lists which checker function fires for which comparison.

| Contract | Kind of truth | Who writes it |
|---|---|---|
| [The declared contract](#the-declared-contract) | specification | a person, if anyone |
| [The provider's inferred contract](#the-provider-s-inferred-contract) | derivation | suss, from the handler |
| [The consumer's inferred contract](#the-consumer-s-inferred-contract) | derivation | suss, from the caller |

### The declared contract

**The declared contract** is the one a person wrote, and a project does not have to have one. It might be ts-rest `responses` or an OpenAPI schema, and it declares which statuses and body structures are supposed to exist.

This is a specification, and it is what most tools check against. Because a person wrote it, it can be wrong, incomplete or out of date. Where it does exist, it is the one artifact the provider team and the consumer team both point at.

In the run above it is `Contract: 200, 404, 500`, read straight off the router.

### The provider's inferred contract

**The provider's inferred contract** is a derivation. It is the set of transitions the handler produces: under condition A it returns X, and under condition B it returns Y. It covers more ground than the declaration.

It separates sub-cases inside one status code. So 200 is `{ total: 0, state: "void" }` when `invoice.voidedAt` is set and `{ total, state: "open" }` otherwise, where the declaration collapses both of those into a single entry with one body.

It also turns up gaps, such as a declared 500 that no branch produces, or a 418 the declaration never mentions.

### The consumer's inferred contract

**The consumer's inferred contract** is the other derivation. It is which status codes the caller branches on, which body fields it reads and which conditions it tests on the response.

Nobody writes this one down. The only place it exists is the consumer's own source, and that is where suss reads it from. In the run above:

- `if (response.status === 200)` means the consumer expects 200 and nothing else.
- Reading `invoice.total` means it depends on `total` being there.

Had the code tested `if (invoice.state === "void")`, suss would have recorded that the consumer separates a sub-case by a body field. This consumer does not test the body, so the run reports the two 200s as one.

## Contract shapes

The three contracts above are all HTTP. In other domains a contract can take more shapes than a schema, and a large domain usually uses several of them.

Four of the shapes below are one of the three kinds of truth. Design is intent, which suss treats as a kind of its own.

| Shape | What it declares | Kind of truth |
|---|---|---|
| **Schema** | what types cross the boundary: OpenAPI, ts-rest `responses`, GraphQL SDL, Prisma schemas, Avro and Protobuf, database DDL | specification |
| **Examples** | one valid interaction: Pact contracts, HAR captures, fixture files, curl examples in docs | observation |
| **Tests** | what should be true when X happens: Playwright specs, RTL component tests, supertest suites | observation |
| **Snapshots** | what the output looked like for one input: Jest and Vitest `.snap` files, visual-regression baselines | observation |
| **Design** | what the output should look like or do: Figma files, design tokens, accessibility specifications | intent |

Everything suss reads today is schema-shaped, across the HTTP, GraphQL, AppSync, message-bus, storage and component domains. Point `suss contract --from <source>` at one and you get summaries in the same form `extract` produces. [Contract sources](/packs/contract-sources) lists the readers that ship.

### Shapes with no reader

The other shapes have no reader. The one observation that reaches a summary comes from `suss corroborate --experimental`, which runs your code. It generates inputs that satisfy a claim's own conditions, and runs the handler on them. It records the verdict in `confidence.corroboration` as one of these:

| Verdict | Meaning |
|---|---|
| `observed` | every run agreed with the claim |
| `refuted` | at least one run disagreed, and the input that disagreed is recorded with it |
| `untested` | no run produced a verdict |

Design shapes are left out on purpose. Design files are rarely in the repository, and reading them through the Figma or design-token APIs would cost more than it gives back.

Intent your team writes is a kind of truth of its own, and suss reads it separately from the contract sources. [Check against your intent](/guides/check-against-intent) covers the two document kinds and the commands that read them.

## Severity follows the kind of truth

A finding's severity depends on which kinds of truth were compared. The file format the contract came in makes no difference:

| Comparison | Severity | What it means |
|---|---|---|
| A derivation violates a specification | `error` | The code has drifted from what it promised. That is the `providerContractViolation` in the invoice run, where the router promises a 500 and no branch produces one. |
| An observation violates a specification | `warning` | Something happened that the specification said could not happen. |
| An observation is missing for a specification case | `info` | That is a gap in coverage and not a bug. |
| Two specifications disagree | `warning` | Somebody has to reconcile them. This is the `contractDisagreement` finding. |
| Two derivations disagree | `warning` | That is why the other findings in the invoice run are warnings. |

Whether an uncovered status is a bug depends on intent the code does not state, so the run reports it and leaves the call to you.

The one exception is a status the provider returns in several situations that the consumer treats the same, when the consumer tests nothing beyond the status. That finding is reported at `info`.

The same rule assigns intent severities: a derivation that violates declared system intent is an error, and a derivation that exceeds open intent is info.
