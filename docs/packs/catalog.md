---
title: Pack catalog
description: Every pack suss ships, what each one reads, and which ones the frameworks and contract sources in your stack need.
---

# Pack catalog

Every pack ships inside the CLI, so there is one install and nothing else to add:

```bash
npm install --save-dev @suss/cli
```

Seventy-six packs read code today, across sixty-one frameworks, twelve HTTP and GraphQL clients, and the Node runtime. Ten contract readers turn a declared artifact into summaries in the same format. `@suss/contract-intent` reads the intent documents your team writes, separately from all of those.

Most of the packs read TypeScript and JavaScript. The Python and Ruby ones read routes, database calls, outbound HTTP, background jobs and tests, and the [Python and Ruby guide](/guides/python-and-ruby) shows how to run them. The Go ones read routes in net/http, Gin, chi and gorilla/mux, and the standard library's requests and database calls, and [Go](/reference/compatibility#go) says where they stop. The Rust ones read axum's routes and the requests sent with reqwest. A pack's row says which of those languages it reads, and rspec reads Ruby.

The quickest way to find your packs is to let suss look:

```bash
suss init
```

It reads your dependencies, tells you which packs match, and offers to write them into `suss.json`. The [add-to-project guide](/guides/add-to-project) goes through the whole setup.

To look up one technology by name, including the ones suss does not read yet, use [What suss reads](/reference/coverage).

## What to run, by stack

The first column of every table below is the name `-f` takes, and `-f` is repeatable. `suss contract --from <source>` reads a declared artifact, so there is no pack for one.

| Stack | What to run |
|---|---|
| ts-rest full-stack | `-f ts-rest`, which reads the provider and the client through the contract |
| Hono and fetch | `-f hono -f fetch` |
| Express and fetch | `-f express -f fetch` |
| Next.js route handlers | `-f nextjs` |
| React and GraphQL | `-f react -f apollo-client` |
| Lambda and SQS | `-f aws-sqs -f node`, and `contract --from cloudformation` |
| BullMQ workers and the code that adds jobs | add `-f bullmq` |
| Cloudflare Worker | `-f cloudflare-workers`, and `contract --from wrangler` |
| Postgres through Prisma | add `-f prisma`, and `contract --from prisma` |
| Postgres through Drizzle | add `-f drizzle` |
| MongoDB through Mongoose | add `-f mongoose` |
| NestJS with TypeORM repositories | add `-f typeorm` |
| Go with net/http and database/sql | `-f go-net-http -f go-http`, and `-f database-sql=suss.database-sql.json` |
| Go with Gin, chi or gorilla/mux | the row above, and add `-f gin`, `-f chi` or `-f gorilla-mux` |
| Rust with axum and reqwest | `-f axum -f reqwest` |

## Frameworks

A framework pack finds the units a framework defines: a route handler, a component, a resolver, a queue consumer. Run one of these and `suss extract` has something to describe.

<!-- generated from what each pack declares: framework -->

| Name | What it reads | Coverage |
|---|---|---|
| [`activejob`](../../packages/framework/activejob) | ActiveJob jobs and ActionMailer messages (Ruby): each job's perform and each mailer method is a consumer of an activejob channel, and perform_later or deliver_later a send to it. | ![](../../.github/badges/coverage-activejob.svg) |
| [`apollo`](../../packages/framework/apollo) | Apollo Server resolvers (code-first). | ![](../../.github/badges/coverage-apollo.svg) |
| [`aws-lambda`](../../packages/framework/aws-lambda) | AWS Lambda HTTP handlers, paired with the routes a SAM template or serverless.yml declares. | ![](../../.github/badges/coverage-aws-lambda.svg) |
| [`aws-lambda-python`](../../packages/framework/aws-lambda) | AWS Lambda handlers written in Python, found from the Handler a SAM template or serverless.yml gives each function. | ![](../../.github/badges/coverage-aws-lambda.svg) |
| [`aws-lambda-ruby`](../../packages/framework/aws-lambda) | AWS Lambda handlers written in Ruby, found from the Handler a SAM template or serverless.yml gives each function, including a class method written `file.Module::Class.method`. | ![](../../.github/badges/coverage-aws-lambda.svg) |
| [`axum`](../../packages/framework/axum) | Routes registered on an axum `Router` (Rust), through `nest` and `merge`. The status comes from what the handler returns, through the project's own `IntoResponse` and `From` impls, and from what `Path`, `Query`, `Json` and `Form` send when the request doesn't match. | ![](../../.github/badges/coverage-axum.svg) |
| [`bullmq`](../../packages/framework/bullmq) | BullMQ workers and queues: each worker's processor is a consumer on its queue, and each add to a queue is a message send on it. | ![](../../.github/badges/coverage-bullmq.svg) |
| [`celery`](../../packages/framework/celery) | Celery tasks (Python). A function under `@app.task` or `@shared_task` is the consumer of its task, and `.delay`, `.apply_async` and `send_task` are sends to it, so a route that enqueues a task reaches what the task does. | ![](../../.github/badges/coverage-celery.svg) |
| [`chi`](../../packages/framework/chi) | chi routes on `chi.NewRouter()` (Go, v1 and v5), `Route` / `Group` / `With` / `Use` scopes, `Mount` sub-routers, and responses sent through `http.ResponseWriter` or `github.com/go-chi/render`. | ![](../../.github/badges/coverage-chi.svg) |
| [`cloudflare-workers`](../../packages/framework/cloudflare-workers) | A Cloudflare Workers entrypoint: one unit per trigger the default export defines, and the bindings its code reads off the argument they arrive in. | ![](../../.github/badges/coverage-cloudflare-workers.svg) |
| [`connect`](../../packages/framework/connect) | Connect services and clients written with Connect-ES. The pack has no patterns yet, so it doesn't read anything. | ![](../../.github/badges/coverage-connect.svg) |
| [`express`](../../packages/framework/express) | Express handlers. | ![](../../.github/badges/coverage-express.svg) |
| [`fabrication`](../../packages/framework/fabrication) | Fabrication builds in tests (Ruby), typed by the class each fabricator builds, so a test's calls on them are followed. | ![](../../.github/badges/coverage-fabrication.svg) |
| [`factory-bot`](../../packages/framework/factory-bot) | factory_bot builds in tests (Ruby), typed by the class each factory builds, so a test's calls on them are followed. | ![](../../.github/badges/coverage-factory-bot.svg) |
| [`fastapi`](../../packages/framework/fastapi) | FastAPI routes (Python). The verb comes from the decorator's attribute name, or from the `methods` an `api_route` decorator lists. `APIRouter` prefixes are composed through every `include_router` mount on the way from the app, and `response_model` and `status_code` are taken as the declared contract. | ![](../../.github/badges/coverage-fastapi.svg) |
| [`fastify`](../../packages/framework/fastify) | Fastify handlers. | ![](../../.github/badges/coverage-fastify.svg) |
| [`flask-restx`](../../packages/framework/flask-restx) | flask-restx `Resource` routes (Python), including a project's own wrapper module that re-exports the route decorator. A route is served under its blueprint's `url_prefix`, its `Api`'s `prefix` and its namespace's `path`, or its namespace's name when that states no path. | ![](../../.github/badges/coverage-flask-restx.svg) |
| [`gin`](../../packages/framework/gin) | Gin routes on `gin.Default()` and `gin.New()` (Go), groups, `Use` and per-route middleware, and responses sent through `*gin.Context`. | ![](../../.github/badges/coverage-gin.svg) |
| [`go-net-http`](../../packages/framework/go-net-http) | Routes registered on net/http's `ServeMux` (Go), with the method and wildcards of Go 1.22 patterns. The status is the first `WriteHeader` on the path, or 200, and `http.Error`, `http.NotFound` and `http.Redirect` send their own. | ![](../../.github/badges/coverage-go-net-http.svg) |
| [`gorilla-mux`](../../packages/framework/gorilla-mux) | gorilla/mux routes on `mux.NewRouter()` (Go, v1.7 and v1.8), chained `Methods` / `Path` / `PathPrefix` / `Subrouter` builders, `Use` middleware, narrowing matchers (`Queries`, `Host`, `Schemes`, `Headers`), and responses sent through `http.ResponseWriter`. | ![](../../.github/badges/coverage-gorilla-mux.svg) |
| [`graphql-ruby`](../../packages/framework/graphql-ruby) | graphql-ruby class-based field DSL (Ruby). The pack follows `mutation:` and `resolver:` wiring to the referenced class, wherever the run declares it, and reads its arguments, its payload, its `resolve` method and the `ready?` and `authorized?` hooks that run first. It follows `resolver_method:` to the type's own method. Each path through that method records what the field returns, from its declared type with null where the schema allows it and the object type's fields, and the errors it raises or returns. It also records the model a resolver reads through `dataloader`, when a storage pack in the run recognizes that model. | ![](../../.github/badges/coverage-graphql-ruby.svg) |
| [`grpc-js`](../../packages/framework/grpc-js) | gRPC services and clients written with @grpc/grpc-js. The pack has no patterns yet, so it doesn't read anything. | ![](../../.github/badges/coverage-grpc-js.svg) |
| [`grpc-ruby`](../../packages/framework/grpc-ruby) | gRPC services and clients written with the grpc gem (Ruby). The pack has no patterns yet, so it doesn't read anything. | ![](../../.github/badges/coverage-grpc-ruby.svg) |
| [`grpcio`](../../packages/framework/grpcio) | gRPC services and clients written with grpcio (Python). The pack has no patterns yet, so it doesn't read anything. | ![](../../.github/badges/coverage-grpcio.svg) |
| [`hono`](../../packages/framework/hono) | Hono handlers, including the `c.json(body, status)` argument order. | ![](../../.github/badges/coverage-hono.svg) |
| [`minitest`](../../packages/framework/minitest) | Minitest and Rails test cases (Ruby), named by class and test method, so a PRD scenario can say which test covers it. | ![](../../.github/badges/coverage-minitest.svg) |
| [`nestjs-graphql`](../../packages/framework/nestjs-graphql) | NestJS GraphQL resolvers. | ![](../../.github/badges/coverage-nestjs-graphql.svg) |
| [`nestjs-microservices`](../../packages/framework/nestjs-microservices) | NestJS microservices: each `@EventPattern` and `@MessagePattern` handler is a consumer on the channel its decorator states, and each `emit` and `send` on a client is a message send on the channel it's called with. | ![](../../.github/badges/coverage-nestjs-microservices.svg) |
| [`nestjs-rest`](../../packages/framework/nestjs-rest) | NestJS REST controllers. | ![](../../.github/badges/coverage-nestjs-rest.svg) |
| [`nextjs`](../../packages/framework/nextjs) | Next.js route handlers, pages and server actions. The route comes from where the file is on disk, and a `"use server"` function becomes an action unit. | ![](../../.github/badges/coverage-nextjs.svg) |
| [`package-exports`](../../packages/framework/package-exports) | The boundary between packages in one workspace: public exports on the provider side, and imports of them on the consumer side. The pack reads the workspace manifest, so you don't have to list the packages for each project. | ![](../../.github/badges/coverage-package-exports.svg) |
| [`pytest`](../../packages/framework/pytest) | pytest tests (Python), named by their node ids, so a PRD scenario can say which test covers it. | ![](../../.github/badges/coverage-pytest.svg) |
| [`rails`](../../packages/framework/rails) | Rails controller actions (Ruby), bound to the method and path `config/routes.rb` gives each one. An action the routes file does not reach is still discovered, without a boundary. The YAML files under `config/` that Rails renders through ERB at boot are read as code that runs when the app loads. | ![](../../.github/badges/coverage-rails.svg) |
| [`react`](../../packages/framework/react) | React function components, event handlers and `useEffect` bodies. | ![](../../.github/badges/coverage-react.svg) |
| [`react-query`](../../packages/framework/react-query) | TanStack Query hooks. The pack links a component to the query function that its `useQuery` or `useMutation` call runs. | ![](../../.github/badges/coverage-react-query.svg) |
| [`react-router`](../../packages/framework/react-router) | React Router loaders, actions and routes. | ![](../../.github/badges/coverage-react-router.svg) |
| [`rspec`](../../packages/framework/rspec) | RSpec examples, named by their group titles, so a PRD scenario can say which test covers it. | ![](../../.github/badges/coverage-rspec.svg) |
| [`sidekiq`](../../packages/framework/sidekiq) | Sidekiq jobs (Ruby): each job's perform is a consumer of a sidekiq channel, and perform_async, perform_in or perform_at a send to it. | ![](../../.github/badges/coverage-sidekiq.svg) |
| [`ts-rest`](../../packages/framework/ts-rest) | ts-rest handlers and clients, and the contract both sides are built from. | ![](../../.github/badges/coverage-ts-rest.svg) |
| [`vitest`](../../packages/framework/vitest) | vitest cases, named by their titles, so a PRD scenario can say which test covers it. | ![](../../.github/badges/coverage-vitest.svg) |

<!-- end framework -->

## Clients

A client pack finds the call sites on the other side and binds each one to the method and path it sends. The checker uses that binding to pair a call with whatever serves the route.

<!-- generated from what each pack declares: client -->

| Name | What it reads | Coverage |
|---|---|---|
| [`aiohttp`](../../packages/client/aiohttp) | aiohttp call sites (Python): the request methods on a `ClientSession`, opened with `async with` or held in an assignment. | ![](../../.github/badges/coverage-aiohttp.svg) |
| [`apollo-client`](../../packages/client/apollo) | `@apollo/client` hooks and imperative `client.query` calls. | ![](../../.github/badges/coverage-apollo-client.svg) |
| [`axios`](../../packages/client/axios) | axios call sites, including calls on a client that `axios.create` made. | ![](../../.github/badges/coverage-axios.svg) |
| [`faraday`](../../packages/client/faraday) | Faraday call sites (Ruby): a request method on the module itself or on a connection `Faraday.new` built, with the call's path resolved against that connection's own URL the way Faraday resolves it. | ![](../../.github/badges/coverage-faraday.svg) |
| [`fetch`](../../packages/client/web) | Global `fetch` call sites. | ![](../../.github/badges/coverage-web.svg) |
| [`go-http`](../../packages/client/go-http) | net/http call sites (Go): `Get`, `Head`, `Post` and `PostForm` on the package or on an `*http.Client`, and a request built with `NewRequest` or `NewRequestWithContext`, read where a client's `Do` sends it. | ![](../../.github/badges/coverage-go-http.svg) |
| [`hey-api`](../../packages/client/hey-api) | The SDK functions `@hey-api/openapi-ts` generates, each a client of the operation whose path it states. | ![](../../.github/badges/coverage-hey-api.svg) |
| [`httpx`](../../packages/client/httpx) | httpx call sites (Python): the verb functions, `httpx.request`, and a `Client` or `AsyncClient` held in an assignment or opened with `with`. | ![](../../.github/badges/coverage-httpx.svg) |
| [`net-http`](../../packages/client/net-http) | Net::HTTP call sites (Ruby): the module methods that send on their own, given a URL or a host and a path, and a request object built with `Net::HTTP::Get` and its siblings, with the URL read through `URI`. | ![](../../.github/badges/coverage-net-http.svg) |
| [`openapi-fetch`](../../packages/client/openapi-fetch) | openapi-fetch call sites: `client.GET(path)` and the other verb methods on a client `createClient` made. | ![](../../.github/badges/coverage-openapi-fetch.svg) |
| [`requests`](../../packages/client/requests) | requests call sites (Python): the seven verb functions, `requests.request`, a `Session`, and a `Request` a session's `send` sends, each bound to the method and path the call states. | ![](../../.github/badges/coverage-requests.svg) |
| [`reqwest`](../../packages/client/reqwest) | reqwest call sites (Rust): `get`, `post`, `put`, `patch`, `delete`, `head` and `request` on a `Client`, a blocking one or one with middleware, read where `send` sends the request, and `reqwest::get`. | ![](../../.github/badges/coverage-reqwest.svg) |

<!-- end client -->

## What your code reaches

An effects pack reads the calls inside a unit another pack discovered: a query, a publish, a read of the environment. On its own it comes back empty, so run it alongside the pack that finds the units.

<!-- generated from what each pack declares: effects -->

| Name | What it reads | Coverage |
|---|---|---|
| [`activerecord`](../../packages/framework/activerecord) | ActiveRecord calls (Ruby): a call matches when its method is one ActiveRecord defines as a read or a write and the class behind its receiver reaches `ActiveRecord::Base`, following what each class extends through the project. Statements the project wrote itself are read for the tables they touch, whether they went through `find_by_sql` and `count_by_sql` or through the connection. A write also runs the model's callbacks, and what they reach is recorded on the body that did the write. | ![](../../.github/badges/coverage-activerecord.svg) |
| [`aws-dynamodb`](../../packages/framework/aws-dynamodb) | AWS SDK v3 DynamoDB calls. Each one becomes a storage-access interaction. | ![](../../.github/badges/coverage-aws-dynamodb.svg) |
| [`aws-eventbridge`](../../packages/framework/aws-eventbridge) | AWS EventBridge `PutEvents` producer calls. Each one becomes a message-bus interaction. | ![](../../.github/badges/coverage-aws-eventbridge.svg) |
| [`aws-s3`](../../packages/framework/aws-s3) | AWS SDK v3 S3 object calls. Each one becomes a storage-access interaction. | ![](../../.github/badges/coverage-aws-s3.svg) |
| [`aws-secrets-manager`](../../packages/framework/aws-secrets-manager) | AWS Secrets Manager calls. Each one becomes a storage-access interaction on the secret. | ![](../../.github/badges/coverage-aws-secrets-manager.svg) |
| [`aws-sns`](../../packages/framework/aws-sns) | AWS SDK v3 SNS `Publish` and `PublishBatch` calls. Each one becomes a message-send interaction on the topic. | ![](../../.github/badges/coverage-aws-sns.svg) |
| [`aws-sqs`](../../packages/framework/aws-sqs) | AWS SDK v3 SQS producer calls. Each one becomes a message-send interaction. | ![](../../.github/badges/coverage-aws-sqs.svg) |
| [`aws-ssm`](../../packages/framework/aws-ssm) | AWS SSM Parameter Store calls. Each one becomes a storage-access interaction on the parameter. | ![](../../.github/badges/coverage-aws-ssm.svg) |
| [`bigquery`](../../packages/framework/bigquery) | BigQuery queries and table calls. Each one becomes a storage-access interaction scoped to its dataset. | ![](../../.github/badges/coverage-bigquery.svg) |
| [`bigquery-python`](../../packages/framework/bigquery-python) | BigQuery calls (Python). The statement a client or an Airflow hook is handed is read for the tables it touches. Calls such as `get_table` and `insert_rows` take a table name instead of SQL, and that name is read too. | ![](../../.github/badges/coverage-bigquery-python.svg) |
| [`bigquery-ruby`](../../packages/framework/bigquery-ruby) | google-cloud-bigquery calls (Ruby): a call matches when its receiver follows back to a client the gem handed out, and the statement it was given is parsed for the tables it touches. | ![](../../.github/badges/coverage-bigquery-ruby.svg) |
| [`database-sql`](../../packages/framework/database-sql) | database/sql calls (Go): `Query`, `QueryRow`, `Exec` and `Prepare`, with or without a context, on a database, a transaction, a connection or a prepared statement. The statement is parsed for the tables it touches. | ![](../../.github/badges/coverage-database-sql.svg) |
| [`drizzle`](../../packages/framework/drizzle) | Drizzle ORM query-builder and relational-query calls. Each one becomes a storage-access interaction on the SQL table it touches. | ![](../../.github/badges/coverage-drizzle.svg) |
| [`gcs`](../../packages/framework/gcs) | Google Cloud Storage calls. Each one becomes a storage-access interaction. | ![](../../.github/badges/coverage-gcs.svg) |
| [`mongoose`](../../packages/framework/mongoose) | Mongoose model calls. Each one becomes a storage-access interaction on the collection that the model's `.model(...)` call declares. | ![](../../.github/badges/coverage-mongoose.svg) |
| [`node`](../../packages/runtime/node) | Node.js runtime primitives, scheduling and the `process` surface, each recorded as an interaction effect. A `process.env.X` or `import.meta.env.X` read, or a key of a schema parsed against either, becomes a config-read interaction. A module-loading global becomes a metadata-read interaction. A `console` call or a write to `process.stdout` or `process.stderr` becomes a stream-write interaction on the stream it goes to. | ![](../../.github/badges/coverage-runtime-node.svg) |
| [`pg`](../../packages/framework/pg) | node-postgres queries. Each one becomes a storage-access interaction on the tables its statement touches. | ![](../../.github/badges/coverage-pg.svg) |
| [`pg-ruby`](../../packages/framework/pg-ruby) | pg gem calls (Ruby): a call matches when its receiver follows back to a connection the gem handed out, and the statement it was given is parsed for the tables it touches. | ![](../../.github/badges/coverage-pg-ruby.svg) |
| [`prisma`](../../packages/framework/prisma) | Prisma client calls. Each read and each write becomes a storage-access interaction. | ![](../../.github/badges/coverage-prisma.svg) |
| [`redis`](../../packages/framework/redis) | Redis, Valkey and node-redis commands. Each one becomes a storage-access interaction. | ![](../../.github/badges/coverage-redis.svg) |
| [`sqlalchemy`](../../packages/framework/sqlalchemy) | SQLAlchemy calls (Python). The pack declares which types a query returns and which methods write. The adapter matches a call chain by following a project's own base class to the method behind the call, and reads that method's declared return type. | ![](../../.github/badges/coverage-sqlalchemy.svg) |
| [`sqlmodel`](../../packages/framework/sqlmodel) | SQLModel calls (Python). The pack declares which types a query returns and which methods write, under the modules SQLModel exports them from. It also includes the SQLAlchemy patterns, since a SQLModel project reaches those too. | ![](../../.github/badges/coverage-sqlmodel.svg) |
| [`typeorm`](../../packages/framework/typeorm) | TypeORM repositories that NestJS injects with `@InjectRepository`. Each read and write becomes a storage-access interaction on the entity's table, and a `query` on an injected data source or entity manager is read as SQL. | ![](../../.github/badges/coverage-typeorm.svg) |
| [`zustand`](../../packages/framework/zustand) | zustand stores: `setState` writes and `getState` reads against the store as a client-side container. | ![](../../.github/badges/coverage-zustand.svg) |

<!-- end effects -->

## Contract sources

These are not packs. A contract source reads something the project already declares and writes the same summaries the extractor writes, and you reach it through `suss contract --from <name>`. [Contract sources](/packs/contract-sources) shows a command and its output for each one.

| Reader | `--from` | What it reads | Coverage |
|---|---|---|---|
| [`@suss/contract-openapi`](../../packages/contract/openapi) | `openapi` | An OpenAPI 3.x document, JSON or YAML. | ![](../../.github/badges/coverage-contract-openapi.svg) |
| [`@suss/contract-graphql`](../../packages/contract/graphql) | `graphql`, `graphql-documents` | A GraphQL SDL file becomes one resolver-kind summary per Query, Mutation and Subscription field. Committed `.graphql` and `.gql` operation documents become one client-kind summary per operation, with fragment spreads inlined, so a repo that keeps its queries in files pairs against its resolvers without any call site being traced. | ![](../../.github/badges/coverage-contract-graphql.svg) |
| [`@suss/contract-cloudformation`](../../packages/contract/cloudformation) | `cloudformation` | CloudFormation and SAM templates. It delegates to the OpenAPI and API Gateway readers, and handles SQS event-source mappings and a function's `Environment` itself. | ![](../../.github/badges/coverage-contract-cloudformation.svg) |
| [`@suss/contract-serverless`](../../packages/contract/serverless) | `serverless` | A Serverless Framework service file. The reader rewrites the functions block in SAM's form and passes it to the CloudFormation reader, so a route, a queue consumer or an environment contract comes out the same whichever manifest language declared it. `${self:}` resolves against the document, and a deploy-time reference keeps its token. | ![](../../.github/badges/coverage-contract-serverless.svg) |
| [`@suss/contract-terraform`](../../packages/contract/terraform) | `terraform` | A `.tf` file or the directory a module lives in. The AWS and Google Cloud provider vocabularies both load. | ![](../../.github/badges/coverage-contract-terraform.svg) |
| [`@suss/contract-wrangler`](../../packages/contract/wrangler) | `wrangler` | A Cloudflare Worker's `wrangler.toml` or `wrangler.jsonc`. The Worker comes out as a deployable with its configuration, values included, so a store addressed through a variable resolves. The reader also writes a summary for each KV namespace, R2 bucket, D1 database and Queues channel the Worker is bound to. | ![](../../.github/badges/coverage-contract-wrangler.svg) |
| [`@suss/contract-appsync`](../../packages/contract/appsync) | `appsync` | An AppSync GraphQL schema and its resolver mapping templates. | ![](../../.github/badges/coverage-contract-appsync.svg) |
| [`@suss/contract-prisma`](../../packages/contract/prisma) | `prisma` | A `schema.prisma` file, one storage provider summary per model. | ![](../../.github/badges/coverage-contract-prisma.svg) |
| [`@suss/contract-storybook`](../../packages/contract/storybook) | `storybook` | Storybook CSF3 stories, one component contract summary per story. | ![](../../.github/badges/coverage-contract-storybook.svg) |
| [`@suss/contract-aws-apigateway`](../../packages/contract/aws-apigateway) | (through the readers above) | API Gateway resource semantics for REST and HTTP APIs, including the transitions the platform injects. The CloudFormation, Serverless and Terraform readers all delegate to it. | ![](../../.github/badges/coverage-contract-aws-apigateway.svg) |
| [`@suss/contract-intent`](../../packages/contract/intent) | (through `check --intent`) | Team-authored intent specs, `*.intent` and `*.prd`. | ![](../../.github/badges/coverage-contract-intent.svg) |

## Asking for a pack

If the framework you use is not in a table above, [open an issue](https://github.com/nimbuscloud-ai/suss/issues/new) with the library, a link to its docs, and ten or fifteen lines of code showing how your project registers a handler and returns a response. A pack is written from that material, and a snippet from a project that uses the library settles questions the library's own docs leave open.

You do not have to wait for one. A pack is a data object of about a hundred lines that can live in a package of your own, and `-f @your-scope/your-pack` loads it with nothing else to configure. [Write a pack](/packs/write-a-pack) goes through building one from start to finish.

If a pack exists and comes back with nothing, that is a different problem: [Troubleshooting](/guides/fix-an-empty-run).

## Everything else in the box

`@suss/cli` also installs the IR the summaries are written in, the language adapters, the checker, and the shared code the packs run on.

![combined](../../.github/badges/coverage.svg)

| Package | What it is | Coverage |
|---------|-------------|----------|
| [`@suss/ir-core`](../../packages/ir-core) | Shared IR primitives, type shapes, boundary bindings + constructors, source locations, confidence. Base for `behavioral-ir` and `intent-ir`. | ![](../../.github/badges/coverage-ir-core.svg) |
| [`@suss/behavioral-ir`](../../packages/behavioral-ir) | zod schemas, types, parsers, and generated [JSON Schema](../../packages/behavioral-ir/schema/behavioral-summary.schema.json). Install this to consume summaries. | ![](../../.github/badges/coverage-ir.svg) |
| [`@suss/intent-ir`](../../packages/intent-ir) | Team-authored intent: system intent (what a boundary should do) + PRD outcome intent, paired against derived summaries. | ![](../../.github/badges/coverage-intent-ir.svg) |
| [`@suss/datalog`](../../packages/datalog) | Small semi-naive Datalog evaluator with stratified negation; the rules engine behind derived program facts. | ![](../../.github/badges/coverage-datalog.svg) |
| [`@suss/resolution`](../../packages/resolution) | Datalog rules for following a value back to the function it resolves to: a factory's argument, a re-exported wrapper, a closure three levels down. Language-neutral, so an adapter supplies facts and inherits the rules. | ![](../../.github/badges/coverage-resolution.svg) |
| [`@suss/values`](../../packages/values) | Bounded evaluator over an abstract value domain: strings as pieces with named holes, sequences, records. An adapter supplies a lowering of its AST and a row table for its operators and library methods, and readers ask what an expression is worth instead of matching one spelling at a time. | ![](../../.github/badges/coverage-values.svg) |
| [`@suss/extractor`](../../packages/extractor) | Assembly engine. It converts raw extracted structure into `BehavioralSummary`. | ![](../../.github/badges/coverage-extractor.svg) |
| [`@suss/recognize`](../../packages/recognize) | Write a pack as data: a chain of named links, compiled to the recognizer hooks, run by any adapter that implements the executor ops. | ![](../../.github/badges/coverage-recognize.svg) |
| [`@suss/packs`](../../packages/packs) | Every pack, one subpath each, so `@suss/packs/express` reaches the Express pack. The CLI resolves `-f` names to these on its own. | tested through each pack |
| [`@suss/adapter-typescript`](../../packages/adapter/typescript) | TypeScript language adapter via ts-morph. | ![](../../.github/badges/coverage-typescript.svg) |
| [`@suss/adapter-python`](../../packages/adapter/python) | Python language adapter: tree-sitter (WASM) parsing, a lexical binder, repo-scoped module resolution. v0, no path-engine work yet. | ![](../../.github/badges/coverage-python.svg) |
| [`@suss/adapter-ruby`](../../packages/adapter/ruby) | Ruby language adapter: tree-sitter (WASM) parsing, a lexical binder over class/module nesting, Rails' constant-to-path convention for `mutation:` / `resolver:` wiring and controller discovery. v0, graphql-ruby and rails, no path-engine work yet. | ![](../../.github/badges/coverage-ruby.svg) |
| [`@suss/adapter-go`](../../packages/adapter/go) | Go language adapter: tree-sitter (WASM) parsing, and a project's modules, packages, test files and import targets from `go.mod` and `go.work`. It writes a summary for each route, each function that sends a request, what the program runs as it starts, and every function those reach. | ![](../../.github/badges/coverage-go.svg) |
| [`@suss/adapter-rust`](../../packages/adapter/rust) | Rust language adapter: tree-sitter (WASM) parsing, and a project's Cargo packages, crates, module trees and `use` targets from `Cargo.toml` and `Cargo.lock`. The CLI does not call it yet; routes and clients come in later releases. | ![](../../.github/badges/coverage-rust.svg) |
| [`@suss/checker`](../../packages/checker) | Pairwise cross-boundary checker (behavioral). | ![](../../.github/badges/coverage-checker.svg) |
| [`@suss/checker-intent`](../../packages/checker-intent) | Pairs team-authored intent against derived code; emits `IntentFinding` coverage. | ![](../../.github/badges/coverage-checker-intent.svg) |
| [`@suss/cli`](../../packages/cli) | CLI wrapper. | ![](../../.github/badges/coverage-cli.svg) |
| [`@suss/mcp`](../../packages/mcp) | An MCP server over the CLI, so a coding agent can ask about a boundary while it works. It keeps its summaries current as files change. | ![](../../.github/badges/coverage-mcp.svg) |
| [`@suss/sql`](../../packages/sql) | Reads what a SQL statement touches, for packs that find a raw query. | ![](../../.github/badges/coverage-sql.svg) |
| [`@suss/manifest-aws`](../../packages/manifest/aws) | Parses CloudFormation and SAM templates into a shared facts layer that the contract readers and the manifest-driven framework packs both read. | ![](../../.github/badges/coverage-manifest-aws.svg) |
| [`@suss/terraform-aws`](../../packages/terraform/aws) | What AWS's Terraform provider declares, as data for that reader. | ![](../../.github/badges/coverage-terraform-aws.svg) |
| [`@suss/terraform-gcp`](../../packages/terraform/gcp) | What Google Cloud's Terraform provider declares, as data for that reader. | ![](../../.github/badges/coverage-terraform-gcp.svg) |
