# @suss/runtime-node

Effects pack for [Node.js](https://nodejs.org/) runtime primitives in TypeScript and JavaScript: environment reads, timers, output streams, process exits, and CLI argument parsing.

```sh
suss extract -f express -f node
```

```ts
const table = requireEnv("ORDERS_TABLE");
setTimeout(() => console.log("flushed", process.env.LATE_KEY), 500);
```

## What suss reads

| You write | suss records |
|---|---|
| `process.env.X`, `import.meta.env.X`, `process.argv` | runtime config read |
| `requireEnv("X")` or `Env.parse(process.env)` | config read propagated to callers |
| `__dirname`, `import.meta.url`, `process.cwd()` | runtime metadata read ignored by env checks |
| `setTimeout`, `setInterval`, `queueMicrotask`, `process.nextTick` | scheduled callback sub-unit |
| `console.*`, `process.stdout.write`, `process.stderr.write` | stream write on `io:stdout` or `io:stderr` |
| `process.exit(n)`, `process.exitCode = n` | process exit terminal |
| `parseArgs({ args, options })` | CLI flag reads traced from parameters |

Also exports `nodeResponseTerminals` and `nodeStatusWrites` for HTTP framework packs (`@suss/framework-express`, `@suss/framework-fastify`, `@suss/framework-nextjs`) to read `res.end()`, `res.writeHead()`, `res.statusCode`, and Node stream `pipe` / `pipeline` calls.

## Options

From `-f node=<config.json>` or `suss.json`:

- `deploymentTarget`: `"lambda"`, `"ecs-task"`, `"container"`, or `"k8s-deployment"`.
- `instanceName`: name of the deployed instance for `runtime-config` boundaries.

Both are optional and omitted from `runtime-config` bindings unless configured.

## What it can't read

- Doesn't discover entry units itself (`-f node` alone doesn't write any summaries; run it alongside a framework or export pack).
- Env names taken from an options object (`requireEnv({ key: "X" })`), concatenated from a parameter (`process.env[prefix + "_URL"]`), or bound with `.bind`, and schema libraries outside the six listed above.
- `node:timers/promises` (doesn't take a callback), structured loggers (`pino`, `winston`), `fs`, `crypto`, `EventEmitter`, and `child_process`.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-runtime-node.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
