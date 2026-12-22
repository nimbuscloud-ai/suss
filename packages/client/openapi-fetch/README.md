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
| `api.GET("/orders/{id}", init)` | `GET /api/orders/{id}` (and `.PUT`, `.POST`, `.DELETE`, `.OPTIONS`, `.HEAD`, `.PATCH`, `.TRACE` on a client from default or named `createClient`) |
| `api.request("PATCH", "/orders/{id}", init)` | a client unit for the verb and OpenAPI path template passed in |
| `createClient({ baseUrl: "/api" })` | `/api` (without a trailing slash) in front of every call path across files, or marks part of the URL as unread when `baseUrl` is computed at runtime |
| `data`, `error`, `response.ok`, `response.status` | body and non-2xx checks (`error` is set whenever the status is outside 2xx; redirects are followed unless `init.redirect` is `"manual"` or `"error"`) |
| `unwrap(await api.GET(...))` or `return { ...result, data: map(result.data) }` | result checks inside project helpers, and responses (or spread copies overriding only `data`) handed back to the caller |

## Options

This pack doesn't take any options.

## What it can't read

- `createPathBasedClient` (`client["/orders/{id}"].GET()`) and wrapper hooks such as `openapi-react-query` (`$api.useQuery("get", "/orders")`) aren't read.
- Reading `.error` off a spread copy inside the same function (`const copy = { ...result, data }; if (copy.error)`) or passing a spread copy into a helper isn't followed as a status check.
- Spread copies that overwrite properties other than `data` (such as `{ ...result, error: undefined }`) aren't treated as handing the response back to the caller.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-openapi-fetch.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
