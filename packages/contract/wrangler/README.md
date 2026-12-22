# @suss/contract-wrangler

Contract reader for Cloudflare Workers configuration files (`wrangler.toml` and `wrangler.jsonc`).

```sh
suss contract --from wrangler services/api -o summaries/wrangler.json
suss extract -f cloudflare-workers -o summaries/worker.json
suss check --dir summaries/
```

```toml
name = "greeting-router"
main = "src/index.ts"

[vars]
GREETING_TABLE = "prod-greetings-v2"

[[kv_namespaces]]
binding = "SESSIONS"
id = "prod-sessions"

[[queues.consumers]]
queue = "greeting-events"
```

## What suss reads

| You write | suss records |
|---|---|
| `name` and `main` | deployable Worker unit and entry file |
| `[vars]` | runtime-config variable names and values |
| `[[kv_namespaces]]`, `[[r2_buckets]]`, `[[d1_databases]]` | storage summary keyed by `binding` |
| `[[queues.producers]]` and `[[queues.consumers]]` | Cloudflare Queue producer or consumer summary |
| `[env.<name>]` | separate Worker deployment inheriting top-level blocks |

Generated summaries pair against `-f cloudflare-workers` and storage/queue code extractions in `suss check`, and answer `suss ask 'what reads cloudflare-kv:SESSIONS'`.

## Options

On the CLI, `suss contract --from wrangler <file-or-dir>` accepts `-o <file>` and `--allow-empty`. From Node, `wranglerFileToSummaries(target, { source?, codeScope?, projectRoot? })` and `wranglerToSummaries(document, { source, codeScope })` accept optional overrides for the source label and Worker code directory.

## What it can't read

- `[[durable_objects.bindings]]` and `[[services]]` Worker-to-Worker bindings.
- HTTP `routes` hostnames, `[triggers] crons`, D1 SQL migration schemas, and `.dev.vars` local overrides.
- Secret values set with `wrangler secret put` (never present in `wrangler.toml` or `wrangler.jsonc`).

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-wrangler.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
