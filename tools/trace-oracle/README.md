# @suss/trace-oracle

This tool checks suss against a running app. It runs the app's own tests with OpenTelemetry on, lists the tables, services, and queues each request reached, and says which of them suss missed.

Traces only cover paths the tests ran. The score is recall on exercised paths, not precision. Boundaries suss reaches from a traced route that didn't fire during the tests are listed separately as unexercised.

## Usage

First record spans while the test command runs. `record` starts a local OTLP `/v1/traces` receiver, sets `OTEL_EXPORTER_OTLP_ENDPOINT`, and writes one OTLP JSON request per line:

```sh
npx tsx tools/trace-oracle/src/cli.ts record --out spans.jsonl <command...>
```

| Runtime | How to run with OpenTelemetry |
|---|---|
| Node.js | Install `@opentelemetry/auto-instrumentations-node` in a separate folder and run `TRACE_ORACLE_OTEL=<folder> node --import tools/trace-oracle/src/nodePreload.mjs ...` (registers both CommonJS and ESM hooks). |
| Python | Install `opentelemetry-distro`, `opentelemetry-exporter-otlp-proto-http`, and the app's framework instrumentations in its virtualenv, then run `opentelemetry-instrument python -m pytest`. |
| Ruby | Add `opentelemetry-sdk`, `opentelemetry-exporter-otlp`, and `opentelemetry-instrumentation-all` (`use_all`). For SQLite with ActiveRecord, subscribe to `sql.active_record` through `OpenTelemetry::Instrumentation::ActiveSupport.subscribe` and set `db.system.name` and `db.query.text`. |

Then compare `spans.jsonl` against the app's summaries:

```sh
npx tsx tools/trace-oracle/src/cli.ts report \
  --app orders-service \
  --spans spans.jsonl \
  --summaries summaries/ \
  --source ./src \
  [--resource process.command_args=server.js] \
  [--entry "^GET "] \
  --json report.json \
  --markdown report.md
```

`--resource` filters to requests whose resource attributes contain that text, useful when a test run also starts a helper server. `--entry` filters to routes matching a regular expression on `METHOD route`.

## Span mapping

| Span | Edge part | Attributes read |
|---|---|---|
| Server span | Entry route | `http.route` and `http.request.method` (or `http.method`, dropping Rails `(.:format)`) |
| Database span | Reached table | `db.system.name` (or `db.system`), plus `db.collection.name`, `db.sql.table`, or tables `@suss/sql` reads from `db.query.text` or `db.statement` |
| HTTP client span | Outbound call | Method, `server.address`, and `url.template` or the URL path |
| Messaging span | Published channel | `messaging.destination.name` |

Each child span attaches to the nearest server span above it. The report sets aside spans without a request above them, statements without a table, and reads of the database's own catalog, and counts each kind separately.

Traced routes match extracted routes when their methods and normalized path segments agree (`:id`, `{id}`, and `{item_id}` count as one segment), falling back to `routePathsMeet`. For each matched route, the report asks `what does <route> reach` and compares `semconvAttributes`.

Store aliases (`postgres` and `postgresql`) and ORM model-to-table plurals (`Story` and `stories`) count as the same target.

Alongside suss's recall, the report scores a single-file grep baseline: whether the route's handler file mentions the table, host, or destination directly, under the same name rules.

## Miss reasons

Each missed edge gets the first reason in this order backed by trace or summary facts:

| Order | Reason | When it applies |
|---|---|---|
| 1 | `route not discovered` | suss didn't extract a route matching the traced request's method and path. |
| 2 | `no pack for the library` | The run didn't record any call to that kind of store or service. |
| 3 | `the table name not settled` | The table came from the request path or an unresolved variable, leaving an unnamed store access. |
| 4 | `dynamic dispatch` | The call walk hits a multi-target call whose name matches a function that touches the table. |
| 5 | `wrapper or factory not read` | Another function in the project touches the table, outside the route's call chain. |
| 6 | `other` | The query ran during template rendering, an ORM loaded the table lazily, or the table name doesn't appear in any extracted file. |

Apache 2.0. See [LICENSE](../../LICENSE).
