# @suss/client-axios

Client pack for [axios](https://axios-http.com/) HTTP requests in TypeScript and JavaScript.

```sh
suss extract -f axios
```

```ts
import axios from "axios";

export const api = axios.create({ baseURL: "/api" });

export async function getOrder(id: string) {
  const res = await api.get(`/orders/${id}`);
  return res.data;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `axios.get("/orders")`, `.post(...)`, `.put(...)`, `.delete(...)`, `.patch(...)`, `.head(...)`, `.options(...)` | a client unit for `GET /orders` (or the matching verb) on the enclosing function |
| `axios({ url, method })`, `api({ url, method })`, `axios.request(config)` | a client unit using `config.method` (`GET` when omitted) and `config.url` |
| `axios.create({ baseURL: "/api" })` | `/api` (or the path part of an absolute `baseURL`) in front of calls on that instance, including across files and barrel re-exports |
| `axios.defaults.baseURL = process.env.API_URL` | an unread runtime URL prefix on relative calls that don't have an instance `baseURL` |
| `res.data`, `res.status`, `res.headers`, and `catch` blocks | response body, status, and non-2xx failure handling (axios rejects outside 2xx and follows redirects unless `maxRedirects: 0` is set) |
| `return api.get(...)` or `return { ...res, data: res.data.items }` | a response handed back to the caller, leaving status checks to the caller |
| `static get(path: string) { return api.get(path); }` | a client summary for each caller that passes a literal path, such as `Api.get("/orders/1")` |

## Options

This pack doesn't take a config file. Setting the removed `factories` key in a config file stops the run and points you to a dependency stub.

When an external package wraps `axios.create(...)` in a custom client factory, declare a stub under `suss/stubs/`:

```yaml
# suss/stubs/acme-http.yaml
package: "@acme/http"
statements:
  - kind: performs-call
    system: axios
    export: createApiClient
    spec: {}
```

## What it can't read

- Calling a renamed default import directly (`import ax from "axios"; ax.get(...)`) isn't matched. Calling `ax.create(...)` on a renamed import still works.
- Wrapper delegation only follows one hop (`Api.get` calling `api.get` works, while a wrapper calling a second wrapper doesn't).
- When an axios instance arrives as a function parameter or behind a conditional rather than tracing back to `axios.create(...)` (or a stubbed factory), suss skips it rather than guessing a route.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-axios.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
