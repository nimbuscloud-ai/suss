---
title: Environment, schema and streams
description: Declare runtime environment reads, schema-validated environment parses, and process stream writes with runtimeReads, schemaReads and streamWrites across TypeScript, Python and Ruby.
---

# Environment, schema and streams

Runtimes provide objects without an import: `process.env` and `console` in Node, `os.environ` and `sys.stdout` in Python, `ENV` and `$stdout` in Ruby, or a platform parameter like `env` in Cloudflare Workers. `@suss/recognize` covers them with three builders: `runtimeReads`, `schemaReads` and `streamWrites`.

## `runtimeReads`

`runtimeReads` starts at a `RuntimeObject` instead of an imported client, using `global("process.env")` or `handedIn("env")`.

- `entriesBy`: `"keyOrMember"` (default, matching both `process.env.PORT` and `process.env["PORT"]`) or `"key"` (for mappings like `os.environ` and `ENV` where dot access is a method call, not a key lookup).
- `missing`: `"nothing"` (default, returns `undefined` or `nil`) or `"raises"` (as Python's `os.environ["PORT"]` raises `KeyError`).
- `.entries(table, otherwise)`: classifies each property or key as `{ reads: "config" }` (pairs against deployment config), `{ reads: "metadata" }` (records a runtime dependency without pairing), or `{ reads: "nothing" }`.
- `.getters(table)`: declares lookup methods on the object, such as `os.environ.get(key, default)` or `ENV.fetch(key, default)`. Set `raisesWithout: true` when omitting the fallback raises an error.
- `.functions(table)`: declares standalone functions that read the same object, such as `os.getenv`.
- `.writes(table, otherwise)`: marks assignments as `{ changes: "state" }` (such as `process.exitCode = 1`) or `{ changes: "nothing" }` (such as `process.env.NODE_ENV = "test"`).
- `.throughHelpers()`: propagates reads through project helper functions whose parameter supplies the key, such as `requireEnv("API_KEY")`.

## `schemaReads`

Many services parse `process.env` once through a validation schema like Zod, Valibot or Envalid instead of writing `process.env.PORT` directly. `schemaReads` records every key of that schema as a config read at the parse call.

- `object`: the runtime environment object (`global("process.env", "import.meta.env")`).
- `client`: optional origin for the parse function (leave off when the schema builder step identifies the library, as with Zod).
- `.methods(table)`: maps each parse method to `{ environment, schema }`, where `schema` is a list of `OneArgument` picks locating the schema objects. A `{ to: "builder", method: "object", from: ["zod"] }` step walks back through chained methods like `.strict()` to `z.object({ ... })`.
- `.defaultedWhen({ calls, options })`: tells suss which schema methods (such as `default` or `optional`) or option keys mark a variable as optional rather than required.
- `.throughHelpers()`: propagates schema reads through project wrapper functions that call the parser.

## `streamWrites`

`streamWrites` records writes to stdout or stderr as `stream-write` effects on an `io` binding.

- `streams`: maps each global receiver path to its stream name (`{ "process.stdout": "stdout", "process.stderr": "stderr" }`).
- `client`: `global(...)` or `anyOf(global(...), typed(...))`.
- `.methods(table)`: maps each method to `{ to: "stdout" }`, `{ to: "stderr" }`, or `{ to: "receiver" }` (uses the stream named in `streams` for the receiver). Add `streamAt: { keyword: "file" }` for functions like Python's `print(..., file=sys.stderr)`, or `onlyWithArguments: true` for calls like Ruby's `abort` that only print when given a message.

## TypeScript: Node environment, Zod schema and streams

```ts
import {
  anyOf,
  global,
  runtimeReads,
  schemaReads,
  streamWrites,
  typed,
} from "@suss/recognize";

const PROCESS_ENV = runtimeReads({ object: global("process.env") })
  .entries({}, { reads: "config" })
  .writes({}, { changes: "nothing" })
  .throughHelpers()
  .example('process.env.REGION ?? "us-east"');

const ZOD_ENV = schemaReads({
  object: global("process.env", "import.meta.env"),
})
  .methods({
    parse: {
      environment: { at: 0 },
      schema: [
        {
          of: [
            { to: "receiver" },
            { to: "builder", method: "object", from: ["zod"] },
          ],
          at: 0,
        },
      ],
    },
  })
  .defaultedWhen({
    calls: ["default", "optional", "nullish", "catch", "or"],
    options: ["default", "devDefault"],
  })
  .throughHelpers()
  .example("z.object({ PORT: z.string() }).parse(process.env)");

const CONSOLE_WRITES = streamWrites({
  streams: {},
  client: global("console"),
})
  .methods({ log: { to: "stdout" }, error: { to: "stderr" } })
  .example('console.error("missing API_KEY")');

const STDOUT_WRITES = streamWrites({
  streams: { "process.stdout": "stdout", "process.stderr": "stderr" },
  client: global("process.stdout", "process.stderr"),
})
  .methods({ write: { to: "receiver" } })
  .example('process.stdout.write("ready\\n")');
```

<!-- suss:example -->

Route handler in `src/server.ts`:

<!-- suss:file src/server.ts -->

```ts
import { Hono } from "hono";
import { z } from "zod";

const Env = z.object({
  PORT: z.coerce.number().default(8080),
  API_KEY: z.string(),
});

const app = new Hono();

app.get("/health", (c) => {
  const cfg = Env.parse(process.env);
  const region = process.env.REGION ?? "us-east";
  if (!cfg.API_KEY) {
    console.error("missing API_KEY");
    return c.json({ ok: false }, 500);
  }
  process.stdout.write(`ready in ${region}\n`);
  return c.json({ ok: true, region, port: cfg.PORT });
});
```

Extract with `hono` and `node`:

```bash
suss extract --dir src -f hono -f node -o summaries.json
suss inspect summaries.json
```

```
server.ts
└─ GET /health  (hono handler | line 11)
       if  !Env.parse().API_KEY
         -> 500 { ok }
           + Env.parse
           + console.error
           + writes io:stderr
           + reads runtime-config PORT
           + reads runtime-config API_KEY
           + reads runtime-config REGION
       else
         -> 200 { ok, region, port }
           + Env.parse
           + process.stdout.write
           + writes io:stdout
           + reads runtime-config PORT
           + reads runtime-config API_KEY
           + reads runtime-config REGION

1 summary.
```

Both branches record `PORT` and `API_KEY` from the Zod schema alongside `REGION` from `process.env.REGION`. The error branch writes to `io:stderr` through `console.error`, and the success branch writes to `io:stdout` through `process.stdout.write`.

## Python: `os.environ`, `os.getenv` and `print`

The Python adapter runs these chains automatically on every file:

```ts
import { global, runtimeReads, streamWrites } from "@suss/recognize";

const GET = { key: { at: 0 }, fallback: { at: 1, keyword: "default" } };

const PYTHON_ENV = runtimeReads({
  object: global("os.environ"),
  entriesBy: "key",
  missing: "raises",
})
  .entries({}, { reads: "config", callee: "keyed" })
  .getters({ get: GET })
  .functions({ "os.getenv": GET })
  .writes({}, { changes: "nothing" })
  .throughHelpers()
  .example('os.environ.get("REGION", "us-east")');

const PYTHON_PRINT = streamWrites({
  streams: { "sys.stdout": "stdout", "sys.stderr": "stderr" },
  client: global("print"),
})
  .methods({ print: { to: "stdout", streamAt: { keyword: "file" } } })
  .example('print("ready")');
```

<!-- suss:example -->

FastAPI route in `py/app.py`:

<!-- suss:file py/app.py -->

```python
import os
import sys
from fastapi import FastAPI

app = FastAPI()


@app.get("/health")
def health():
    region = os.environ.get("REGION", "us-east")
    api_key = os.environ["API_KEY"]
    if not api_key:
        print("missing API_KEY", file=sys.stderr)
        return {"ok": False}
    print(f"ready in {region}")
    return {"ok": True, "region": region}
```

Extract and inspect:

```bash
suss extract --lang python --dir py -f fastapi -o summaries.json
suss inspect summaries.json
```

```
app.py
└─ GET /health  (fastapi handler | line 9)
       if  api_key
         -> 200 { ok, region }
           + os.environ.get
           + print
           + reads runtime-config REGION
           + reads runtime-config API_KEY
           + writes io:stdout
       else
         -> 200 { ok }
           + os.environ.get
           + print
           + reads runtime-config REGION
           + reads runtime-config API_KEY
           + writes io:stderr

1 summary.
```

`print(..., file=sys.stderr)` routes the error branch to `io:stderr`, while the plain `print(...)` routes to `io:stdout`.

## Ruby: `ENV`, `warn` and `$stdout`

The Ruby adapter runs these chains automatically. `ENV.fetch` accepts a fallback either as the second argument or as a Ruby block (`{ block: true }`), and raises `KeyError` without one:

```ts
import { global, runtimeReads, streamWrites } from "@suss/recognize";

const RUBY_ENV = runtimeReads({
  object: global("ENV"),
  entriesBy: "key",
})
  .entries({}, { reads: "config", callee: "keyed" })
  .getters({
    fetch: {
      key: { at: 0 },
      fallback: [{ at: 1 }, { block: true }],
      raisesWithout: true,
    },
  })
  .writes({}, { changes: "nothing" })
  .throughHelpers()
  .example('ENV.fetch("REGION", "us-east")');

const RUBY_STREAMS = streamWrites({
  streams: { $stdout: "stdout", STDOUT: "stdout", $stderr: "stderr", STDERR: "stderr" },
  client: global("$stdout", "STDOUT", "$stderr", "STDERR"),
})
  .methods({
    puts: { to: "receiver" },
    print: { to: "receiver" },
    write: { to: "receiver" },
    "<<": { to: "receiver" },
  })
  .example('$stdout.puts "ready"');

const RUBY_KERNEL_STREAMS = streamWrites({
  streams: {},
  client: global("puts", "print", "warn", "abort"),
})
  .methods({
    puts: { to: "stdout" },
    print: { to: "stdout" },
    warn: { to: "stderr" },
    abort: { to: "stderr", onlyWithArguments: true },
  })
  .example('warn "missing API_KEY"');
```

<!-- suss:example -->

Routes in `rb/config/routes.rb`:

<!-- suss:file rb/config/routes.rb -->

```ruby
Rails.application.routes.draw do
  get "/health", to: "health#show"
end
```

Controller in `rb/app/controllers/health_controller.rb`:

<!-- suss:file rb/app/controllers/health_controller.rb -->

```ruby
class HealthController < ApplicationController
  def show
    region = ENV.fetch("REGION", "us-east")
    api_key = ENV.fetch("API_KEY")
    if api_key.empty?
      warn "missing API_KEY"
      render json: { ok: false }, status: :internal_server_error
    else
      $stdout.puts "ready in #{region}"
      render json: { ok: true, region: region }
    end
  end
end
```

Extract and inspect:

```bash
suss extract --lang ruby --dir rb -f rails -o summaries.json
suss inspect summaries.json
```

```
app/controllers/health_controller.rb
└─ GET /health  (rails handler | line 2)
       if  api_key().empty?
         -> 500 { ok }
           + ENV.fetch
           + ENV.fetch
           + warn
           + reads runtime-config REGION
           + reads runtime-config API_KEY
           + writes io:stderr
       else
         -> 200 { ok, region }
           + ENV.fetch
           + ENV.fetch
           + $stdout.puts
           + reads runtime-config REGION
           + reads runtime-config API_KEY
           + writes io:stdout

1 summary.
```
