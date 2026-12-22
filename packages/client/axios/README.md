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
| `axios.get("/orders")`, `.post(...)`, `.put(...)`, `.delete(...)`, `.patch(...)`, `.head(...)`, `.options(...)` | an HTTP client summary for `GET /orders` (or the matching verb) on the calling function |
| `axios({ url, method })`, `api({ url, method })`, `axios.request(config)` | an HTTP client summary using `config.method` (`GET` when omitted) and `config.url` |
| `axios.create({ baseURL: "/api" })` | puts `/api` (or the path of an absolute `baseURL`) in front of calls on that instance across files |
| `axios.defaults.baseURL = process.env.API_URL` | marks relative calls without an instance `baseURL` as having an unread runtime base URL, preventing false missing-route findings |
| `res.data`, `res.status`, `res.headers` | which response fields and status codes the caller inspects |
| `try { await api.get(...) } catch (err) { ... }` | treats non-2xx responses as thrown errors handled in `catch`, and follows 3xx redirects unless `maxRedirects: 0` is set |
| `return api.get(...)` or `return { ...res, data: res.data.items }` | passes status-handling checks up to whoever called this function |
| `static get(path: string) { return api.get(path); }` | creates a separate client summary for each caller that passes a literal path such as `Api.get("/orders/1")` |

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

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-axios.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
