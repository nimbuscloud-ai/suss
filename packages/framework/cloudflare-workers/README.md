# @suss/framework-cloudflare-workers

Framework pack for [Cloudflare Workers](https://developers.cloudflare.com/workers/) in TypeScript and JavaScript.

```sh
suss extract -f cloudflare-workers
```

If your Worker mounts a router such as Hono, pass that router's pack (for example `-f hono`) in the same run.

```ts
interface Env {
  ORDERS_TABLE?: string;
  SESSIONS: KVNamespace;
  DB: D1Database;
}

export default {
  async fetch(request: Request, env: Env) {
    const table = env.ORDERS_TABLE ?? "orders";
    await env.SESSIONS.put("session:current", "active");
    const row = await env.DB.prepare("SELECT total FROM orders").first();
    return Response.json({ table, row });
  },
  async scheduled(controller: ScheduledController, env: Env) {},
  async queue(batch: MessageBatch, env: Env) {},
};
```

## What suss reads

| You write | suss records |
|---|---|
| `export default { fetch, scheduled, queue, tail }` | one summary per trigger, following handlers imported from other files |
| `addEventListener("fetch", handler)` | the same trigger summary for `"fetch"`, `"scheduled"`, `"queue"`, or `"tail"` |
| `fetch(request, env, ctx)` | an HTTP handler matching any method without a fixed path |
| `scheduled`, `queue`, `tail` | cron, queue, and tail consumers (`queue` consumers pair against `wrangler.toml`) |
| `new Response(body, { status })`, `Response.json(body, { status })` | a response with `status` (or 200) and `body` |
| `Response.redirect(url, status?)` | a 302 redirect (unless `status` is given) |
| `env.ORDERS_TABLE ?? "orders"` | a config read of `env.ORDERS_TABLE` with default `"orders"`, followed through local variables and helpers |
| `env.SESSIONS.get(key)`, `.put(key, val)`, `.delete(key)`, `.list()`, `.head(key)` | KV reads and writes when `SESSIONS` is typed `KVNamespace`, or R2 reads and writes when typed `R2Bucket` |
| `env.DB.prepare(sql)`, `env.DB.exec(sql)` | D1 table reads (`SELECT`) and writes when `DB` is typed `D1Database` |

## Options

```sh
suss extract -f cloudflare-workers=suss.workers.json
```

```json
{
  "scriptName": "orders-worker"
}
```

`scriptName` is optional. Set it to the Worker's `name` from `wrangler.toml` when you want runtime config checks to pair the Worker by name instead of by directory. Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- Store calls on `env.<BINDING>` rely on the TypeScript type on `Env` (`KVNamespace`, `R2Bucket`, or `D1Database`). In JavaScript Workers or on untyped bindings, suss records `env.<BINDING>` as a config read without recording KV, R2, or D1 accesses.
- Bracket reads on `env` (such as `env["API_KEY"]`) aren't recorded as config reads.
- `DurableObject` subclasses aren't part of the entrypoint object and aren't discovered by this pack.
- When `fetch` returns a `Response` built inside an external package whose function body isn't in your project, suss records a function return without an HTTP status code.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-cloudflare-workers.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
