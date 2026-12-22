# Design of `@suss/framework-cloudflare-workers`

The [README](./README.md) lists what this pack reads for Cloudflare Workers.

## Unset path on `fetch`

Unlike Express or Hono, a plain Cloudflare Worker doesn't register route paths. Routing inside `fetch(request, env, ctx)` typically branches on `new URL(request.url).pathname` with `if` statements or a `switch`, while the external host and path pattern (`example.com/api/*`) live in `wrangler.toml` or Terraform.

`TRIGGERS.fetch` therefore binds to a single REST handler unit with `method: "*"` and `path: null`. An unset path never pairs with HTTP client summaries, preventing fabricated routes from pairing with the wrong callers. When a Worker delegates `fetch` to a router framework such as Hono, running `-f hono` alongside `-f cloudflare-workers` lets the router pack claim the individual route handlers while this pack reads trigger bindings and store calls.

## Non-HTTP triggers and `wrangler.toml` pairing

`scheduled`, `queue`, and `tail` are discovered from the same default-export object (and module-level `addEventListener` calls), each on a distinct message-bus wire with `channel: null`:

- `scheduled`: `worker` unit on `cloudflare-cron`
- `queue`: `consumer` unit on `cloudflare-queues`
- `tail`: `consumer` unit on `cloudflare-tail`

Worker source code never names the queue or cron schedule feeding those triggers. `@suss/contract-wrangler` reads `queues.producers` and `queues.consumers` in `wrangler.toml` to pair `queue` triggers, while `cloudflare-cron` and `cloudflare-tail` stay unpaired producerless platform wires (like AWS EventBridge schedules) that `@suss/checker` exempts from orphan-consumer findings.

Because a Worker entrypoint doesn't have to import any Cloudflare package to export `{ fetch }`, neither `entrypointObject` nor `listener` sets `requiresImport`.

## `handedIn("env")` and typed store bindings

Every trigger on the default-exported object marks parameter 1 with `handedIn: [{ at: 1, name: "env" }]` (service-worker `addEventListener` handlers only receive the event argument and don't set `handedIn`). Both `envReads` and `STORE_CALLS` anchor on `handedIn("env")`, following the parameter across custom parameter names, local aliases, and helper calls at any depth while normalizing config-read names to `env.<NAME>`.

KV, R2, and D1 bindings share method names such as `.get(...)` with ordinary objects, and `env.SESSIONS` is read off a parameter rather than imported from a module. `bound(type)` combines `readOff(handedIn("env"))` (checked first because it's cheap) with `typed({ from: [GLOBAL_MODULE], named: [type] })` against `KVNamespace`, `R2Bucket`, and `D1Database` on the project's `Env` type (including type aliases, intersections, and unions such as `KVNamespace | undefined`, without needing `@cloudflare/workers-types` installed). A binding typed as `KVNamespace | R2Bucket` matches both chains and records an access on each store. On D1 (`sqlStatements` with `dialect: "sqlite"`), unparseable SQL drops the effect rather than guessing read versus write.
