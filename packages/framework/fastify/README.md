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
| `reply.code(201).send(body)`, `reply.status(201).send(body)` | a 201 response with `body` |
| `reply.send(body)` or `return body` | a response with the status set earlier on `reply` or `reply.raw`, or 200 when neither is set |
| `reply.redirect(url)` or `reply.redirect(301, url)` | a 302 redirect, or the status passed as the first of two arguments |
| `reply.code(201)`, `reply.status(201)`, `reply.statusCode = 201` | the status for the next send or return on that path (along with `reply.raw.writeHead(...)` and `reply.raw.statusCode = ...`) |
| `reply.raw.end(body)` or a stream piped into `reply.raw` | a response through Node's raw response, using the shared Fastify status or 200 |
| `return reply`, `await reply`, `reply.hijack()`, `reply.sent = true` | an unread response at low confidence on paths that haven't already sent one |
| `throw err` | a thrown error on the handler |
| `request.headers.x`, `request.query.x`, `request.params.x`, `request.body.x` | which fields of each request section the handler reads |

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

- When a handler ends with a bare `return;` or falls off the end of its body without returning a value or calling `reply.send(...)`, Fastify doesn't send a response. suss leaves that path without a response and reports an unmatched body gap.
- When a handler returns a value after calling `reply.hijack()`, suss still records a 200 response for that return even though Fastify ignores it at runtime.
- When a handler throws an error from a Fastify error helper (such as `httpErrors.notFound()`), suss records the throw without mapping it to an HTTP status code.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-fastify.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
