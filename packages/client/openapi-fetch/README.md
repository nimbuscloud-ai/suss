# @suss/client-openapi-fetch

Client pack for [openapi-fetch](https://openapi-ts.dev/openapi-fetch/) in TypeScript and JavaScript.

```sh
suss extract -f openapi-fetch
```

```ts
import createClient from "openapi-fetch";

const api = createClient<paths>({ baseUrl: "/api" });

export async function getOrder(id: string) {
  const { data, error } = await api.GET("/orders/{id}", {
    params: { path: { id } },
  });
  if (error) throw new Error("lookup failed");
  return data;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `api.GET("/orders/{id}", init)` | `GET /api/orders/{id}` (and `.PUT`, `.POST`, `.DELETE`, `.OPTIONS`, `.HEAD`, `.PATCH`, `.TRACE` on a `createClient` instance) |
| `api.request("PATCH", "/orders/{id}", init)` | an HTTP client summary for that verb and OpenAPI path template |
| `createClient({ baseUrl: "/api" })` | puts `/api` in front of every call path across files (when `baseUrl` comes from runtime config, suss marks the prefix as unread instead of reporting missing routes) |
| `if (error)`, `response.ok`, `response.status` | non-2xx and status-code checks on the caller, plus `data` reads for the response body |
| `{ redirect: "manual" }` or `{ redirect: "error" }` | treats 3xx responses as returned to the caller instead of followed |
| `unwrap(await api.GET(...))` or `return { ...result, data }` | follows error checks inside helper functions, or passes status checks up to whoever called this function |

## Options

This pack doesn't take any options.

## What it can't read

- `createPathBasedClient` (`client["/orders/{id}"].GET()`) and wrapper hooks such as `openapi-react-query` (`$api.useQuery("get", "/orders")`) aren't read.
- Reading `.error` off a spread copy inside the same function (`const copy = { ...result, data }; if (copy.error)`) or passing a spread copy into a helper isn't followed as a status check.
- Spread copies that overwrite properties other than `data` (such as `{ ...result, error: undefined }`) aren't treated as passing the response back to the caller.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-openapi-fetch.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
