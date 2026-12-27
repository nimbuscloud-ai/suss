---
title: Compatibility and limits
description: The languages, project layouts and frameworks suss reads today, and the places it stops.
---

# Compatibility

`suss extract` reads a TypeScript or JavaScript project through its tsconfig. It sees the same files and the same module resolution your compiler does, and the app's JavaScript when the tsconfig leaves that out. Python, Ruby, Go and Rust have separate adapters that follow different rules. [Read Python or Ruby](/guides/python-and-ruby) covers the first two, and [Go](#go) and [Rust](#rust) have a section below.

## Languages

| | Supported |
|---|---|
| TypeScript | Yes |
| JavaScript | Yes |
| Python | Yes: `suss extract --lang python` |
| Ruby | Yes: `suss extract --lang ruby` |
| Go | Preview, with [limits](#go): `suss extract --lang go` |
| Rust | Preview. The routes of axum servers and the requests sent with reqwest, with [limits](#rust): `suss extract --lang rust` |
| Anything else | No |

A language in preview works in every command, but suss reads less of it than of the others. What its summaries contain can still change from one minor release to the next.

The Python, Ruby, Go and Rust adapters parse with tree-sitter compiled to WASM. You don't need an interpreter, or the Go or Rust toolchain installed. A directory with a `pyproject.toml`, a `Gemfile.lock`, a `go.mod` or a `Cargo.toml` in it is recognized without the flag.

## Frameworks and libraries

Everything suss recognizes in a library comes from a pack, and the packs ship inside `@suss/cli`. [Pack catalog](/packs/catalog) lists them all, with the libraries each one reads, and [What suss reads](/reference/coverage) looks up any technology by name, including the ones suss doesn't read yet.

`suss init` matches your dependencies against that list and prints the commands for your project.

What each language has a pack for:

| | TypeScript and JavaScript | Python | Ruby | Go | Rust |
|---|---|---|---|---|---|
| Routes | Express, Fastify, Hono, NestJS, Next.js, ts-rest, AWS Lambda behind API Gateway | FastAPI, flask-restx | Rails | net/http, Gin, chi, gorilla/mux | axum |
| Handlers a deployment lists | AWS Lambda, Cloudflare Workers | AWS Lambda | AWS Lambda | | |
| GraphQL | Apollo Server, NestJS GraphQL, Apollo Client | | graphql-ruby | | |
| Outbound HTTP | fetch, axios, openapi-fetch, clients hey-api generates, ts-rest | requests, httpx, aiohttp | Faraday, Net::HTTP | net/http | reqwest |
| Databases and stores | Prisma, Drizzle, TypeORM, Mongoose, pg, Redis, DynamoDB, S3, GCS, BigQuery, SSM, Secrets Manager | SQLAlchemy, SQLModel, BigQuery | ActiveRecord, pg, BigQuery | database/sql | |
| Queues and jobs | SQS, SNS, EventBridge, BullMQ, NestJS microservices | Celery | ActiveJob, ActionMailer, Sidekiq | | |
| Tests | vitest | pytest | RSpec, Minitest, factory_bot, Fabrication | | |
| Frontend | React, React Router, TanStack Query, Zustand | | | | |
| A package's exports | package-exports | | | | |
| The environment | Node | built into the adapter | built into the adapter | built into the adapter | |
| Output and the exit code | Node | built into the adapter | built into the adapter | | |

A Python or Ruby handler that AWS Lambda runs doesn't get a route binding, since neither adapter reads a Lambda response envelope yet.

## Go

Run `suss init` in the folder with the `go.mod` or the `go.work`, and it prints the command. For a service with routes, outgoing requests and a database, the command looks like this:

```
suss extract --lang go -f go-net-http -f go-http -f database-sql=suss.database-sql.json -o summaries/code.json
```

One run reads every module under the folder. The summaries cover each route, each function that sends a request, `main`, every `init`, the calls that set package variables, and every function those reach.

| | What happens |
|---|---|
| Test files | suss leaves out `_test.go` files, `testdata` folders and files that only a test build compiles. The run counts them, `check` lists the count under `Not read`, and `suss ask "what calls"` mentions it, because a test may call the function you asked about. |
| A call through an interface | suss follows it to each type in the project that implements the interface. When there are several, the summary records each one as a call that may run. |
| A response body | Whether suss reads the fields depends on where the value comes from, as [the next section](#fields-of-a-go-response-body) shows. |
| A field the server never sends | `check` reports a client that reads one when the client tests the status, or ignores the errors. It misses the field when the function returns on `err != nil` and never tests `resp.StatusCode`. |
| A handler net/http makes | A route on `http.FileServer`, `http.NotFoundHandler` or `http.RedirectHandler` is listed without a status. |
| A request sent through a helper | The helper is listed as one client. When the project calls it in one place, the client has the method and the path from that call. When there are several calls, whatever they pass in is unread, so `get("/orders")` and `get("/users")` together become one `GET` without a path, and `check` doesn't compare either request. |
| An environment variable read through a helper | suss lists `os.Getenv("PORT")` with the variable's name. When a helper takes the name, as in `mustEnv("PORT")`, the summary has a read without a name on the helper, and nothing says which variables its callers ask for. |
| A `ResponseWriter` of your own | suss follows one that passes the status on, such as one that logs it. When its `WriteHeader` sends another status than it was given, the route has the status the handler wrote. |
| A second run | When nothing has changed, the result comes from the extraction cache. After any edit, suss reads the whole project again. |
| `suss ask "why does ..."` | "Why does a unit reach a boundary" prints the chain without the steps behind each call. "Why does a name resolve to a target" isn't supported. |
| `suss infer stub` | It can't draft a stub for a Go project yet. |
| `modules` in `suss.json` | suss doesn't use the list for Go, and the run prints a line about it. |
| Several modules under a folder without a `go.mod` or a `go.work` | `suss init` reads each module separately, and calls between them aren't followed. To follow them, run `suss extract --lang go` with `--dir` set to the folder above them. |
| Echo, Fiber, GORM and sqlx | suss doesn't have a pack for these yet. `suss init` lists the ones your `go.mod` requires. |

### Fields of a Go response body

suss reads the fields when it can see where the value is built, or when the handler declares the variable with its type. Each line below is the body of a handler, and `Entry` returns `s.rows[id]`:

```go
json.NewEncoder(w).Encode(Order{ID: id})                             // fields

order := buildOrder(id); json.NewEncoder(w).Encode(order)            // fields, when buildOrder returns Order{..}
var order Order = store.Entry(id); json.NewEncoder(w).Encode(order)  // fields

json.NewEncoder(w).Encode(buildOrder(id))                            // no fields
order := store.Entry(id); json.NewEncoder(w).Encode(order)           // no fields
```

The same goes for a value passed to a project helper such as `writeJSON(w, status, body any)`, and for `c.JSON` in Gin. A handler that writes bytes, as in `w.Write(data)`, has no fields either.

A route without fields still has its status, and `check` compares that. Against an OpenAPI document, `check` adds a `lowConfidence` finding about the body, which it prints with `--all`. Against a client, it doesn't say that it left the body out.

## Rust

suss reads the routes of an [axum](/packs/catalog) server and the requests a program sends with [reqwest](/packs/catalog). Run `suss init` in the folder with the workspace's `Cargo.toml`, and it prints the command. For a workspace with both, it looks like this:

```
suss extract --lang rust -f axum -f reqwest -o summaries/code.json
```

One run reads every crate under the folder. Each route has the statuses its handler can send, the fields of its responses, and what it takes from the request. Each function that sends a request has the statuses it tests and the fields it reads from the response.

| | What happens |
|---|---|
| What a handler calls | A summary covers one route and its handler, or one request and the function that sends it. suss doesn't list the functions either one calls, or its database queries. |
| A request sent through a helper | The helper is listed as one client. When the project calls it in one place, the client has the path from that call. When there are several calls, the client has no path, and `check` doesn't compare any of them. A method that the helper takes as a parameter is unread either way. |
| A field the server never sends | `check` reports a client that reads one when the client tests the status, calls `error_for_status`, or unwraps the results. It misses the field when the function returns the error with `?` and never tests the status. |
| Environment variables | suss doesn't read them in Rust. A program that calls `std::env::var("PORT")` has no read of `PORT` in its summaries, and the run doesn't mention it. |
| Test code | suss leaves out the `tests`, `benches` and `examples` crates. The run counts their files, and `check` lists the count under `Not read`. |
| Build scripts and generated code | suss doesn't run Cargo, so it never sees what a `build.rs` writes. A route a macro writes is only found when suss knows the macro. |
| A route suss can't place | A route on a router that suss loses track of is listed without a path. The [axum pack](../../packages/framework/axum/README.md#what-it-cant-read) lists the routes it doesn't find at all. |
| A second run | When nothing has changed, the result comes from the extraction cache. After any edit, suss reads the whole project again. |
| `suss ask "why does ..."` | "Why does a name resolve to a target" isn't supported. |
| `suss infer stub` | It can't draft a stub for a Rust project yet. |
| `modules` in `suss.json` | suss doesn't use the list for Rust, and the run prints a line about it. |
| Actix Web, Rocket, warp, sqlx, Diesel and SeaORM | suss doesn't have a pack for these yet. `suss init` lists the ones your `Cargo.toml` requires. |

## Modules and resolution

| | Supported |
|---|---|
| ESM | Yes |
| Loading a package with `require` | Yes, the same as an `import`. In a `.ts` file TypeScript gives `require` no types, so the Drizzle and Google Cloud Storage packs miss the calls they find by type. |
| `moduleResolution: "node"`, `"node16"`, `"nodenext"` | Yes |
| `moduleResolution: "bundler"` | Yes |
| `paths` aliases (`~/*`, `@app/*`) | Yes |
| A tsconfig that `extends` a base | Yes. A base in another package of the same workspace is found before the install links it. An `extends` that still doesn't resolve to a file is reported as `tsconfigPartlyRead`, since TypeScript then reads with its defaults. |
| JavaScript in a project with a tsconfig | Yes, when the tsconfig includes it or it's [part of the app](/guides/fix-an-empty-run#which-javascript-counts). An `exclude` or a written `allowJs: false` leaves it out, and suss says so. |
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

**Other languages.** suss doesn't read Java, C# or any other language. The adapter interface isn't tied to a particular language. Somebody could write an adapter for one of them, the way the Python, Ruby, Go and Rust adapters were written.
