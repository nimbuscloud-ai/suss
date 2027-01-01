---
title: FAQ
description: What engineers and team leads ask before they try suss, and in the first week of running it.
---

# FAQ

## For engineers

### What is suss, in one sentence?

suss works out every path through every function in your code, pairs those descriptions across the places where two units meet, and reports where the two sides disagree.

A place where two units meet is an HTTP call, a GraphQL field, a queue, a database table, an environment variable, or a function call across a package boundary.

### What does it look like when it finds something?

A route returns an order as the database has it, and the panel that draws the order reads a field the route never sends.

```ts
// src/api.ts
app.get("/orders/:id", (req, res) => {
  const order = orders[req.params.id];
  if (!order) {
    res.status(404).json({ error: "not found" });
    return;
  }
  res.status(200).json(order);   // { id, customer, total }
});

// src/orderPanel.ts
export function loadOrder(id: string) {
  return fetch(`/orders/${id}`)
    .then((res) => res.json())
    .then((data) => data.customerName);
}
```

```bash
suss extract -f express -f fetch -o summaries/code.json
suss check --dir summaries/
```

```
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "customerName", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: src/api.ts::get (src/api.ts:13)
  consumer: src/orderPanel.ts::loadOrder (src/orderPanel.ts:1)
  boundary: express (http) GET /orders/:id
```

Both files typecheck. The two files don't share a type, and `customerName` comes back undefined at runtime without an error.

### How is this different from TypeScript types or a generated client?

A shared type or a generated client catches a wrong shape: a missing field, or a field of the wrong type. It works when both sides are TypeScript and the spec the client was generated from matches the handler.

It doesn't say which branch of the handler returns which status and body. It doesn't reach a caller written in Python or Ruby, and it trusts a spec even when the handler behind it does something else.

suss reads the branches on both sides, in whichever language each side is written, and compares a spec with the handler as well as with the client. Here the type is the same on two branches and the behavior isn't.

<!-- suss:example -->

`src/contract.ts`, the type both sides share:

```ts
import { initContract } from "@ts-rest/core";

const c = initContract();

export const contract = c.router({
  getAccount: {
    method: "GET",
    path: "/accounts/:id",
    responses: {
      200: c.type<{ id: string; plan: string; closed: boolean }>(),
      404: c.type<{ error: string }>(),
    },
  },
});
```

`src/handler.ts`, which also returns a 200 for a closed account:

```ts
import { initServer } from "@ts-rest/express";
import { contract } from "./contract";

declare function findAccount(
  id: string,
): Promise<{ id: string; plan: string; closedAt: Date | null } | null>;

const s = initServer();

export const router = s.router(contract, {
  getAccount: async ({ params }) => {
    const account = await findAccount(params.id);

    if (!account) {
      return { status: 404 as const, body: { error: "not found" } };
    }

    if (account.closedAt) {
      return {
        status: 200 as const,
        body: { id: account.id, plan: "none", closed: true },
      };
    }

    return {
      status: 200 as const,
      body: { id: account.id, plan: account.plan, closed: false },
    };
  },
});
```

`src/billingPanel.ts`, a client that shows the plan on every response except a 404:

```ts
export async function loadPlan(id: string) {
  const response = await fetch(`/accounts/${id}`);

  if (response.status === 404) {
    return { plan: null };
  }

  const account = await response.json();
  return { plan: account.plan };
}
```

```bash
suss extract --dir . -f ts-rest -f fetch -o summaries/all.json
suss check --dir summaries/
```

<!-- suss:excerpt -->

```
[WARNING] unhandledProviderCase
  Provider transition getAccount:response:200:fa2650f for status 200 produces body with closed = true, but the consumer has no branch that tests for this value
  provider: src/handler.ts::getAccount (src/handler.ts:11)
  consumer: src/billingPanel.ts::loadPlan (src/billingPanel.ts:1)
  boundary: ts-rest (http) GET /accounts/:id
```

Both 200 branches match `{ id: string; plan: string; closed: boolean }`. The compiler doesn't complain about either. suss reports each 200 body the panel treats the same, the one with `closed = true` first.

The panel shows `"none"` as the plan of a closed account, because it never reads `closed`.

<!-- suss:unchecked the rest of this page shows output from projects it does not build -->

### Does it work with our stack?

suss reads TypeScript and JavaScript, Python, Ruby, Go and Rust, through 76 packs. Go and Rust are in [preview](/reference/compatibility#languages). These are the main packs:

| | TypeScript and JavaScript | Python | Ruby | Go | Rust |
|---|---|---|---|---|---|
| Server | Express, Fastify, Hono, NestJS, Next.js, ts-rest, Lambda handlers | FastAPI and flask-restx routes | Rails controllers, graphql-ruby | net/http, Gin, chi and gorilla/mux routes | axum routes |
| Client | fetch, axios, openapi-fetch, the clients `@hey-api/openapi-ts` generates, Apollo Client | requests, httpx and aiohttp calls | Faraday and Net::HTTP calls | net/http calls | reqwest calls |
| Storage | Prisma, Drizzle, TypeORM, Mongoose, node-postgres, Redis, BigQuery | SQLAlchemy, SQLModel | ActiveRecord | database/sql | |
| AWS | The AWS clients for SQS, SNS, EventBridge, DynamoDB, S3, Secrets Manager and SSM | | | | |
| Jobs | BullMQ | Celery tasks | ActiveJob and Sidekiq jobs | | |
| Tests | vitest | pytest | RSpec, Minitest | | |

[What suss reads](/reference/coverage) looks up any technology by name and says whether suss reads it, and [Pack catalog](/packs/catalog) lists every pack.

suss doesn't read these yet:

- Django and Django REST framework, plain Flask, Quart and Bottle in Python, and Sinatra and Grape in Ruby.
- Koa, hapi and tRPC on a TypeScript server, and Angular's HttpClient, urql and Relay on the client.
- Echo, Fiber, GORM and sqlx in Go.
- Actix Web, Rocket, warp, sqlx, Diesel and SeaORM in Rust.
- gRPC, and Kafka outside NestJS microservices.
- Any other language, such as Java, C# or PHP.

When your project depends on one of the libraries in the first four items, `suss init` lists it as something suss doesn't read. The first run tells you which part of the project went unread.

suss reads TypeScript and JavaScript through ts-morph, and Python, Ruby, Go and Rust through tree-sitter compiled to WASM. You don't need an interpreter, or the Go or Rust toolchain installed.

`suss extract --lang python`, `--lang ruby`, `--lang go` and `--lang rust` pick those adapters, and a directory with a `pyproject.toml`, a `Gemfile.lock`, a `go.mod` or a `Cargo.toml` in it is recognized without the flag. [Go](/reference/compatibility#go) and [Rust](/reference/compatibility#rust) say where suss stops in those projects.

Over this repository's own `fixtures/python-webapp`, `suss extract --dir fixtures/python-webapp -f fastapi -f flask-restx` writes 14 summaries, 8 of them routes with a path. Here are two of them, with the rest cut:

```
myapp/fastapi_app.py
├─ GET /items/{item_id}  (fastapi handler | line 26 | confidence: low)
│      if  request input fails validation
│        -> 422
│      else
│        -> 200 TodoResponse
│
└─ POST /items  (fastapi handler | line 31 | confidence: low)
       if  request input fails validation
         -> 422
       else
         -> 201 TodoResponse
```

The IR and the checker never see which language a summary came from. Both read `BehavioralSummary[]` JSON. A Python service and a TypeScript client compare against each other in one `check` run. [Read Python or Ruby](/guides/python-and-ruby) lists what each adapter reads and where it stops.

### Does it work with a monolith, a monorepo, microservices or multi-repo?

Yes, with the limits listed after these four cases.

- **Monolith.** A bare `npx @suss/cli check` reads the whole app without any setup. In a Rails app, or a Next.js app whose pages call its own API routes, it pairs each call with the route it reaches.
- **Monorepo.** `suss init` finds each package, from the workspace declaration in `package.json`, `pnpm-workspace.yaml`, `lerna.json` or `turbo.json`, or from each service's own dependency manifest. A bare `check` then reads every package and pairs a frontend with its backend, and a service with the services it calls.
- **Microservices.** In one repository they're a monorepo to suss. The same bare `check` pairs a service's HTTP calls and queue messages with the service on the other end. Across repositories they're a multi-repo setup.
- **Multi-repo.** Each repository checks in its summaries, or you read the other service's OpenAPI document with `suss contract --from openapi`, and `check` pairs across them. [Work across services](/guides/work-across-services#two-repos) has the commands.

Two things stop a pair from forming:

- A call to the other service by its public host name, such as `https://api.example.com/orders`, pairs only when `suss.json` lists that host under `hosts`, or when an OpenAPI document in the run lists it under `servers`. A call to `localhost` or to a name without a dot, such as a container's service name, pairs without it. So does a call to a private address or to a host such as `orders.internal`, but its findings have low confidence, because suss can't tell which service runs there. [Hosts the project serves](/reference/cli/extract#hosts-the-project-serves) has the format.
- When two services serve the same path, `check` doesn't compare a client outside both of them with either one, and reports an `ambiguousProvider` warning instead. Check that client against one service per run.

### Do we have to change our code?

No. suss reads your source as it is, without decorators, JSDoc tags or annotations.

`suss init` picks the packs from your dependencies and writes them to `suss.json`. Type resolution matches what your compiler sees, because a run uses your `tsconfig.json` when there is one.

A pack that needs one fact your code doesn't state, such as which database ActiveRecord talks to, gets it from your project's config files, and `init` prints the value it found.

### What happens with our own wrapper or framework?

suss follows a call into your own code. A helper that wraps `fetch` or a base controller your routes extend is read like any other function.

In FastAPI, NestJS and Rails, a status a helper raises, such as an `HTTPException(404)` in a lookup function, shows up on each route that calls the helper. A call into a library without a pack is listed as a call suss couldn't follow, and the rest of the unit is still described.

| What you wrote | What suss needs |
|---|---|
| A helper or base class in your own code | Nothing. suss follows the call. |
| A package of yours that re-exports a framework's decorator or base class | A stub. |
| A framework of your own | A pack. |

A stub is a short YAML file that says which decorator or class of the framework your package passes on. `suss infer stub <package>` drafts one from how your code calls the package. [Your own wrapper around a route decorator](/guides/python-and-ruby#your-own-wrapper-around-a-route-decorator) shows one in Python and one in Ruby.

A pack is data saying how the framework registers handlers, where a status code attaches to a response, and which of a library's calls are effects, declared with `@suss/recognize`. Most packs are 100 to 300 lines of data, and they all run on the same analyzer.

A pack can live in a package of yours, and `-f @your-scope/your-pack` loads it. [Write a pack](/packs/write-a-pack) walks through one.

### Does it read GraphQL, tRPC, generated clients, queues and Lambdas?

- **GraphQL.** suss reads code-first Apollo Server, NestJS GraphQL and graphql-ruby resolvers, a schema file with `suss contract --from graphql`, and an AppSync API from its template. On the client it reads Apollo Client hooks and `client.query` calls, including documents from graphql-codegen's client preset, and committed `.graphql` operation files. It doesn't read urql, Relay or graphql-request.
- **tRPC.** Not read. `init` lists it as something suss doesn't read when the project depends on `@trpc/server`.
- **Generated clients.** suss reads the SDK functions `@hey-api/openapi-ts` generates with `-f hey-api`, and `openapi-fetch` calls with `-f openapi-fetch`, each as a client of the operation it calls. orval doesn't need a separate pack, because it writes each operation as a call to axios or fetch. suss doesn't read the clients openapi-generator or oazapfts write.
- **Queues and jobs.** suss reads SQS, SNS and EventBridge sends through the AWS SDK, BullMQ workers and the code that adds jobs, Celery tasks, Sidekiq and ActiveJob jobs, NestJS microservice handlers and client sends on NATS, Kafka or BullMQ, and a Cloudflare Worker's queue handler. It pairs each send with the consumer on the same channel. It doesn't read kafkajs, RabbitMQ or Google Pub/Sub client calls.
- **Lambdas.** suss reads Lambda handlers in TypeScript, Python and Ruby, found from the `Handler` a SAM template or `serverless.yml` gives each function. It wires the API Gateway, SQS, SNS, S3, schedule and EventBridge events those files declare. A Kinesis or DynamoDB stream trigger isn't wired. A function behind one is reached only by name.

### What happens with dynamic code and metaprogramming?

suss lists what it couldn't read instead of guessing at it.

| What suss can't read | What it does instead |
|---|---|
| A condition it can't take apart | Keeps it in the summary as its source text, marked opaque. |
| A call that lands somewhere suss can't read, such as a method defined at run time | Lists it under `Could not follow` in `inspect`. Every `check` ends with a line counting the units described only in part. |
| A route whose path suss can't read at all, such as one taken from a settings object | Leaves the path out. The route prints as `GET ?` and doesn't pair with anything, because a guessed path would pair it with somebody else's handler. |
| A route's path, an Express mount or a Rails scope that starts with a base the deployment sets, such as `${process.env.ROOT}/health` | `check` doesn't report calls into that service as calls to a missing route, since the run doesn't say what the base is. |

### How noisy is it?

Errors fail a run and warnings only print. You can run it on an old codebase without a wall of failures. Info findings are counted rather than printed.

A finding needs both sides read: suss reports a disagreement only when it read the provider and the consumer. One cause that reaches many boundaries, such as a middleware that sends 401 on every route behind it, prints once.

On lobsters, a public Rails app with a JavaScript front end, a first bare `check` without any setup reports 12 warnings and zero errors, and 7 of the 12 come from one shared cause. There's no measured false-positive rate yet.

The output marks the places where suss was unsure. A branch condition suss couldn't resolve becomes an `opaque` predicate with the source text kept. A value whose origin it couldn't trace becomes an `unresolved` subject, and stays in the summary.

Every summary has a `confidence` block. On top of those, each `check` run ends with a line saying how much of the code it couldn't follow:

```
suss met a call it could not follow in one unit, of 6, so that one is described in part. `suss inspect` says which calls.
```

You'll get outright false positives sometimes, findings about something the code doesn't do. Usually the cause is a wrapper you wrote that the pack has no pattern for. Add that pattern to the pack and the finding goes away.

A finding you decide to keep goes in `.sussignore` once, and the next run leaves it out.

### How long does it take on a large repo?

About a minute for the first read of a large TypeScript app, and seconds after that.

These are cold reads, one `suss extract --no-cache` each, timed by the byte check on 2026-11-18 with a build of main between 0.40.0 and 0.40.1, on an Apple M2 Max with 12 cores and 32 GB of memory:

| App | Language | Summaries | Time | Peak memory |
|---|---|---|---|---|
| cal.com `apps/web` | TypeScript | 4,195 | 60 s | 7.0 GB |
| mastodon | Ruby | 3,132 | 17 s | 2.6 GB |
| dispatch | Python | 1,067 | 10 s | 1.8 GB |

Later runs read only the files that changed, from a per-file cache. On lobsters, a second read of an unchanged tree took 1.9 s, and one after editing a controller took 3.1 s.

### What if a run runs out of memory?

If a run stops with "JavaScript heap out of memory", give it more:

| Command | How to raise the limit |
|---|---|
| `extract` | `NODE_OPTIONS=--max-old-space-size=16384` |
| A bare `check`, or `map` | `--read-memory` |

suss uses a size set there as it is. [Memory](/reference/cli/#memory) says how it picks the limit.

suss picks a limit of up to 16 GB from the machine's memory. The largest public NestJS server suss is measured on peaks at 8.1 to 8.6 GB of memory under an 8 GB heap, and spends much of its time collecting garbage.

### Which coding agents does it work with?

Any agent that can run a command or call an MCP tool.

- **Claude Code.** The suss plugin starts the MCP server, checks each edit the agent makes against both sides of every boundary it touches, and when the agent stops, compares what changed with the list of changes the agent wrote before its first edit. [Check an agent's edits](/guides/supervise-an-agent) covers it.
- **Cursor, Codex and other MCP clients.** `npx @suss/mcp` takes the same questions `suss ask` takes, and reads the tree again whenever a file changes. [Use suss with your coding agent](/start/use-with-your-agent) has one prompt that sets it up in each.
- **CI.** The `inspect-diff` action posts what a pull request did to each route and table as a comment, and `suss check --base origin/main` fails the job on an error the branch introduced, whoever wrote the code. [Run suss in CI](/guides/ci-integration) has the workflow.

An agent without MCP can run the CLI with `--json`, and the repository's `AGENTS.md` says which command to run for which question.

### How do I run it for the first time?

Run `suss init` in your project. It reads your dependencies, works out which packs your stack needs, and prints or runs the commands.

[Quickstart](/start/quickstart) walks through the first run end to end.

### Do I need to install anything besides the CLI?

No. Every pack ships inside `@suss/cli`. `npx @suss/cli init` is the whole installation.

You do need your project's own dependencies installed, because some packs resolve types through them. [Compatibility](/reference/compatibility#dependencies) says which.

### Why didn't my run find anything?

Almost always because the pack list doesn't match the stack, or because a pack needs a dependency that isn't installed.

The run reports where it stopped, file by file and pack by pack. [Troubleshooting an empty run](/guides/fix-an-empty-run) goes through that output case by case.

### How do I silence a finding I've accepted?

Put a rule in `.sussignore`. Every finding prints the rule that would silence it.

A rule can mark a finding (still shown, dropped from the exit code), downgrade it one severity, or hide it. [Accept a finding](/guides/accept-a-finding) has the format.

### What is a "boundary"?

Any place where two units of code meet across a contract: an HTTP request from a client to a handler, a function exported from one package and called from another, a query against a database schema, a message on a queue, a React parent rendering a child.

The contract can be implicit, such as a function signature, or written down, such as an OpenAPI document or a Prisma schema.

Every boundary has a provider side that produces the value and a consumer side that acts on it, even when both are in one process. `suss check --all` opens by printing what it paired at each one:

```
Compared 2 boundaries:
  GET /orders/{id}
    proj::src/api.ts::get#GET /orders/{id} <-> proj::src/client.ts::loadOrder
    openapi:openapi.yaml::GET /orders/{id} <-> proj::src/client.ts::loadOrder
    proj::src/api.ts::get#GET /orders/{id} <-> openapi:openapi.yaml::GET /orders/{id}
  POST /orders
    proj::src/api.ts::post#POST /orders <-> openapi:openapi.yaml::POST /orders
```

### What boundaries are modelled?

HTTP, GraphQL, storage, message buses, runtime configuration, deployed-unit invocation, metrics, and in-process function calls across a package export.

Which libraries suss reads at each of those comes from the packs, and [Pack catalog](/packs/catalog) is the list. Adding a boundary means adding a pack, and the code around the pack stays as it is.

### What does "behavioral drift" mean?

Two pieces of code, or one piece of code and one written contract, that used to agree about what crosses a boundary and now don't.

The agreement was about behavior, so the types may not have changed at all:

- A handler used to return `404` for soft-deleted users and now returns `200 { status: "deleted" }`. The caller still takes `200` to mean the user exists.
- A Prisma write used to set `email` and the schema dropped the column. The field is still in the input type. The type checker doesn't complain, and only the database refuses it.
- A queue producer used to send `{ userId: string }` and the consumer parses `userId` as a number. Both compile and run, and the wrong value gets stored.

### What is the difference between `suss extract` and `suss contract`?

One reads code and one reads a document. `extract` derives summaries from the implementation, and `contract` reads a written artifact and emits summaries in the same form.

Both feed `suss check`, which pairs them. Sometimes `contract` turns up behavior that your handlers don't produce. Reading `fixtures/aws-lambda/template.yaml` gives 31 summaries, six of them routes. Here is one route, with the other 30 cut:

```
cloudformation:fixtures/aws-lambda/template.yaml:ListWidgetsFunction:List
└─ GET /widgets  (apigateway handler | line 0)
     Contract:
       if  aws:apigateway:status-504
         -> 504  !! undeclared
       elif  aws:apigateway:status-502
         -> 502  !! undeclared
```

API Gateway produces those two itself, on an integration timeout and an integration failure. The Lambdas don't write them, but every caller can receive them.

### Can library authors publish suss summaries with their package?

Yes. Run `suss extract` at publish time and ship the JSON in `dist/`, and consumers pair against it without needing your source.

The `packageExports` discovery variant writes one provider summary per public export, resolved through your `package.json` entry points. You never list the exports by hand.

On the consumer side the `packageImport` variant finds every call site of an imported binding, and the two sides pair by `fn:<package>::<exportPath>`. [Publish summaries](/guides/publish-summaries) has the convention.

### Is the format stable?

The IR (`@suss/behavioral-ir`) and its JSON Schema are versioned, and a breaking change gets a major version bump.

The CLI flags and the `inspect` output still change between releases. Build any tool of yours on the JSON. [Summary format](/reference/summary-format#stability-guarantees) lists what is guaranteed.

## For team leads

### What does a team get out of it?

A description of what each route, job and query does on every path, written from the code and kept current as it changes, and a check that the two sides of each boundary still agree.

In practice that's four things:

- A reviewer sees what a pull request did to each route and table, in a comment beside the text diff.
- A frontend that reads a field its backend stopped sending, or a route that returns a status its callers don't handle, fails CI with the file and line on both sides.
- An agent asks what calls a route or writes a table before it edits one.
- A new engineer opens one page with every route, table and env var on it, from `suss map`.

### Does our code leave our machines? Does it use AI?

No to both. suss reads your source on the machine that runs it, and the summaries it writes stay in your project unless you commit or publish them. It doesn't use AI. The same source gives the same answer on every run.

suss doesn't send telemetry. The only network call it makes by itself asks the npm registry whether a newer release exists, only in an interactive terminal, and `CI` or `SUSS_NO_UPDATE_NOTICE` turns it off.

`suss contract` fetches a spec only when you give it a URL instead of a file.

### We already have types and tests. What does this add?

Each of those reads one side of a boundary, and suss reads both sides and compares them.

| Tool | What it checks | What suss adds |
|---|---|---|
| A type checker | Whether the shapes line up. | Which branch produced a value, and under what condition. |
| A test or a contract test | The cases somebody wrote. | Every reachable case, including the ones without a test. |

You keep running all of them. [Compared to other tools](/why/compared) takes the type checker, the linter, the spec validator, the contract test, AI review and grep one at a time.

### Will it fail our build?

It can. `suss check` exits non-zero when it reports any `error`-severity finding, and `--fail-on warning` or `--fail-on info` moves the gate.

[Exit codes](/reference/cli/exit-codes) lists every code, and [Run it in CI](/guides/ci-integration) has a workflow to copy.

### What does adopting it cost?

One dev dependency, one config file, and a few minutes. You add `@suss/cli`, which needs Node 20 or later, and `suss init` writes `suss.json` with the packs your project needs. There is no server to run and no account to create.

After that, the upkeep is small:

- When the team accepts a finding, it goes in `.sussignore` with a reason, once.
- When the stack gains a library, `suss.json` gains a pack, and `init` says which.
- In CI, the `inspect-diff` action reads the base and the head of each pull request. That's about two reads of the project per push. The times in [How long does it take on a large repo?](#how-long-does-it-take-on-a-large-repo) say what one read costs.

[Adopt suss in steps](/guides/adopting-suss) goes from one service to a merge gate, with what each step costs.

### What does it cost, and what is the license?

suss is open source under the Apache License 2.0. The CLI, every pack, the MCP server and the Claude Code plugin are free to use, commercially included.

### Who maintains it?

Nimbus Cloud AI LLC builds suss in the open at [github.com/nimbuscloud-ai/suss](https://github.com/nimbuscloud-ai/suss), where issues and pull requests go. A release has gone out about once a week since October 2026, and the [changelog](/reference/changelog) lists each one.

suss is at version 0. A release can still change a flag or the text output. The summary format has a separate version. [SECURITY.md](https://github.com/nimbuscloud-ai/suss/blob/main/SECURITY.md) says how to report a vulnerability.

### What is out of scope?

Anything that needs a running system, a database of history, or a server.

- Cross-service aggregation, dashboards and historical drift tracking. Those all consume summaries suss produces.
- Continuous monitoring. suss runs on demand, locally or in CI, and never as a daemon.
- Authorial intent, mostly. suss derives what the code does. Written contracts say some of what it should do, and [intent docs](/guides/check-against-intent) your team writes are checked separately.
- Runtime instrumentation. suss doesn't read anything from your running system. `suss corroborate --experimental` does run handlers, locally, against inputs it generates, and it records what it saw beside the derived claim, which stays as it was.
