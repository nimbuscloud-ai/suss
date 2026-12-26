# @suss/framework-hono

Framework pack for [Hono](https://hono.dev/) in TypeScript and JavaScript, including `@hono/zod-openapi`.

```sh
suss extract -f hono
```

```ts
import { Hono } from "hono";

const app = new Hono();

app.get("/orders", requireCaller, (c) => c.json(orders, 200));
app.route("/admin", adminApp);
```

## What suss reads

| You write | suss records |
|---|---|
| `app.get("/orders", handler)` | `GET /orders` (and `.post`, `.put`, `.delete`, `.patch`, `.options`, `.all` on `Hono` or `OpenAPIHono`) |
| `app.openapi(route, handler)` | the method and path from `createRoute({ method, path, responses })`, checked against `responses` |
| `app.route("/admin", adminApp)` | the routes in `adminApp` with `/admin` in front, including across imports and nested mounts. `adminApp.get("users")` and `adminApp.get("/users")` both give `/admin/users`, as in Hono |
| `app.use(logRequest, requireCaller)` or `app.use("/admin/*", requireCaller)` | a middleware summary for each function, linked to the routes registered after it, also on an app that's mounted after it. `/admin/*` covers `/admin` and everything below it, and `/admin` covers that path alone |
| `app.get("/orders", requireCaller, handler)` | `requireCaller` as middleware on that route |
| `app.use(basicAuth({ ... }))`, `zValidator("json", schema)` | the 401 or the 400 on each route behind it. The pack lists what Hono's own middleware and its validators send. `cors()`, `logger()` and others that let every request through leave nothing on a route |
| `createMiddleware(requireCaller)` | the same as `requireCaller` alone |
| `app.onError(onFailure)` | an error-handler summary that runs when a route throws |
| `new OpenAPIHono({ defaultHook })` | `defaultHook` as the validation hook when a request fails the route schema |
| `c.json(body, 201)`, `c.text(...)`, `c.body(...)` | a 201 response, the status from an earlier `c.status(...)`, or 200 when neither is set |
| `c.redirect(url, status?)`, `c.notFound()` | a 302 redirect (unless `status` is given) and a 404 response |
| `throw new HTTPException(403)` | a 403 response (500 when the status isn't a literal number) |
| `c.req.header(...)`, `.query(...)`, `.param(...)`, `.json()` | which sections of the request the handler reads |

## Route helpers

```ts
export function registerCrud(app: Hono, name: string, handlers: Handlers) {
  app.get(`/${name}`, handlers.list);
  app.post(`/${name}`, handlers.create);
}

registerCrud(app, "users", userHandlers);
registerCrud(app, "orders", orderHandlers);
```

suss finds project functions that take a `Hono` or `OpenAPIHono` app and reads the routes they register against their parameters. Each call site expands into its routes (`GET /users`, `POST /users`, `GET /orders`, `POST /orders`). If suss reads a helper that doesn't match any calls, it shows up under `no-helper` in [pack health](../../../docs/guides/fix-an-empty-run.md).

## Options

This pack doesn't take any options. If an older config file still sets `registrationHelpers`, suss prints a warning telling you to delete it and keeps going. Any other key in a config file stops the run with an unknown-option error.

## Hono versions

The pack follows Hono 4. suss reads a project on Hono 3 by the same rules, and one of them is different there: `app.use(fn)` without a path covers the last path the app used, and in Hono 4 it covers every path.

## What it can't read

- When `app.route(prefix, sub)` can't follow `sub` to a `Hono` app or `prefix` isn't a plain string, suss lists those routes without the prefix.
- When suss can't follow `fn` in `app.use(fn)` or `app.onError(fn)`, and the pack's list doesn't have it, each route gets a gap that says so. A client's branch on a redirect or a failure there is dead at low confidence only. `some(...)` from `hono/combine` is one of these.
- Hono takes request field names as string arguments (`c.req.header("x-tenant-id")`). suss records which section the handler reads (`headers`, `query`, `params`, or `body`), not the individual field name.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-hono.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
