---
title: What suss reads
description: Every language, framework, client, database, queue, cloud service, deploy file, spec, test runner and tool a team might ask about, and whether suss reads it today.
pageClass: coverage-page
aside: false
---

# What suss reads

Look up a language, framework, library, cloud service or tool to see whether suss reads it today.

- **Reads it**: a pack or a reader covers it the way projects usually use it.
- **Reads part of it**: the row says which part is left out.
- **Works with it**: an agent, editor or CI system suss runs beside.
- **Not yet**: nothing in suss reads it. A call into it is listed as a call suss could not follow, and `suss init` tells you when your project depends on one of the common ones.

<TableFilter label="Filter by name, language or status" />

<!-- generated: coverage tables -->

## Languages and runtimes

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [C# and .NET](/reference/compatibility#languages) | C# | Not yet | There is no adapter for C#. ASP.NET isn't read either. |  |
| [Go](/reference/compatibility#languages) | Go | Reads it | Go source through tree-sitter, without needing the Go toolchain. Test files are left out. |  |
| [Java and Kotlin](/reference/compatibility#languages) | Java, Kotlin | Not yet | There is no adapter for Java or Kotlin. Spring Boot isn't read either. |  |
| [JavaScript](/reference/compatibility#languages) | JavaScript | Reads it | JavaScript files, through the same reader as TypeScript, when `allowJs` is set in the tsconfig or there is no tsconfig. |  |
| [Node.js runtime](https://github.com/nimbuscloud-ai/suss/tree/main/packages/runtime/node) | TypeScript, JavaScript | Reads it | Node.js runtime primitives, scheduling and the `process` surface, each recorded as an interaction effect. A `process.env.X` or `import.meta.env.X` read, or a key of a schema parsed against either, becomes a config-read interaction. A module-loading global becomes a metadata-read interaction. A `console` call or a write to `process.stdout` or `process.stderr` becomes a stream-write interaction on the stream it goes to. | `node` |
| [PHP](/reference/compatibility#languages) | PHP | Not yet | There is no adapter for PHP. Laravel isn't read either. |  |
| [Python](/guides/python-and-ruby) | Python | Reads it | Python source through tree-sitter, without needing an interpreter or virtualenv. |  |
| [Ruby](/guides/python-and-ruby) | Ruby | Reads it | Ruby source through tree-sitter, without needing an interpreter or bundle. |  |
| [Rust](/reference/compatibility#languages) | Rust | Reads it | Rust source through tree-sitter, without needing the Rust toolchain. Test, bench and example crates are left out. |  |
| [TypeScript](/reference/compatibility#languages) | TypeScript | Reads it | Every file your `tsconfig.json` covers, with the module resolution and `paths` your compiler uses, or the whole directory when there is no tsconfig. |  |
| [Workspace packages](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/package-exports) | TypeScript, JavaScript | Reads it | The boundary between packages in one workspace: public exports on the provider side, and imports of them on the consumer side. The pack reads the workspace manifest, so you don't have to list the packages for each project. | `package-exports` |

## Server frameworks

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [Apollo Server](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/apollo) | TypeScript, JavaScript | Reads part of it | Apollo Server resolvers (code-first). A schema-first server's resolvers are not found this way; read its schema with `suss contract --from graphql`. | `apollo` |
| [axum](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/axum) | Rust | Reads it | Routes registered on an axum `Router` (Rust), through `nest` and `merge`. The status comes from what the handler returns, through the project's own `IntoResponse` and `From` impls, and from what `Path`, `Query`, `Json` and `Form` send when the request doesn't match. | `axum` |
| [Bottle](/packs/catalog#asking-for-a-pack) | Python | Not yet | There is no pack for Bottle routes. |  |
| [chi](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/chi) | Go | Reads it | chi routes on `chi.NewRouter()` (Go, v1 and v5), `Route` / `Group` / `With` / `Use` scopes, `Mount` sub-routers, and responses sent through `http.ResponseWriter` or `github.com/go-chi/render`. | `chi` |
| [Connect-ES](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/connect) | TypeScript | Not yet | Connect services and clients written with Connect-ES. The pack has no patterns yet, so it doesn't read anything. |  |
| [Django](/packs/catalog#asking-for-a-pack) | Python | Not yet | There is no pack for Django views or URL routing. |  |
| [Django REST framework](/packs/catalog#asking-for-a-pack) | Python | Not yet | There is no pack for its views, viewsets or routers. |  |
| [Echo](/packs/catalog#asking-for-a-pack) | Go | Not yet | There is no pack for Echo routes. |  |
| [Express](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/express) | TypeScript, JavaScript | Reads it | Express handlers. | `express` |
| [FastAPI](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/fastapi) | Python | Reads it | FastAPI routes (Python). The verb comes from the decorator's attribute name, or from the `methods` an `api_route` decorator lists. `APIRouter` prefixes are composed through every `include_router` mount on the way from the app, and `response_model` and `status_code` are taken as the declared contract. | `fastapi` |
| [Fastify](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/fastify) | TypeScript, JavaScript | Reads it | Fastify handlers. | `fastify` |
| [Fiber](/packs/catalog#asking-for-a-pack) | Go | Not yet | There is no pack for Fiber routes. |  |
| [Flask](/packs/catalog#asking-for-a-pack) | Python | Not yet | Plain `@app.route` routes are not read. Routes declared through flask-restx are. |  |
| [flask-restx](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/flask-restx) | Python | Reads it | flask-restx `Resource` routes (Python), including a project's own wrapper module that re-exports the route decorator. A route is served under its blueprint's `url_prefix`, its `Api`'s `prefix` and its namespace's `path`, or its namespace's name when that states no path. | `flask-restx` |
| [Gin](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/gin) | Go | Reads it | Gin routes on `gin.Default()` and `gin.New()` (Go), groups, `Use` and per-route middleware, and responses sent through `*gin.Context`. | `gin` |
| [gorilla/mux](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/gorilla-mux) | Go | Reads it | gorilla/mux routes on `mux.NewRouter()` (Go, v1.7 and v1.8), chained `Methods` / `Path` / `PathPrefix` / `Subrouter` builders, `Use` middleware, narrowing matchers (`Queries`, `Host`, `Schemes`, `Headers`), and responses sent through `http.ResponseWriter`. | `gorilla-mux` |
| [Grape](/packs/catalog#asking-for-a-pack) | Ruby | Not yet | There is no pack for Grape APIs. |  |
| [graphql-ruby](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/graphql-ruby) | Ruby | Reads it | graphql-ruby class-based field DSL (Ruby). The pack follows `mutation:` and `resolver:` wiring to the referenced class, wherever the run declares it, and reads its arguments, its payload, its `resolve` method and the `ready?` and `authorized?` hooks that run first. It follows `resolver_method:` to the type's own method. Each path through that method records what the field returns, from its declared type with null where the schema allows it and the object type's fields, and the errors it raises or returns. It also records the model a resolver reads through `dataloader`, when a storage pack in the run recognizes that model. | `graphql-ruby` |
| [gRPC `.proto` files](/packs/catalog#asking-for-a-pack) | TypeScript, Python, Ruby | Not yet | There is no reader for a `.proto` file as a contract yet. |  |
| [gRPC with @grpc/grpc-js](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/grpc-js) | TypeScript | Not yet | gRPC services and clients written with @grpc/grpc-js. The pack has no patterns yet, so it doesn't read anything. |  |
| [gRPC with grpcio](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/grpcio) | Python | Not yet | gRPC services and clients written with grpcio (Python). The pack has no patterns yet, so it doesn't read anything. |  |
| [gRPC with the grpc gem](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/grpc-ruby) | Ruby | Not yet | gRPC services and clients written with the grpc gem (Ruby). The pack has no patterns yet, so it doesn't read anything. |  |
| [hapi](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for hapi routes. |  |
| [Hono](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/hono) | TypeScript, JavaScript | Reads it | Hono handlers, including the `c.json(body, status)` argument order. | `hono` |
| [Koa](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for Koa routes or middleware. |  |
| [NestJS](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/nestjs-rest) | TypeScript, JavaScript | Reads it | NestJS REST controllers. | `nestjs-rest` |
| [NestJS GraphQL](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/nestjs-graphql) | TypeScript, JavaScript | Reads it | NestJS GraphQL resolvers. | `nestjs-graphql` |
| [net/http ServeMux](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/go-net-http) | Go | Reads it | Routes registered on net/http's `ServeMux` (Go), with the method and wildcards of Go 1.22 patterns. The status is the first `WriteHeader` on the path, or 200, and `http.Error`, `http.NotFound` and `http.Redirect` send their own. | `go-net-http` |
| [Next.js](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/nextjs) | TypeScript, JavaScript | Reads it | Next.js route handlers, pages and server actions. The route comes from where the file is on disk, and a `"use server"` function becomes an action unit. | `nextjs` |
| [Quart](/packs/catalog#asking-for-a-pack) | Python | Not yet | There is no pack for Quart routes. |  |
| [Rails](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/rails) | Ruby | Reads it | Rails controller actions (Ruby), bound to the method and path `config/routes.rb` gives each one. An action the routes file does not reach is still discovered, without a boundary. The YAML files under `config/` that Rails renders through ERB at boot are read as code that runs when the app loads. | `rails` |
| [Sinatra](/packs/catalog#asking-for-a-pack) | Ruby | Not yet | There is no pack for Sinatra routes. |  |
| [tRPC](/packs/catalog#asking-for-a-pack) | TypeScript | Not yet | There is no pack for tRPC routers or the client calls to them. |  |
| [ts-rest](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/ts-rest) | TypeScript, JavaScript | Reads it | ts-rest handlers and clients, and the contract both sides are built from. | `ts-rest` |

## HTTP and GraphQL clients

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [aiohttp](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/aiohttp) | Python | Reads it | aiohttp call sites (Python): the request methods on a `ClientSession`, opened with `async with` or held in an assignment. | `aiohttp` |
| [Angular HttpClient](/packs/catalog#asking-for-a-pack) | TypeScript | Not yet | There is no pack for calls through Angular's HttpClient. |  |
| [Apollo Client](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/apollo) | TypeScript, JavaScript | Reads it | `@apollo/client` hooks and imperative `client.query` calls. | `apollo-client` |
| [axios](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/axios) | TypeScript, JavaScript | Reads it | axios call sites, including calls on a client that `axios.create` made. | `axios` |
| [Clients generated by @hey-api/openapi-ts](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/hey-api) | TypeScript | Reads it | The SDK functions `@hey-api/openapi-ts` generates, each a client of the operation whose path it states. | `hey-api` |
| [Faraday](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/faraday) | Ruby | Reads it | Faraday call sites (Ruby): a request method on the module itself or on a connection `Faraday.new` built, with the call's path resolved against that connection's own URL the way Faraday resolves it. | `faraday` |
| [fetch](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/web) | TypeScript, JavaScript | Reads it | Global `fetch` call sites. | `fetch` |
| [GraphQL Code Generator client preset](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/apollo) | TypeScript | Reads it | A generated `TypedDocumentNode` passed to an Apollo Client hook or `client.query` is read as the operation it contains. | `apollo-client` |
| [graphql-request](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for graphql-request calls. |  |
| [httpx](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/httpx) | Python | Reads it | httpx call sites (Python): the verb functions, `httpx.request`, and a `Client` or `AsyncClient` held in an assignment or opened with `with`. | `httpx` |
| [Net::HTTP](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/net-http) | Ruby | Reads it | Net::HTTP call sites (Ruby): the module methods that send on their own, given a URL or a host and a path, and a request object built with `Net::HTTP::Get` and its siblings, with the URL read through `URI`. | `net-http` |
| [net/http client](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/go-http) | Go | Reads it | net/http call sites (Go): `Get`, `Head`, `Post` and `PostForm` on the package or on an `*http.Client`, and a request built with `NewRequest` or `NewRequestWithContext`, read where a client's `Do` sends it. | `go-http` |
| [openapi-fetch](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/openapi-fetch) | TypeScript, JavaScript | Reads it | openapi-fetch call sites: `client.GET(path)` and the other verb methods on a client `createClient` made. | `openapi-fetch` |
| [orval](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/axios) | TypeScript | Reads it | orval writes each operation as a call to axios or fetch, and the `axios` and `fetch` packs read those calls. | `axios` |
| [Other generated OpenAPI clients](/packs/catalog#asking-for-a-pack) | TypeScript, Python, Ruby | Not yet | There is no pack for the clients openapi-generator or oazapfts write. |  |
| [Relay](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for Relay queries or fragments. |  |
| [requests](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/requests) | Python | Reads it | requests call sites (Python): the seven verb functions, `requests.request`, a `Session`, and a `Request` a session's `send` sends, each bound to the method and path the call states. | `requests` |
| [reqwest](https://github.com/nimbuscloud-ai/suss/tree/main/packages/client/reqwest) | Rust | Reads it | reqwest call sites (Rust): `get`, `post`, `put`, `patch`, `delete`, `head` and `request` on a `Client`, a blocking one or one with middleware, read where `send` sends the request, and `reqwest::get`. | `reqwest` |
| [urql](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for urql hooks or client calls. |  |

## Databases and ORMs

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [ActiveRecord](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/activerecord) | Ruby | Reads it | ActiveRecord calls (Ruby): a call matches when its method is one ActiveRecord defines as a read or a write and the class behind its receiver reaches `ActiveRecord::Base`, following what each class extends through the project. Statements the project wrote itself are read for the tables they touch, whether they went through `find_by_sql` and `count_by_sql` or through the connection. A write also runs the model's callbacks, and what they reach is recorded on the body that did the write. | `activerecord` |
| [database/sql](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/database-sql) | Go | Reads it | database/sql calls (Go): `Query`, `QueryRow`, `Exec` and `Prepare`, with or without a context, on a database, a transaction, a connection or a prepared statement. The statement is parsed for the tables it touches. | `database-sql` |
| [Django ORM](/packs/catalog#asking-for-a-pack) | Python | Not yet | There is no pack for Django models or querysets. |  |
| [Drizzle ORM](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/drizzle) | TypeScript, JavaScript | Reads it | Drizzle ORM query-builder and relational-query calls. Each one becomes a storage-access interaction on the SQL table it touches. | `drizzle` |
| [Firebase and Firestore](/packs/contract-sources#terraform) | TypeScript, JavaScript | Reads part of it | A Firestore database a Terraform file declares, through `suss contract --from terraform`. There is no pack for Firebase or Firestore calls. |  |
| [GORM](/packs/catalog#asking-for-a-pack) | Go | Not yet | There is no pack for GORM models or queries. |  |
| [Knex and Kysely](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for either query builder. |  |
| [MikroORM](/packs/catalog#asking-for-a-pack) | TypeScript | Not yet | There is no pack for MikroORM entities or repositories. |  |
| [MongoDB Node.js driver](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for the `mongodb` driver. Mongoose models are read. |  |
| [Mongoose](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/mongoose) | TypeScript, JavaScript | Reads it | Mongoose model calls. Each one becomes a storage-access interaction on the collection that the model's `.model(...)` call declares. | `mongoose` |
| [mysql2](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for mysql2 queries. |  |
| [node-postgres](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/pg) | TypeScript, JavaScript | Reads it | node-postgres queries. Each one becomes a storage-access interaction on the tables its statement touches. | `pg` |
| [pg](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/pg-ruby) | Ruby | Reads it | pg gem calls (Ruby): a call matches when its receiver follows back to a connection the gem handed out, and the statement it was given is parsed for the tables it touches. | `pg-ruby` |
| [Prisma Client](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/prisma) | TypeScript, JavaScript | Reads it | Prisma client calls. Each read and each write becomes a storage-access interaction. | `prisma` |
| [Redis and Valkey](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/redis) | TypeScript, JavaScript | Reads it | Redis, Valkey and node-redis commands. Each one becomes a storage-access interaction. | `redis` |
| [Sequelize](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for Sequelize models or queries. |  |
| [SQLAlchemy](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/sqlalchemy) | Python | Reads it | SQLAlchemy calls (Python). The pack declares which types a query returns and which methods write. The adapter matches a call chain by following a project's own base class to the method behind the call, and reads that method's declared return type. | `sqlalchemy` |
| [SQLModel](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/sqlmodel) | Python | Reads it | SQLModel calls (Python). The pack declares which types a query returns and which methods write, under the modules SQLModel exports them from. It also includes the SQLAlchemy patterns, since a SQLModel project reaches those too. | `sqlmodel` |
| [sqlx](/packs/catalog#asking-for-a-pack) | Go | Not yet | There is no pack for sqlx queries. Calls through `database/sql` are read. |  |
| [Supabase](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for `supabase-js` calls. |  |
| [TypeORM](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/typeorm) | TypeScript, JavaScript | Reads part of it | TypeORM repositories that NestJS injects with `@InjectRepository`. Each read and write becomes a storage-access interaction on the entity's table, and a `query` on an injected data source or entity manager is read as SQL. | `typeorm` |

## Queues and background jobs

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [ActiveJob and ActionMailer](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/activejob) | Ruby | Reads it | ActiveJob jobs and ActionMailer messages (Ruby): each job's perform and each mailer method is a consumer of an activejob channel, and perform_later or deliver_later a send to it. | `activejob` |
| [Amazon Kinesis](/packs/contract-sources#terraform) | TypeScript, Python, Ruby | Reads part of it | Kinesis streams and Firehose delivery streams a Terraform file declares. There is no pack for Kinesis producer calls, and a Lambda function's Kinesis trigger is not wired. |  |
| [Apache Kafka](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/nestjs-microservices) | TypeScript | Reads part of it | NestJS `@EventPattern` and `@MessagePattern` handlers and the messages a NestJS client sends, when the pack's transport is set to Kafka. kafkajs producers and consumers are not read. | `nestjs-microservices` |
| [BullMQ](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/bullmq) | TypeScript, JavaScript | Reads it | BullMQ workers and queues: each worker's processor is a consumer on its queue, and each add to a queue is a message send on it. | `bullmq` |
| [Celery](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/celery) | Python | Reads it | Celery tasks (Python). A function under `@app.task` or `@shared_task` is the consumer of its task, and `.delay`, `.apply_async` and `send_task` are sends to it, so a route that enqueues a task reaches what the task does. | `celery` |
| [Google Cloud Pub/Sub](/packs/contract-sources#terraform) | TypeScript, Python | Reads part of it | Topics and subscriptions a Terraform file declares, through `suss contract --from terraform`. Client publish and subscribe calls are not read. |  |
| [NATS](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/nestjs-microservices) | TypeScript | Reads part of it | NestJS `@EventPattern` and `@MessagePattern` handlers and the messages a NestJS client sends, since NATS is the pack's default transport. The `nats` client is not read. | `nestjs-microservices` |
| [NestJS microservices](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/nestjs-microservices) | TypeScript, JavaScript | Reads part of it | NestJS microservices: each `@EventPattern` and `@MessagePattern` handler is a consumer on the channel its decorator states, and each `emit` and `send` on a client is a message send on the channel it's called with. An object pattern such as `@MessagePattern({ cmd: "sum" })` doesn't get a channel, `@Payload("field")` doesn't narrow the input, and a reply is not paired with the caller waiting for it. | `nestjs-microservices` |
| [RabbitMQ](/packs/catalog#asking-for-a-pack) | TypeScript, Python, Ruby | Not yet | There is no pack for amqplib, pika or bunny calls. |  |
| [Sidekiq](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/sidekiq) | Ruby | Reads it | Sidekiq jobs (Ruby): each job's perform is a consumer of a sidekiq channel, and perform_async, perform_in or perform_at a send to it. | `sidekiq` |

## Clouds and managed services

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [Amazon API Gateway](/packs/contract-sources#cloudformation) | YAML, JSON, HCL | Reads it | REST and HTTP API routes from a template, a Serverless file or Terraform, with the 502 and 504 API Gateway sends on its own. | `--from cloudformation` |
| [Amazon DynamoDB](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-dynamodb) | TypeScript, JavaScript | Reads it | AWS SDK v3 DynamoDB calls. Each one becomes a storage-access interaction. | `aws-dynamodb` |
| [Amazon EventBridge](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-eventbridge) | TypeScript, JavaScript | Reads part of it | AWS EventBridge `PutEvents` producer calls. Each one becomes a message-bus interaction. A rule's targets come from the template the `cloudformation` or `serverless` reader reads. | `aws-eventbridge` |
| [Amazon S3](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-s3) | TypeScript, JavaScript | Reads part of it | AWS SDK v3 S3 object calls. Each one becomes a storage-access interaction. | `aws-s3` |
| [Amazon SNS](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-sns) | TypeScript, JavaScript | Reads part of it | AWS SDK v3 SNS `Publish` and `PublishBatch` calls. Each one becomes a message-send interaction on the topic. | `aws-sns` |
| [Amazon SQS](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-sqs) | TypeScript, JavaScript | Reads it | AWS SDK v3 SQS producer calls. Each one becomes a message-send interaction. The consumers are Lambda functions the template wires to the queue, which the `aws-lambda` packs read. | `aws-sqs` |
| [AWS AppSync](/packs/contract-sources#appsync) | YAML, JSON | Reads it | An AppSync API's schema and the resolver behind each field, from its template. | `--from appsync` |
| [AWS Lambda](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-lambda) | Python | Reads part of it | AWS Lambda handlers written in Python, found from the Handler a SAM template or serverless.yml gives each function. Kinesis and DynamoDB stream triggers are not wired, so a function behind one is reached only by name. | `aws-lambda-python` |
| [AWS Lambda](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-lambda) | Ruby | Reads part of it | AWS Lambda handlers written in Ruby, found from the Handler a SAM template or serverless.yml gives each function, including a class method written `file.Module::Class.method`. Kinesis and DynamoDB stream triggers are not wired, so a function behind one is reached only by name. | `aws-lambda-ruby` |
| [AWS Lambda](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-lambda) | TypeScript, JavaScript | Reads part of it | AWS Lambda HTTP handlers, paired with the routes a SAM template or serverless.yml declares. Kinesis and DynamoDB stream triggers are not wired, so a function behind one is reached only by name. | `aws-lambda` |
| [AWS Secrets Manager](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-secrets-manager) | TypeScript, JavaScript | Reads it | AWS Secrets Manager calls. Each one becomes a storage-access interaction on the secret. | `aws-secrets-manager` |
| [AWS Systems Manager Parameter Store](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/aws-ssm) | TypeScript, JavaScript | Reads it | AWS SSM Parameter Store calls. Each one becomes a storage-access interaction on the parameter. | `aws-ssm` |
| [Azure Cosmos DB and Blob Storage](/packs/catalog#asking-for-a-pack) | TypeScript, Python | Not yet | There is no pack for Azure storage calls. |  |
| [Azure Functions](/packs/catalog#asking-for-a-pack) | TypeScript, Python | Not yet | There is no pack for Azure Functions. |  |
| [Azure Service Bus and Event Hubs](/packs/catalog#asking-for-a-pack) | TypeScript, Python | Not yet | There is no pack for Azure messaging calls. |  |
| [Cloudflare Workers](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/cloudflare-workers) | TypeScript, JavaScript | Reads it | A Cloudflare Workers entrypoint: one unit per trigger the default export defines, and the bindings its code reads off the argument they arrive in. | `cloudflare-workers` |
| [Google BigQuery](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/bigquery-python) | Python | Reads it | BigQuery calls (Python). The statement a client or an Airflow hook is handed is read for the tables it touches. Calls such as `get_table` and `insert_rows` take a table name instead of SQL, and that name is read too. | `bigquery-python` |
| [Google BigQuery](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/bigquery-ruby) | Ruby | Reads it | google-cloud-bigquery calls (Ruby): a call matches when its receiver follows back to a client the gem handed out, and the statement it was given is parsed for the tables it touches. | `bigquery-ruby` |
| [Google BigQuery](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/bigquery) | TypeScript, JavaScript | Reads it | BigQuery queries and table calls. Each one becomes a storage-access interaction scoped to its dataset. | `bigquery` |
| [Google Cloud Functions and Cloud Run](/packs/contract-sources#terraform) | TypeScript, Python | Reads part of it | A service, job or function a Terraform file declares, through `suss contract --from terraform`. The code is read as the framework it uses, such as Express or FastAPI, and there is no pack for a Cloud Functions handler by itself. |  |
| [Google Cloud Storage](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/gcs) | TypeScript, JavaScript | Reads it | Google Cloud Storage calls. Each one becomes a storage-access interaction. | `gcs` |
| [Vercel](/packs/catalog#asking-for-a-pack) | TypeScript | Not yet | `vercel.json` and Vercel's own config are not read. A Next.js app deployed there is read through the `nextjs` pack. |  |

## Deploy and infrastructure config

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [AWS CloudFormation and SAM](/packs/contract-sources#cloudformation) | YAML, JSON | Reads it | API Gateway routes, the queues and events wired to each function, tables, and each function's environment. | `--from cloudformation` |
| [Cloudflare wrangler config](/packs/contract-sources#wrangler) | TOML, JSON | Reads it | A Worker's `wrangler.toml` or `wrangler.jsonc`: its variables, and each KV namespace, R2 bucket, D1 database and queue it is bound to. | `--from wrangler` |
| [Docker Compose](/packs/catalog#asking-for-a-pack) | YAML | Not yet | Compose files are not read. |  |
| [Kubernetes and Helm](/packs/catalog#asking-for-a-pack) | YAML | Not yet | Manifests and charts are not read. |  |
| [Pulumi and AWS CDK](/packs/catalog#asking-for-a-pack) | TypeScript, Python | Not yet | Infrastructure written as code is not read. |  |
| [Serverless Framework](/packs/contract-sources#serverless) | YAML | Reads it | The routes, queue consumers and environment each function in `serverless.yml` declares, and its resources block. | `--from serverless` |
| [Terraform AWS provider](/packs/contract-sources#terraform) | HCL | Reads it | Lambda functions, SQS queues, SNS topics, EventBridge buses, Kinesis streams, DynamoDB tables, S3 buckets, ElastiCache clusters, ECS task definitions and CloudWatch alarms in a `.tf` file or module, and API Gateway routes through the API Gateway reader. | `--from terraform` |
| [Terraform Azure provider](/packs/catalog#asking-for-a-pack) | HCL | Not yet | The Terraform reader knows the AWS and Google Cloud providers only. |  |
| [Terraform Google Cloud provider](/packs/contract-sources#terraform) | HCL | Reads it | Cloud Run services and jobs, Cloud Functions, Pub/Sub topics and subscriptions, Cloud Storage buckets, BigQuery datasets and tables, Cloud SQL, Spanner, Bigtable, Firestore and Memorystore instances, and Cloud Monitoring alerts in a `.tf` file or module. | `--from terraform` |

## Specs and contracts

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [AsyncAPI](/packs/catalog#asking-for-a-pack) | YAML, JSON | Not yet | There is no reader for an AsyncAPI document. |  |
| [GraphQL operation documents](/packs/contract-sources#graphql-documents) | GraphQL | Reads it | Each query, mutation and subscription in committed `.graphql` and `.gql` files, with fragment spreads inlined. | `--from graphql-documents` |
| [GraphQL schema (SDL)](/packs/contract-sources#graphql) | GraphQL | Reads it | One resolver for each Query, Mutation and Subscription field, with the type it returns. | `--from graphql` |
| [OpenAPI 3 and Swagger 2.0](/packs/contract-sources#openapi) | YAML, JSON | Reads it | Every operation in the document, with each response it declares and the body's shape. The path of the first server URL goes in front of each path. | `--from openapi` |
| [Pact contracts](/packs/catalog#asking-for-a-pack) | JSON | Not yet | There is no reader for a Pact file. |  |
| [Prisma schema](/packs/contract-sources#prisma) | Prisma | Reads it | One table for each model in `schema.prisma`, with its columns. | `--from prisma` |
| [Storybook](/packs/contract-sources#storybook) | TypeScript, JavaScript | Reads it | One component contract for each CSF3 story. | `--from storybook` |

## Test runners

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [Fabrication](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/fabrication) | Ruby | Reads it | Fabrication builds in tests (Ruby), typed by the class each fabricator builds, so a test's calls on them are followed. | `fabrication` |
| [factory_bot](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/factory-bot) | Ruby | Reads it | factory_bot builds in tests (Ruby), typed by the class each factory builds, so a test's calls on them are followed. | `factory-bot` |
| [Jest](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for Jest tests. Vitest tests are read. |  |
| [Minitest](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/minitest) | Ruby | Reads it | Minitest and Rails test cases (Ruby), named by class and test method, so a PRD scenario can say which test covers it. | `minitest` |
| [Playwright and Cypress](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for end-to-end tests. |  |
| [pytest](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/pytest) | Python | Reads it | pytest tests (Python), named by their node ids, so a PRD scenario can say which test covers it. | `pytest` |
| [RSpec](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/rspec) | Ruby | Reads it | RSpec examples, named by their group titles, so a PRD scenario can say which test covers it. | `rspec` |
| [Vitest](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/vitest) | TypeScript, JavaScript | Reads it | vitest cases, named by their titles, so a PRD scenario can say which test covers it. | `vitest` |

## Frontend frameworks and data libraries

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [Angular](/packs/catalog#asking-for-a-pack) | TypeScript | Not yet | There is no pack for Angular components or services. |  |
| [React](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/react) | TypeScript, JavaScript | Reads it | React function components, event handlers and `useEffect` bodies. | `react` |
| [React Router and Remix](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/react-router) | TypeScript, JavaScript | Reads it | React Router loaders, actions and routes. | `react-router` |
| [Redux Toolkit and RTK Query](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack for Redux stores or RTK Query endpoints. |  |
| [Svelte and SvelteKit components](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | `.svelte` files are not read, and `suss init` lists the folders that have them. Plain `.ts` and `.js` modules are read. |  |
| [SWR](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | There is no pack that links a `useSWR` hook to its fetcher. A fetcher that calls `fetch` or axios is read as a client. |  |
| [TanStack Query](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/react-query) | TypeScript, JavaScript | Reads it | TanStack Query hooks. The pack links a component to the query function that its `useQuery` or `useMutation` call runs. | `react-query` |
| [Vue single-file components](/packs/catalog#asking-for-a-pack) | TypeScript, JavaScript | Not yet | `.vue` files are not read, and `suss init` lists the folders that have them. Plain `.ts` and `.js` modules in a Vue or Nuxt app are read. |  |
| [Zustand](https://github.com/nimbuscloud-ai/suss/tree/main/packages/framework/zustand) | TypeScript, JavaScript | Reads it | zustand stores: `setState` writes and `getState` reads against the store as a client-side container. | `zustand` |

## Coding agents, editors and CI

| Technology | Languages | Status | What suss reads | Read with |
|---|---|---|---|---|
| [Antigravity](/start/use-with-your-agent) | Any | Works with it | Through a project or global plugin that starts the MCP server and loads the suss rules. |  |
| [Claude Code](/guides/supervise-an-agent) | Any | Works with it | The suss plugin starts the MCP server and checks each edit the agent makes against both sides of every boundary it touches. |  |
| [Codex](/start/use-with-your-agent) | Any | Works with it | Through the MCP server, which takes the same questions as `suss ask`. |  |
| [Cursor](/start/use-with-your-agent) | Any | Works with it | Through the MCP server, which takes the same questions as `suss ask`. Links in a `suss map` page can open files in Cursor. |  |
| [GitHub Actions](/guides/ci-integration) | Any | Works with it | The `inspect-diff` action posts what a pull request did to each route and table as a comment, and `suss check` fails the job on an error. |  |
| [JetBrains IDEs](/reference/cli/map) | Any | Not yet | There is no plugin, and `suss map` links open files in VS Code, Cursor or the browser. |  |
| [Other CI systems](/reference/cli/exit-codes) | Any | Works with it | `suss check` runs in any CI that runs Node 20 or later, and its exit codes and `--json` output tell the job what happened. |  |
| [Other MCP clients](/start/use-with-your-agent) | Any | Works with it | `npx @suss/mcp` runs the server for any client that speaks MCP. An agent without MCP can run the CLI with `--json`. |  |
| [VS Code](/reference/cli/map) | Any | Works with it | Links in a `suss map` page open the file at the line in VS Code. |  |

<!-- end: coverage tables -->

## Something missing?

[Asking for a pack](/packs/catalog#asking-for-a-pack) says what to send with a request, and [Write a pack](/packs/write-a-pack) shows how to build one yourself. [Compatibility](/reference/compatibility) covers the layouts and language features suss reads.
