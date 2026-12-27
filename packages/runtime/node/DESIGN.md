# @suss/runtime-node design notes

Implementation and resolution details for `@suss/runtime-node`.

## Boundary and effect shapes

- **Environment and `process.argv` reads**: emitted as `config-read` interactions on a `runtime-config` boundary. A read is marked `defaulted` when guarded by `??` or `||`, or when a presence check (`if (val)`) guards every use and missing branches don't `throw`. Writes (`process.env.X = v`) don't emit reads unless using `??=`, `||=`, or `+=`.
- **Metadata reads**: `__dirname`, `__filename`, `import.meta.url`, Vite build constants (`MODE`, `BASE_URL`, `PROD`, `DEV`, `SSR` on `import.meta.env`), and `process.cwd` / `platform` / `version` / `versions` / `pid` / `ppid` / `arch` / `execPath` / `execArgv` emit `metadata-read` interactions and aren't paired against deploy templates.
- **Timers**: `setImmediate`, `setTimeout`, `setInterval`, `queueMicrotask`, and `process.nextTick` emit `schedule` effects (`via` keeps the written callee, including aliased imports from `timers` / `node:timers`). Inline callbacks also emit `scheduled-callback` sub-units (`<parent>.<callee>#<n>`).
- **Stream writes**: `console.log`/`info`/`debug`/`table`/`dir` map to `io:stdout` and `warn`/`error`/`trace` map to `io:stderr`. `process.stdout.write` and `process.stderr.write` map to `io:stdout` / `io:stderr`. Template literals wrapping a single `JSON.stringify` call record `serialized: "json"`; other writes record `serialized: "text"`.
- **Process exits and `parseArgs`**: `process.exit(n)` emits an `exit` terminal (`defaultStatusCode: 0`); `process.exitCode = code` emits a `stateChange` effect and propagates `metadata.process.exitCodeFrom: "return"` back through returned values (such as `.then((code) => { process.exitCode = code; })`). `parseArgs` from `node:util` or `util` emits input reads `args.--<name>` when `args` comes from a parameter.

## Cross-function resolution

- **Helper env reads**: `runtimeReads(...).throughHelpers()` finds the calls that decide the name in a read like `process.env[name]`, and records the read there. `requireEnv("ORDERS_TABLE")` reads `ORDERS_TABLE`, and the shared helper has a read without a name. When suss can't work the name out, the call has a read without one too, with the reason in `unread`.
- **Schema reads**: `schemaReads` declarations cover `envalid`, `znv`, `@t3-oss/env-core`, `@t3-oss/env-nextjs`, `valibot`, and `zod` (following up to eight chained refinements, spreads, and computed literal keys), firing only when the environment argument traces back to `process.env` or `import.meta.env`.
- **Stream parameter tracking**: `process.stdout` and `process.stderr` are tracked as stream objects through helper parameters (`say(out, line)`). Unresolved `Console` or `NodeJS.WritableStream` parameters emit writes with a `null` target.

## Shared Node response helpers

`nodeResponseTerminals` and `nodeStatusWrites` are exported for HTTP framework packs (`@suss/framework-express`, `@suss/framework-fastify`, `@suss/framework-nextjs`) to recognize `res.end(body)`, `res.writeHead(status)`, `res.statusCode = status`, and Node `stream.pipe(res)` / `pipeline(..., res)` calls.
