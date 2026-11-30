# @suss/client-openapi-fetch

Client pack for [openapi-fetch](https://openapi-ts.dev/openapi-fetch/), the fetch client typed by the paths `openapi-typescript` generates.

## What this package is

`@suss/client-openapi-fetch` exports a `PatternPack`. A function that calls a client `createClient` made is a client of the route in the call:

```ts
import createClient from "openapi-fetch";

const api = createClient<paths>({ baseUrl: "/api" });

export async function readItem(id: string) {
  const { data, error } = await api.GET("/items/{id}", { params: { path: { id } } });
  if (error) {
    throw new Error("no item");
  }
  return data;
}
```

`readItem` comes back as a client of `GET /api/items/{id}`. The path is the OpenAPI path template as written, so it pairs with the route without reading the parameters.

- **Requests**: `GET`, `PUT`, `POST`, `DELETE`, `OPTIONS`, `HEAD`, `PATCH` and `TRACE`, each with the path first and the request init after it, and `request(method, path, init)`, which takes the verb as written. The client is the default export or the named `createClient`, called in the same file or imported from where it was made.
- **The base URL**: the `baseUrl` the client is made with goes in front of every path, with one trailing slash removed, as openapi-fetch does. A base computed at run time leaves the path as the call writes it and marks part of the URL as unread.
- **The result**: `data` is the body, and `error` is set exactly when the response is not ok, so `if (error)` and `error !== undefined` read as a test that the status is outside 2xx, whether the caller destructures it or reads it off the result. `response.ok` and `response.status` read as the status, the way fetch's do. A refused request comes back as a result, not as an exception. A redirect is followed, unless the init sets `redirect` to `manual` or `error`.
- **A helper handed the result**, `unwrap(await api.GET(path))` or `unwrap(result)`, is read as part of the caller, so a helper that throws on `result.error !== undefined || !result.response.ok` handles every failure.
- **A function that returns the call**, outright or as one arm of a conditional, hands the response to its caller, so the coverage and contract checks do not ask it to handle a status. So does one that returns a copy of the result with only `data` written over, `return { ...result, data: normalize(result.data) }`. The result is a plain object, so the copy keeps `error` and `response`.

## Where it stops

- **A copy of the result read in the same function**, `const copy = { ...result, data }; if (copy.error)`, is not read as a test of the result, and a copy handed to a helper is not followed into it.
- **A copy that writes over anything but `data`**, such as `{ ...result, error: undefined }`, is not read as handing the response back.
- **`createPathBasedClient`**, which writes `client["/items/{id}"].GET()`, is not read.
- **openapi-react-query** and other wrappers that take the method as a string, `$api.useQuery("get", "/items")`, are not read.

## Usage

```sh
suss extract --dir web -f openapi-fetch -f react
```

`suss init` adds the pack when the project depends on `openapi-fetch`.

## Where it fits in suss

The pack declares its calls with `@suss/recognize`'s `httpRequests`. It has no analysis of its own.

## Coverage

![coverage](../../../.github/badges/coverage-openapi-fetch.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).
