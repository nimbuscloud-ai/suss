# @suss/framework-cloudflare-workers

Framework pack for [Cloudflare Workers](https://developers.cloudflare.com/workers/) in TypeScript and JavaScript.

```sh
suss extract -f cloudflare-workers
```

```ts
export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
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
| `export default { fetch, scheduled, queue, tail }` | one unit per trigger, following imported or referenced handler functions across files |
| `addEventListener("fetch", handler)` | the same trigger unit for `"fetch"`, `"scheduled"`, `"queue"`, or `"tail"` registered at module level |
| `fetch` trigger | an HTTP handler serving every method (`*`) with an unset path (run `-f hono` or another router pack alongside it if the Worker mounts a router) |
| `scheduled`, `queue`, and `tail` triggers | message-bus consumers on `cloudflare-cron`, `cloudflare-queues`, and `cloudflare-tail` (paired against `wrangler.toml` by `@suss/contract-wrangler`) |
| `new Response(body, { status })`, `Response.json(body, { status })` | a response with `status` (or 200 when `status` isn't set) and `body` |
| `Response.redirect(url, status?)` | a 302 redirect (unless `status` is given) |
| `env.ORDERS_TABLE ?? "orders"` | a runtime config read (`env.ORDERS_TABLE`, default `"orders"`) off the trigger's second parameter, followed into local variables and helper functions |
| `env.SESSIONS.get(key)`, `.getWithMetadata(key)`, `.head(key)`, `.list()`, `.put(key, val)`, `.delete(key)` | reads and writes on `cloudflare-kv` (when typed as `KVNamespace`) or `r2` (when typed as `R2Bucket`), named after the binding |
| `env.DB.prepare(sql)` and `env.DB.exec(sql)` | SQLite reads (`SELECT`) and writes on `d1` (when typed as `D1Database`), named after the binding |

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

- Store calls on `env.<BINDING>` rely on the TypeScript type on `Env` (`KVNamespace`, `R2Bucket`, or `D1Database`). In JavaScript Workers or on untyped bindings, suss records `env.<BINDING>` as a config read and doesn't record storage accesses.
- When a class stores `env` on a field (such as `this.env.API_KEY`) or code reads `env["API_KEY"]` with bracket syntax, suss doesn't follow the read.
- `DurableObject` subclasses aren't part of the entrypoint object and aren't discovered by this pack.
- When `fetch` returns a response from a custom project helper (such as `return jsonResponse(data)`), suss records a generic return without an HTTP status code.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-cloudflare-workers.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
