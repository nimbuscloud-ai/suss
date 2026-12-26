# @suss/framework-fastify

Framework pack for [Fastify](https://fastify.dev/) in TypeScript and JavaScript.

```sh
suss extract -f fastify
```

```ts
import Fastify from "fastify";

const app = Fastify();

app.get("/orders/:id", async (request, reply) => {
  const order = await findOrder(request.params.id);
  if (!order) {
    return reply.code(404).send({ error: "not found" });
  }
  return order;
});
```

## What suss reads

| You write | suss records |
|---|---|
| `app.get("/orders/:id", handler)` | `GET /orders/:id` (and `.post`, `.put`, `.delete`, `.patch`, `.head`, `.options`, `.all` on `Fastify()` or `fastify()`) |
| `app.route({ method, url, handler })` | the same, with one route for each method when `method` is a list |
| `preHandler`, `onRequest` and the other hooks in a route's options | what each hook sends, on the route it runs for |
| `app.addHook("preHandler", fn)` and the other hooks | the same, on every route of the app and its plugins |
| `reply.code(201).send(body)`, `reply.status(201).send(body)` | a 201 response with `body` |
| `reply.send(body)` or `return body` | a 200 response, or the status set earlier on that path |
| `reply.code(201)`, `reply.status(201)`, `reply.statusCode = 201` | sets the status for the next send or return on that path |
| `reply.raw.writeHead(201)`, `reply.raw.end(body)` | sets the status or sends a response through Node's raw response (including piped streams) |
| `reply.redirect(url)` or Fastify 4's `reply.redirect(301, url)` | a 302 redirect, or the status passed first in Fastify 4's two-argument form |
| `return reply`, `await reply`, `reply.hijack()`, `reply.sent = true` | marks a path that hasn't sent a response as an unread response at low confidence |
| `throw err` | an uncaught error on the route |
| `request.headers.x`, `request.query.x`, `request.params.x`, `request.body.x` | which request fields the handler reads |

## Route options and hooks

```ts
app.route({ method: ["GET", "HEAD"], url: "/orders", preHandler: requireUser, handler: listOrders });
app.get("/orders/:id", { preHandler: [requireUser, checkId] }, getOrder);
```

A hook can be one function or a list, and each one gets a summary of its own. If `requireUser` sends a 401, all three routes above list it. A hook that runs after the response has gone out, such as `onResponse`, doesn't add to what the route sends.

`app.addHook("onRequest", requireUser)` puts the hook on every route of the app and of the plugins in it, even those written before the call. A hook added inside a plugin stays in that plugin, unless `fastify-plugin` wraps it.

Many hooks call a package to do the check, as in `await request.jwtVerify()`. suss can't see what that call sends or throws, so each route the hook runs for gets a gap that says where the call is. If a client handles a 401 from that route, `suss check` reports the branch as dead at low confidence, with that call as the reason.

The options can be in a variable, spread from another object or imported. When suss can't read part of them, it still lists the route and says which part is missing.

## Plugins

```ts
app.register(orders, { prefix: "/v1" });
app.register(import("./users.js"), { prefix: "/v1" });

async function orders(one: FastifyInstance) {
  one.get("/orders/:id", getOrder);
}
```

suss follows each plugin written in the project and puts the prefix in front of its routes, so this gives `GET /v1/orders/:id`. A plugin can register others, and their prefixes add up. A plugin wrapped in `fastify-plugin` registers on the app outside it and ignores the prefix, as in Fastify.

It also follows a loop that lists a folder and registers the plugin of each file, as in `for (const file of fs.readdirSync(jobs)) app.register(import(path.join(jobs, file)), { prefix: "/jobs" })`.

## Route helpers

```ts
export function registerCrud(app: FastifyInstance, name: string, handlers: Handlers) {
  app.get(`/${name}`, handlers.list);
  app.post(`/${name}`, handlers.create);
}

registerCrud(app, "users", userHandlers);
registerCrud(app, "orders", orderHandlers);
```

suss finds project functions that take a Fastify app and reads the routes they register against their parameters. Each call site expands into its routes (`GET /users`, `POST /users`, `GET /orders`, `POST /orders`). If suss reads a helper that doesn't match any calls, it shows up under `no-helper` in [pack health](../../../docs/guides/fix-an-empty-run.md).

## Options

This pack doesn't take any options. If an older config file still sets `registrationHelpers`, suss prints a warning telling you to delete it and keeps going. Any other key in a config file stops the run with an unknown-option error.

## What it can't read

suss tells you about some of the calls it skips:

| You write | What suss says |
|---|---|
| `app.register(autoload, { dir })`, or a plugin from a folder whose name is in an environment variable | `suss check` lists the call under `Not read`, with its file and line. The routes that plugin adds are missing. A client's call under the plugin's prefix isn't reported, because the route may be in there. |
| `app.register(cookie)`, or another plugin that `src/packages.ts` lists as adding no route | Nothing. |
| `app.register(somePlugin)` from a package that isn't listed | The call is under `Not read`. A client's call under the plugin's prefix to a route suss doesn't have is reported at low confidence. |
| `app.addHook("preHandler", app.authenticate)`, or any hook suss can't follow to a function in the project | The call is under `Not read`. Each route the hook runs for also gets a gap saying the hook may change what the route sends. |

- `suss check` lists `setErrorHandler` and `setNotFoundHandler` under `Not read` too. The responses they send are missing.
- When two plugins pass their apps to one helper, the routes in it have no path, and a gap says so.
- When suss can't read a plugin's prefix, its routes keep the path they're written with, at low confidence.
- For a plugin with the prefix `x` inside one with the prefix `/v1/`, suss gives the path Fastify 5 does, `/v1/x/a`. Fastify 4 serves `/v1//x/a`.
- suss doesn't read a call chained on another route, such as the second one in `app.get("/a", a).get("/b", b)`. It does read a route called on `app.withTypeProvider()`.
- When a route's options set a hook from a package, or one suss can't follow such as `app.authenticate`, the route gets a gap that says which hook it is. The responses that hook sends are missing.
- A status that a `preSerialization` or `onSend` hook sets with `reply.code(...)` isn't recorded.
- An error a hook passes to its callback, as in `done(new Error("no"))`, isn't recorded.
- A bare `return;` or falling off the end of a handler doesn't record a response on that branch. suss only flags the handler with an unrecognized-exit warning when none of its branches sends or returns a response.
- Fastify 5's two-argument `reply.redirect(url, 301)` puts the URL first, and suss reads that first argument in the status slot instead of recording `301`.
- When a handler returns a value after calling `reply.hijack()`, suss still records a 200 response for that return even though Fastify ignores it at runtime.
- When a handler throws an error from a Fastify error helper (such as `httpErrors.notFound()`), suss records the thrown error without an HTTP status code.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-fastify.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
