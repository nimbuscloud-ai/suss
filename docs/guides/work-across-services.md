---
title: Work across services
description: Extract each service into one folder and check them together. suss compares a handler in one repo with the client that calls it from another.
---

# Work across services

Run one `extract` per service into the same folder, then one `check` over the folder.

```bash
npx @suss/cli extract -p services/catalog/tsconfig.json -f hono -o summaries/catalog.json
npx @suss/cli extract -p apps/storefront/tsconfig.json -f fetch -o summaries/storefront.json
npx @suss/cli check --dir summaries/
```

suss pairs summaries by boundary. It compares a handler in one service with the client that calls it in another, whichever run wrote them.

Order doesn't matter, because `check` reads whatever is in the folder. Each team writes the extract command for its own service. The pipeline runs all of them.

## Two repos

When the two sides live in separate repositories, the provider writes its summaries to a file its repo checks in:

```bash
# in the catalog-api repo
npx @suss/cli extract -p tsconfig.json -f hono -o suss/catalog.json
git add suss/catalog.json
```

The consumer copies that file in next to its own and checks the pair:

```bash
# in the storefront repo
cp ../catalog-api/suss/catalog.json summaries/
npx @suss/cli extract -p tsconfig.json -f fetch -o summaries/storefront.json
npx @suss/cli check --dir summaries/
```

The file means the same thing in the consumer's repo as it did in the provider's. `extract` writes file paths relative to the project it read, and the format has nothing machine-specific in it. [Publish summaries](/guides/publish-summaries) shows how to ship the file inside the package instead of copying it.

You can also pass both files, when the folder has more in it than the pair you want:

```bash
npx @suss/cli check summaries/catalog.json summaries/storefront.json
```

## Removed field

The catalog service used to send a discounted price and no longer does:

```ts
// catalog-api/src/api.ts
app.get("/products/:sku", async (c) => {
  const product = await lookup(c.req.param("sku"));

  if (!product) {
    return c.json({ error: "no such product" }, 404);
  }

  return c.json({ sku: product.sku, title: product.title, price: product.price });
});
```

The storefront still reads it:

```ts
// storefront/src/product.ts
export function loadProduct(sku: string) {
  return fetch(`/products/${sku}`)
    .then((res) => res.json())
    .then((product) => product.discountedPrice);
}
```

Neither repository imports the other, and they don't share a type. `check` reports it anyway:

```
Compared 1 boundary.

────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:5)
  consumer: src/product.ts::loadProduct (src/product.ts:1)
  boundary: hono (http) GET /products/:sku
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /products/{sku}"
      provider: { transitionId: "get:response:404:9cb77da" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "discountedPrice", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: src/api.ts::get (src/api.ts:5)
  consumer: src/product.ts::loadProduct (src/product.ts:1)
  boundary: hono (http) GET /products/:sku
  to silence this one, add to the rules in .sussignore.yml:
    - kind: misreadProviderResponse
      boundary: "GET /products/{sku}"
      provider: { transitionId: "get:response:200:fed8467" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
2 findings: 1 error, 1 warning, 0 info

suss met a call it could not follow in one unit, of 2, so that one is described in part. `suss inspect` says which calls.
```

The error gives a file and a line for each side. The fix is a two-line diff in whichever repo was wrong. The warning above it comes from the same pair, seen from the other direction. The catalog service returns 404, and the storefront has no branch for it.

## Workspace setup

At a repo root, `init` reads the workspace declaration, from `package.json` workspaces, `pnpm-workspace.yaml`, `lerna.json` or `turbo.json`, and reports on each package under it:

```
✓ Found 2 projects to read in /home/dana/shop

  services/catalog     hono, fetch, node
  services/storefront  react, fetch, node

1. Install suss

   npm install --save-dev @suss/cli

2. Read each side into one folder

   suss extract --dir services/catalog -f hono -f fetch -f node -o summaries/services-catalog-code.json
   suss extract --dir services/storefront -f react -f fetch -f node -o summaries/services-storefront-code.json

3. Compare them

   suss check --dir summaries/

   It exits non-zero on an error. These commands work as a CI step.
   A finding you accept goes in .sussignore, and check prints the rule to paste.
```

You get one line per package with the packs it needs, and one set of steps with every package's extract command in it.

Without `--plain`, `init` asks which packages to set up and then writes one `suss.json` for all of them. When the output is piped or the run is in CI, it prints the commands instead.

## Two services on one path {#two-services-that-serve-the-same-path}

When two services both serve `GET /users`, suss sees one boundary. A client inside one of those services is compared with its own service's route. A client anywhere else could reach either one. `check` doesn't compare it with either, and prints an `ambiguousProvider` warning:

```
[WARNING] ambiguousProvider
  web::src/users.ts::loadUsers calls GET /users, and 2 services serve it (auth, directory). There is nothing here that says which one it reaches. suss didn't check any pair. Give the client the base URL it calls, or check one service at a time.
  provider: src/api.ts::get (src/api.ts:3)
  consumer: src/users.ts::loadUsers (src/users.ts:1)
  boundary: fetch (http) GET /users
```

An OpenAPI document belongs to the package it's in, so `services/auth/openapi.yaml` is compared with the code of `auth` and not with `directory`. A service that only has a document for the path counts as serving it. A document at the top of the repository counts for every service.

When the client writes out a host that one document lists under `servers`, such as `https://auth.example.com/users`, suss compares it with that document and the service it describes.

To compare that client, check it against one service at a time:

```bash
npx @suss/cli extract -p services/auth/tsconfig.json -f hono -o auth/api.json
cp summaries/web.json auth/
npx @suss/cli check --dir auth/
```

## Two GraphQL services behind one frontend

A GraphQL schema file belongs to the package it's in, the same as an OpenAPI document. When two services both have `Query.user`, a client inside one of them is compared with that service's schema. A client in a third package gets an `ambiguousProvider` warning, and an error only for a field that neither schema has.

A frontend that sends some operations to one GraphQL service and some to another usually builds two Apollo clients and picks one per call. suss reads which client each call picks, through the project's own hook too.

Tell it which service each client talks to, by the endpoint the client is built with, in the Apollo pack's options:

```json
{
  "clients": {
    "/graphql": "schema/legacy.graphql",
    "https://events.appsync-api.example.com/graphql": "schema/appsync.graphql"
  }
}
```

Each operation then pairs with its own service's schema. An operation whose client suss can't tie to one service is listed as not checked, with the reason, instead of being compared with a schema it may never reach.

Set `"unboundClients": "pairWithAll"` in the same options to compare such an operation with every schema that has its fields instead, with a warning that says the match is ambiguous. The [Apollo pack](https://github.com/nimbuscloud-ai/suss/blob/main/packages/client/apollo/README.md#options) shows the spellings it reads.

## A spec instead of the other side's code

`suss contract` reads a spec and writes it out in the same format as `extract`. The other side can then be an OpenAPI document, a Prisma schema or a CloudFormation template instead of code:

```bash
npx @suss/cli contract --from openapi ../catalog-api/openapi.yaml -o summaries/catalog.json
npx @suss/cli check --dir summaries/
```

In [Check against OpenAPI](/guides/check-against-openapi), suss compares the spec, the handlers behind it and the client that calls it in one run. [Contract sources](/packs/contract-sources) lists what `--from` accepts.
