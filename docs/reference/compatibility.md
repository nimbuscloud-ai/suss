---
title: Compatibility and limits
description: The languages, project layouts and frameworks suss reads today, and the places it stops.
---

# Compatibility

`suss extract` reads a TypeScript or JavaScript project through its tsconfig. It sees the same files and the same module resolution your compiler does. Python and Ruby have separate adapters that follow different rules. Those rules are in [Read Python or Ruby](/guides/python-and-ruby).

## Languages

| | Supported |
|---|---|
| TypeScript | Yes |
| JavaScript | Yes, with `allowJs` in your tsconfig |
| Python | Yes: `suss extract --lang python` |
| Ruby | Yes: `suss extract --lang ruby` |
| Anything else | No |

The Python and Ruby adapters parse with tree-sitter compiled to WASM. Neither needs an installed interpreter. A directory with a `pyproject.toml` or a `Gemfile.lock` in it is recognized without the flag.

## Frameworks and libraries

Everything suss recognizes in a library comes from a pack, and the packs ship inside `@suss/cli`. [Pack catalog](/packs/catalog) lists them all, with the libraries each one reads, and [What suss reads](/reference/coverage) looks up any technology by name, including the ones suss doesn't read yet.

`suss init` matches your dependencies against that list and prints the commands for your project.

What each language has a pack for:

| | TypeScript and JavaScript | Python | Ruby |
|---|---|---|---|
| Routes | Express, Fastify, Hono, NestJS, Next.js, ts-rest, AWS Lambda behind API Gateway | FastAPI, flask-restx | Rails |
| Handlers a deployment lists | AWS Lambda, Cloudflare Workers | AWS Lambda | AWS Lambda |
| GraphQL | Apollo Server, NestJS GraphQL, Apollo Client | | graphql-ruby |
| Outbound HTTP | fetch, axios, openapi-fetch, clients hey-api generates, ts-rest | requests, httpx, aiohttp | Faraday, Net::HTTP |
| Databases and stores | Prisma, Drizzle, TypeORM, Mongoose, pg, Redis, DynamoDB, S3, GCS, BigQuery, SSM, Secrets Manager | SQLAlchemy, SQLModel, BigQuery | ActiveRecord, pg, BigQuery |
| Queues and jobs | SQS, SNS, EventBridge, BullMQ, NestJS microservices | Celery | ActiveJob, ActionMailer, Sidekiq |
| Tests | vitest | pytest | RSpec, Minitest, factory_bot, Fabrication |
| Frontend | React, React Router, TanStack Query, Zustand | | |
| A package's exports | package-exports | | |
| The environment, output and exit code | Node | built into the adapter | built into the adapter |

A Python or Ruby handler that AWS Lambda runs doesn't get a route binding, since neither adapter reads a Lambda response envelope yet.

## Modules and resolution

| | Supported |
|---|---|
| ESM | Yes |
| Loading a package with `require` | Yes, the same as an `import`. In a `.ts` file TypeScript gives `require` no types, so the Drizzle and Google Cloud Storage packs miss the calls they find by type. |
| JavaScript files | Yes. A tsconfig has to set `allowJs` and include them. |
| `moduleResolution: "node"`, `"node16"`, `"nodenext"` | Yes |
| `moduleResolution: "bundler"` | Yes |
| `paths` aliases (`~/*`, `@app/*`) | Yes |
| A tsconfig that `extends` a base | Yes. A base in another package of the same workspace is found before the install links it. An `extends` that still doesn't resolve to a file is reported as `tsconfigPartlyRead`, since TypeScript then reads with its defaults. |
| JavaScript in a project with a tsconfig | When the tsconfig includes it. suss [reports the JavaScript a tsconfig leaves out](/guides/fix-an-empty-run#javascript-left-out). Without a tsconfig, suss reads all of it. |
| Project references (`composite`) | Yes. A tsconfig that doesn't list any files takes its file list from the union of its references. |

## Type declarations

| | Supported |
|---|---|
| Types written inline in `.ts` | Yes |
| A `.js` file with a sibling `.d.ts` | Yes, read from the `.js` |
| `@types/*` packages | Yes, once installed |

## Dependencies

Install your project's dependencies before running suss. Some packs resolve symbols through them and can't do their job otherwise.

| | What happens |
|---|---|
| Dependencies installed | Everything works |
| Not installed, pack reads a file on disk | Works. The AWS pack finds handlers through your SAM template. |
| Not installed, pack matches on the import | Works, and `--explain` says the pack matched on import names alone. Installing the dependencies may add detail the package's types give. |
| Not installed, pack resolves symbols | Doesn't find anything, and tells you which package is missing |
| A library without a pack | suss marks the call unknown and reads the rest of the unit |

When a pack needs a package you haven't installed, the run tells you which one:

```
No summaries to write in 0.02s.
  1 file imports @prisma/client, but that package is not installed here.
  suss cannot see what a call does without the package behind it.
  Install this project's dependencies, then run the command again.
```

## Response helpers

Most handlers build a response through a helper in the project. suss follows the call and reads the helper. Any argument order works:

```ts
return json(200, { status: "ok" });   // json(statusCode, payload)
return json({ status: "ok" }, 200);   // json(payload, statusCode)
```

Both come out as 200 with a body of `{ status }`. The name doesn't matter either. `respond`, `ok` and `send` all work.

A helper that branches is read one branch at a time. Each branch the caller's arguments can reach becomes a separate outcome, and the ones they can't reach are left out:

```ts
function json(statusCode, payload) {
  if (statusCode > 399) {
    return { statusCode, body: JSON.stringify({ error: payload }) };
  }
  return { statusCode, body: JSON.stringify(payload) };
}

return json(200, { status: "ok" });   // 200 only. 200 > 399 is false.
return json(500, "boom");             // 500 only, with an error body.
return json(code, payload);           // both, since `code` is unknown here.
```

## Route helpers

A service that outgrows one file hands its app to other functions, and those functions write the routes:

```ts
// src/routes.ts
export function registerHealth(app: Express): void {
  app.get("/health", (_req, res) => res.json({ ok: true }));
}

// src/index.ts
const app = express();
registerHealth(app);
```

suss reads `GET /health` here. The receiver is a parameter, the parameter comes from whatever each caller passed, and the walk ends at the `express()` that built the app.

It follows the app through however many helpers you hand it to, and it resolves the path and the handler the same way.

A helper called from several places with different arguments would leave those values undecided. suss works from the other direction. Before extraction it writes down what each such function registers in terms of its parameters, then fills those parameters in at every call site.

Given a helper that writes ``app.get(`/${name}`, handlers.list)``, the call `registerCrud(app, "users", handlers)` gives you `GET /users` and `POST /users`.

The helper's file doesn't have to mention express. A parameter typed with your own interface works here too.

## Limitations

**A helper reached through an object.** suss follows a helper called directly by name. `responses.json(200, payload)` isn't followed, and the handler comes back with a low-confidence summary recording that the return didn't match any terminal shape in the pack.

**An app with two values.** When the app itself is built twice and handed to one helper, suss can't tell which app the helper registered on. The route gets its method and no path, and its summary lists the call under `Could not follow:` in `suss inspect`:

```
Could not follow:
  The call to target.get is made on a receiver this run reads as 2 different
  values. The registration doesn't pair with anything, since suss can't tell
  which one it's on
```

**Two services in one folder.** suss identifies an HTTP boundary by its method and path alone. Two services that both expose `GET /users` count as one boundary.

A client inside one of those services is compared with its own service's route. A client anywhere else gets an `ambiguousProvider` warning and isn't compared with either. Check it against one service per run. [Work across services](/guides/work-across-services#two-services-that-serve-the-same-path) has the commands.

**Routes registered at runtime.** suss doesn't get any routes out of `registerRoutes(configBuiltAtRuntime)`, because it reads what the code says without running it.

**Other languages.** suss doesn't read Go, Java, C# or any other language. The adapter interface isn't tied to a particular language. Somebody could write an adapter for one of them, the way the Python and Ruby adapters were written.
