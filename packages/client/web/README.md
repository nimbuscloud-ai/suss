# @suss/client-web

Client pack for the standard web [`fetch`](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API) API (`-f fetch` in the CLI) in TypeScript and JavaScript.

```sh
suss extract -f fetch
```

```ts
export async function cancelOrder(id: string) {
  const res = await fetch(`https://api.example.com/orders/${id}/cancel`, {
    method: "POST",
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(await res.text());
  }
  return res.json();
}
```

## What suss reads

| You write | suss records |
|---|---|
| `fetch(url, init?)` (or on `globalThis`, `window`, `self`, `global`, or an injected `fetch` binding) | an HTTP client summary on the calling function with the resolved URL path (and host when absolute) and `init.method` (defaulting to `GET`) |
| `if (!res.ok)`, `if (res.status === 404)`, `res.json()`, `res.text()`, `res.body`, `res.headers` | which status ranges (`ok` as 200 to 299), status codes, response body fields, and headers the caller handles (including inside `.then(...)` callbacks) |
| `{ redirect: "manual" }` or `{ redirect: "error" }` | marks 3xx responses as handed back to the caller rather than followed automatically |
| a project wrapper `function api(path, method = "GET") { return fetch(...) }` | expands each caller of the wrapper with the URL path and HTTP method that caller passes, and tracks `return fetch(...)` when the wrapper hands the `Response` back |
| branches picking different URLs or methods, or several `fetch` calls in one function | one client summary per distinct method and path (recording branch conditions when a ternary, `if`, or `switch` chooses the request) |

Extracted client summaries pair against HTTP route packs (such as `-f hono`, `-f express`, or `-f rails`) and OpenAPI contracts in `suss check`, and answer `suss ask 'what calls POST /orders/:id/cancel'`.

## Options

This pack doesn't take any options.

## What it can't read

- Passing a `new Request(...)` or `new URL(...)` instance to `fetch(...)` doesn't resolve the URL path (`new Request` also leaves the HTTP method unset), preventing route pairing.
- Calls on a non-global object (`api.fetch("/orders")`) aren't matched, and `data:` URLs don't produce HTTP client summaries.
- If an options object is passed to an unread function before `fetch(url, options)`, suss treats `options.method` as potentially mutated and leaves the HTTP method unresolved.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-web.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
