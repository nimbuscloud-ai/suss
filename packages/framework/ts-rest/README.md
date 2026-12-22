# @suss/framework-ts-rest

Framework pack for [ts-rest](https://ts-rest.com/) contracts, server routers, and clients in TypeScript.

```sh
suss extract -f ts-rest
```

```ts
import { initClient, initContract } from "@ts-rest/core";
import { initServer } from "@ts-rest/express";

const c = initContract();
export const contract = c.router({
  getOrder: {
    method: "GET",
    path: "/orders/:id",
    responses: { 200: c.type<{ id: string; total: number }>() },
  },
});

const s = initServer();
export const router = s.router(contract, {
  getOrder: async ({ params }) => ({
    status: 200,
    body: { id: params.id, total: 4200 },
  }),
});

const client = initClient(contract, { baseUrl: "https://api.example.com" });
export async function fetchOrder(id: string) {
  const res = await client.getOrder({ params: { id } });
  return res.status === 200 ? res.body : null;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `initContract().router({ getOrder: { method, path, responses, pathParams } })` | the declared HTTP method, path, path parameters, and response status codes for each contract endpoint |
| `const s = initServer(); s.router(contract, handlers)` | one route handler per endpoint when `initServer` is imported from `@ts-rest/express`, checked against `responses` |
| `return { status: 200, body }` | the HTTP response status code and body returned directly from a handler |
| `{ params, body, query, headers }` | which sections of the request the handler destructures |
| `initClient(contract, opts)` with `client.getOrder(...)` | an HTTP client summary for that contract endpoint, recording which `status`, `body`, and `headers` properties the caller checks |

## Options

This pack doesn't take any options.

## What it can't read

- Server routers built with `@ts-rest/fastify`, `@ts-rest/next`, or `@ts-rest/nest`, chaining `initServer().router(contract, handlers)` inline without assigning `initServer()` to a variable first, nested sub-routers inside `c.router({ orders: ordersContract })`, and single-route `s.route(contract.getOrder, handler)` registrations aren't discovered.
- When a handler delegates constructing `{ status, body }` to a helper function (`return created(order)`), suss records a plain function return instead of an HTTP status response.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-ts-rest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
