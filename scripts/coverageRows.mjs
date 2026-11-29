/**
 * coverageRows.mjs: what the coverage page needs beyond what the packs
 * declare. A pack gives its languages, its sentence about what it reads
 * and its `-f` name. This file gives the name people look it up by, its
 * group, and whether the pack reads all of the library or part of it.
 *
 * The other rows are technologies suss does not read, or reads through
 * something that is not a pack of its own, and the agents, editors and
 * CI systems it works with. generateCoverage.mjs fails when a pack, a
 * `--from` source, or a library `suss init` reports as unread has no
 * row here.
 */

/** The page's sections, in the order a reader meets them. */
export const GROUPS = [
  { key: "languages", title: "Languages and runtimes" },
  { key: "servers", title: "Server frameworks" },
  { key: "clients", title: "HTTP and GraphQL clients" },
  { key: "databases", title: "Databases and ORMs" },
  { key: "queues", title: "Queues and background jobs" },
  { key: "clouds", title: "Clouds and managed services" },
  { key: "deploy", title: "Deploy and infrastructure config" },
  { key: "specs", title: "Specs and contracts" },
  { key: "tests", title: "Test runners" },
  { key: "frontend", title: "Frontend frameworks and data libraries" },
  { key: "tools", title: "Coding agents, editors and CI" },
];

/**
 * One entry per `-f` pack. `status: "part"` marks a pack that reads part
 * of its library, and `part` adds what is left out when the pack's own
 * sentence does not say. `languages` is set only when the pack lists no
 * dependency to tell its language by.
 */
export const PACK_ROWS = {
  activejob: { technology: "ActiveJob and ActionMailer", group: "queues" },
  activerecord: { technology: "ActiveRecord", group: "databases" },
  aiohttp: { technology: "aiohttp", group: "clients" },
  apollo: {
    technology: "Apollo Server",
    group: "servers",
    status: "part",
    part: "A schema-first server's resolvers are not found this way; read its schema with `suss contract --from graphql`.",
  },
  "apollo-client": { technology: "Apollo Client", group: "clients" },
  "aws-dynamodb": { technology: "Amazon DynamoDB", group: "clouds" },
  "aws-eventbridge": {
    technology: "Amazon EventBridge",
    group: "clouds",
    status: "part",
    part: "A rule's targets come from the template the `cloudformation` or `serverless` reader reads.",
  },
  "aws-lambda": {
    technology: "AWS Lambda",
    group: "clouds",
    status: "part",
    part: "Kinesis and DynamoDB stream triggers are not wired, so a function behind one is reached only by name.",
  },
  "aws-lambda-python": {
    technology: "AWS Lambda",
    group: "clouds",
    languages: "Python",
    status: "part",
    part: "Kinesis and DynamoDB stream triggers are not wired, so a function behind one is reached only by name.",
  },
  "aws-lambda-ruby": {
    technology: "AWS Lambda",
    group: "clouds",
    languages: "Ruby",
    status: "part",
    part: "Kinesis and DynamoDB stream triggers are not wired, so a function behind one is reached only by name.",
  },
  "aws-s3": { technology: "Amazon S3", group: "clouds", status: "part" },
  "aws-secrets-manager": {
    technology: "AWS Secrets Manager",
    group: "clouds",
  },
  "aws-sns": { technology: "Amazon SNS", group: "clouds", status: "part" },
  "aws-sqs": {
    technology: "Amazon SQS",
    group: "clouds",
    part: "The consumers are Lambda functions the template wires to the queue, which the `aws-lambda` packs read.",
  },
  "aws-ssm": {
    technology: "AWS Systems Manager Parameter Store",
    group: "clouds",
  },
  axios: { technology: "axios", group: "clients" },
  bigquery: { technology: "Google BigQuery", group: "clouds" },
  "bigquery-python": { technology: "Google BigQuery", group: "clouds" },
  "bigquery-ruby": { technology: "Google BigQuery", group: "clouds" },
  bullmq: { technology: "BullMQ", group: "queues" },
  celery: { technology: "Celery", group: "queues" },
  "cloudflare-workers": { technology: "Cloudflare Workers", group: "clouds" },
  drizzle: { technology: "Drizzle ORM", group: "databases" },
  express: { technology: "Express", group: "servers" },
  fabrication: {
    technology: "Fabrication",
    group: "tests",
    languages: "Ruby",
  },
  "factory-bot": {
    technology: "factory_bot",
    group: "tests",
    languages: "Ruby",
  },
  faraday: { technology: "Faraday", group: "clients" },
  fastapi: { technology: "FastAPI", group: "servers" },
  fastify: { technology: "Fastify", group: "servers" },
  fetch: { technology: "fetch", group: "clients" },
  "flask-restx": { technology: "flask-restx", group: "servers" },
  gcs: { technology: "Google Cloud Storage", group: "clouds" },
  "graphql-ruby": { technology: "graphql-ruby", group: "servers" },
  hono: { technology: "Hono", group: "servers" },
  httpx: { technology: "httpx", group: "clients" },
  minitest: { technology: "Minitest", group: "tests", languages: "Ruby" },
  mongoose: { technology: "Mongoose", group: "databases" },
  "nestjs-graphql": { technology: "NestJS GraphQL", group: "servers" },
  "nestjs-microservices": {
    technology: "NestJS microservices",
    group: "queues",
    status: "part",
    part: 'An object pattern such as `@MessagePattern({ cmd: "sum" })` gets no channel, `@Payload("field")` does not narrow the input, and a reply is not paired with the caller waiting for it.',
  },
  "nestjs-rest": { technology: "NestJS", group: "servers" },
  "net-http": { technology: "Net::HTTP", group: "clients" },
  nextjs: { technology: "Next.js", group: "servers" },
  node: { technology: "Node.js runtime", group: "languages" },
  "package-exports": {
    technology: "Workspace packages",
    group: "languages",
    languages: "TypeScript, JavaScript",
  },
  pg: { technology: "node-postgres", group: "databases" },
  "pg-ruby": { technology: "pg", group: "databases" },
  prisma: { technology: "Prisma Client", group: "databases" },
  pytest: { technology: "pytest", group: "tests", languages: "Python" },
  rails: { technology: "Rails", group: "servers" },
  react: { technology: "React", group: "frontend" },
  "react-query": { technology: "TanStack Query", group: "frontend" },
  "react-router": { technology: "React Router and Remix", group: "frontend" },
  redis: { technology: "Redis and Valkey", group: "databases" },
  requests: { technology: "requests", group: "clients" },
  rspec: { technology: "RSpec", group: "tests", languages: "Ruby" },
  sidekiq: { technology: "Sidekiq", group: "queues" },
  sqlalchemy: { technology: "SQLAlchemy", group: "databases" },
  sqlmodel: { technology: "SQLModel", group: "databases" },
  "ts-rest": { technology: "ts-rest", group: "servers" },
  typeorm: { technology: "TypeORM", group: "databases", status: "part" },
  vitest: {
    technology: "Vitest",
    group: "tests",
    languages: "TypeScript, JavaScript",
  },
  zustand: { technology: "Zustand", group: "frontend" },
};

/**
 * The documents `suss contract --from` reads. Every `--from` source has
 * at least one row, and two rows can share one, as the two Terraform
 * providers do.
 */
export const CONTRACT_ROWS = [
  {
    technology: "OpenAPI 3 and Swagger 2.0",
    languages: "YAML, JSON",
    group: "specs",
    from: "openapi",
    reads:
      "Every operation in the document, with each response it declares and the body's shape. The path of the first server URL goes in front of each path.",
  },
  {
    technology: "GraphQL schema (SDL)",
    languages: "GraphQL",
    group: "specs",
    from: "graphql",
    reads:
      "One resolver for each Query, Mutation and Subscription field, with the type it returns.",
  },
  {
    technology: "GraphQL operation documents",
    languages: "GraphQL",
    group: "specs",
    from: "graphql-documents",
    reads:
      "Each query, mutation and subscription in committed `.graphql` and `.gql` files, with fragment spreads inlined.",
  },
  {
    technology: "Prisma schema",
    languages: "Prisma",
    group: "specs",
    from: "prisma",
    reads: "One table for each model in `schema.prisma`, with its columns.",
  },
  {
    technology: "Storybook",
    languages: "TypeScript, JavaScript",
    group: "specs",
    from: "storybook",
    reads: "One component contract for each CSF3 story.",
  },
  {
    technology: "AWS CloudFormation and SAM",
    languages: "YAML, JSON",
    group: "deploy",
    from: "cloudformation",
    reads:
      "API Gateway routes, the queues and events wired to each function, tables, and each function's environment.",
  },
  {
    technology: "Serverless Framework",
    languages: "YAML",
    group: "deploy",
    from: "serverless",
    reads:
      "The routes, queue consumers and environment each function in `serverless.yml` declares, and its resources block.",
  },
  {
    technology: "Terraform AWS provider",
    languages: "HCL",
    group: "deploy",
    from: "terraform",
    reads:
      "Lambda functions, SQS queues, SNS topics, EventBridge buses, Kinesis streams, DynamoDB tables, S3 buckets, ElastiCache clusters, ECS task definitions and CloudWatch alarms in a `.tf` file or module, and API Gateway routes through the API Gateway reader.",
  },
  {
    technology: "Terraform Google Cloud provider",
    languages: "HCL",
    group: "deploy",
    from: "terraform",
    reads:
      "Cloud Run services and jobs, Cloud Functions, Pub/Sub topics and subscriptions, Cloud Storage buckets, BigQuery datasets and tables, Cloud SQL, Spanner, Bigtable, Firestore and Memorystore instances, and Cloud Monitoring alerts in a `.tf` file or module.",
  },
  {
    technology: "Cloudflare wrangler config",
    languages: "TOML, JSON",
    group: "deploy",
    from: "wrangler",
    reads:
      "A Worker's `wrangler.toml` or `wrangler.jsonc`: its variables, and each KV namespace, R2 bucket, D1 database and queue it is bound to.",
  },
  {
    technology: "AWS AppSync",
    languages: "YAML, JSON",
    group: "clouds",
    from: "appsync",
    reads:
      "An AppSync API's schema and the resolver behind each field, from its template.",
  },
  {
    technology: "Amazon API Gateway",
    languages: "YAML, JSON, HCL",
    group: "clouds",
    from: "cloudformation",
    reads:
      "REST and HTTP API routes from a template, a Serverless file or Terraform, with the 502 and 504 API Gateway sends on its own.",
  },
];

/**
 * Everything else. `status` is "reads", "part", "works" or "no".
 * `dependency`, `format` and `generator` tie a row to the library, file
 * format or code generator `suss init` reports as unread.
 */
export const OTHER_ROWS = [
  {
    technology: "TypeScript",
    group: "languages",
    languages: "TypeScript",
    status: "reads",
    reads:
      "Every file your `tsconfig.json` covers, with the module resolution and `paths` your compiler uses, or the whole directory when there is no tsconfig.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "JavaScript",
    group: "languages",
    languages: "JavaScript",
    status: "reads",
    reads:
      "JavaScript files, through the same reader as TypeScript, when `allowJs` is set in the tsconfig or there is no tsconfig.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "Python",
    group: "languages",
    languages: "Python",
    status: "reads",
    reads:
      "Python source through tree-sitter, with no interpreter or virtualenv needed.",
    link: "/guides/python-and-ruby",
  },
  {
    technology: "Ruby",
    group: "languages",
    languages: "Ruby",
    status: "reads",
    reads:
      "Ruby source through tree-sitter, with no interpreter or bundle needed.",
    link: "/guides/python-and-ruby",
  },
  {
    technology: "Go",
    group: "languages",
    languages: "Go",
    status: "no",
    reads: "No adapter reads Go.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "Java and Kotlin",
    group: "languages",
    languages: "Java, Kotlin",
    status: "no",
    reads:
      "No adapter reads Java or Kotlin, so Spring Boot is not read either.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "C# and .NET",
    group: "languages",
    languages: "C#",
    status: "no",
    reads: "No adapter reads C#, so ASP.NET is not read either.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "PHP",
    group: "languages",
    languages: "PHP",
    status: "no",
    reads: "No adapter reads PHP, so Laravel is not read either.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "Rust",
    group: "languages",
    languages: "Rust",
    status: "no",
    reads: "No adapter reads Rust.",
    link: "/reference/compatibility#languages",
  },
  {
    technology: "Django",
    group: "servers",
    languages: "Python",
    status: "no",
    dependency: "django",
    reads: "No pack reads Django views or URL routing.",
  },
  {
    technology: "Django REST framework",
    group: "servers",
    languages: "Python",
    status: "no",
    dependency: "djangorestframework",
    reads: "No pack reads its views, viewsets or routers.",
  },
  {
    technology: "Flask",
    group: "servers",
    languages: "Python",
    status: "no",
    dependency: "flask",
    reads:
      "Plain `@app.route` routes are not read. Routes declared through flask-restx are.",
  },
  {
    technology: "Quart",
    group: "servers",
    languages: "Python",
    status: "no",
    dependency: "quart",
    reads: "No pack reads Quart routes.",
  },
  {
    technology: "Bottle",
    group: "servers",
    languages: "Python",
    status: "no",
    dependency: "bottle",
    reads: "No pack reads Bottle routes.",
  },
  {
    technology: "Koa",
    group: "servers",
    languages: "TypeScript, JavaScript",
    status: "no",
    dependency: "koa",
    reads: "No pack reads Koa routes or middleware.",
  },
  {
    technology: "hapi",
    group: "servers",
    languages: "TypeScript, JavaScript",
    status: "no",
    dependency: "@hapi/hapi",
    reads: "No pack reads hapi routes.",
  },
  {
    technology: "tRPC",
    group: "servers",
    languages: "TypeScript",
    status: "no",
    dependency: "@trpc/server",
    reads: "No pack reads tRPC routers or the client calls to them.",
  },
  {
    technology: "Sinatra",
    group: "servers",
    languages: "Ruby",
    status: "no",
    dependency: "sinatra",
    reads: "No pack reads Sinatra routes.",
  },
  {
    technology: "Grape",
    group: "servers",
    languages: "Ruby",
    status: "no",
    dependency: "grape",
    reads: "No pack reads Grape APIs.",
  },
  {
    technology: "gRPC",
    group: "servers",
    languages: "TypeScript, Python, Ruby",
    status: "no",
    reads: "No pack reads gRPC services, clients or `.proto` files.",
  },
  {
    technology: "Angular HttpClient",
    group: "clients",
    languages: "TypeScript",
    status: "no",
    dependency: "@angular/common",
    reads: "No pack reads calls through Angular's HttpClient.",
  },
  {
    technology: "urql",
    group: "clients",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads urql hooks or client calls.",
  },
  {
    technology: "Relay",
    group: "clients",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads Relay queries or fragments.",
  },
  {
    technology: "graphql-request",
    group: "clients",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads graphql-request calls.",
  },
  {
    technology: "GraphQL Code Generator client preset",
    group: "clients",
    languages: "TypeScript",
    status: "reads",
    pack: "apollo-client",
    reads:
      "A generated `TypedDocumentNode` passed to an Apollo Client hook or `client.query` is read as the operation it contains.",
  },
  {
    technology: "Clients generated by @hey-api/openapi-ts",
    group: "clients",
    languages: "TypeScript",
    status: "no",
    generator: "@hey-api/openapi-ts",
    reads:
      "Calls through the generated client are not read, and `suss init` says which folder has one.",
  },
  {
    technology: "Other generated OpenAPI clients",
    group: "clients",
    languages: "TypeScript, Python, Ruby",
    status: "no",
    reads:
      "No pack reads the clients openapi-generator, orval or oazapfts write.",
  },
  {
    technology: "MongoDB Node.js driver",
    group: "databases",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads the `mongodb` driver. Mongoose models are read.",
  },
  {
    technology: "Sequelize",
    group: "databases",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads Sequelize models or queries.",
  },
  {
    technology: "Knex and Kysely",
    group: "databases",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads either query builder.",
  },
  {
    technology: "MikroORM",
    group: "databases",
    languages: "TypeScript",
    status: "no",
    reads: "No pack reads MikroORM entities or repositories.",
  },
  {
    technology: "mysql2",
    group: "databases",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads mysql2 queries.",
  },
  {
    technology: "Django ORM",
    group: "databases",
    languages: "Python",
    status: "no",
    reads: "No pack reads Django models or querysets.",
  },
  {
    technology: "Supabase",
    group: "databases",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads `supabase-js` calls.",
  },
  {
    technology: "Firebase and Firestore",
    group: "databases",
    languages: "TypeScript, JavaScript",
    status: "part",
    reads:
      "A Firestore database a Terraform file declares, through `suss contract --from terraform`. No pack reads Firebase or Firestore calls.",
    link: "/packs/contract-sources#terraform",
  },
  {
    technology: "Apache Kafka",
    group: "queues",
    languages: "TypeScript",
    status: "part",
    pack: "nestjs-microservices",
    reads:
      "NestJS `@EventPattern` and `@MessagePattern` handlers, when the pack's transport is set to Kafka. kafkajs producers and consumers are not read.",
  },
  {
    technology: "NATS",
    group: "queues",
    languages: "TypeScript",
    status: "part",
    pack: "nestjs-microservices",
    reads:
      "NestJS `@EventPattern` and `@MessagePattern` handlers, since NATS is the pack's default transport. The `nats` client is not read.",
  },
  {
    technology: "Google Cloud Pub/Sub",
    group: "queues",
    languages: "TypeScript, Python",
    status: "part",
    reads:
      "Topics and subscriptions a Terraform file declares, through `suss contract --from terraform`. Client publish and subscribe calls are not read.",
    link: "/packs/contract-sources#terraform",
  },
  {
    technology: "RabbitMQ",
    group: "queues",
    languages: "TypeScript, Python, Ruby",
    status: "no",
    reads: "No pack reads amqplib, pika or bunny calls.",
  },
  {
    technology: "Amazon Kinesis",
    group: "queues",
    languages: "TypeScript, Python, Ruby",
    status: "part",
    reads:
      "Kinesis streams and Firehose delivery streams a Terraform file declares. No pack reads Kinesis producer calls, and a Lambda function's Kinesis trigger is not wired.",
    link: "/packs/contract-sources#terraform",
  },
  {
    technology: "Azure Functions",
    group: "clouds",
    languages: "TypeScript, Python",
    status: "no",
    reads: "No pack reads Azure Functions.",
  },
  {
    technology: "Azure Service Bus and Event Hubs",
    group: "clouds",
    languages: "TypeScript, Python",
    status: "no",
    reads: "No pack reads Azure messaging calls.",
  },
  {
    technology: "Azure Cosmos DB and Blob Storage",
    group: "clouds",
    languages: "TypeScript, Python",
    status: "no",
    reads: "No pack reads Azure storage calls.",
  },
  {
    technology: "Google Cloud Functions and Cloud Run",
    group: "clouds",
    languages: "TypeScript, Python",
    status: "part",
    reads:
      "A service, job or function a Terraform file declares, through `suss contract --from terraform`. The code is read as the framework it uses, such as Express or FastAPI, and no pack reads a Cloud Functions handler on its own.",
    link: "/packs/contract-sources#terraform",
  },
  {
    technology: "Vercel",
    group: "clouds",
    languages: "TypeScript",
    status: "no",
    reads:
      "`vercel.json` and Vercel's own config are not read. A Next.js app deployed there is read through the `nextjs` pack.",
  },
  {
    technology: "Kubernetes and Helm",
    group: "deploy",
    languages: "YAML",
    status: "no",
    reads: "Manifests and charts are not read.",
  },
  {
    technology: "Docker Compose",
    group: "deploy",
    languages: "YAML",
    status: "no",
    reads: "Compose files are not read.",
  },
  {
    technology: "Pulumi and AWS CDK",
    group: "deploy",
    languages: "TypeScript, Python",
    status: "no",
    reads: "Infrastructure written as code is not read.",
  },
  {
    technology: "Terraform Azure provider",
    group: "deploy",
    languages: "HCL",
    status: "no",
    reads:
      "The Terraform reader knows the AWS and Google Cloud providers only.",
  },
  {
    technology: "AsyncAPI",
    group: "specs",
    languages: "YAML, JSON",
    status: "no",
    reads: "No reader takes an AsyncAPI document.",
  },
  {
    technology: "Pact contracts",
    group: "specs",
    languages: "JSON",
    status: "no",
    reads: "No reader takes a Pact file.",
  },
  {
    technology: "Jest",
    group: "tests",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads Jest tests. Vitest tests are read.",
  },
  {
    technology: "Playwright and Cypress",
    group: "tests",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads end-to-end tests.",
  },
  {
    technology: "Vue single-file components",
    group: "frontend",
    languages: "TypeScript, JavaScript",
    status: "no",
    format: ".vue",
    reads:
      "`.vue` files are not read, and `suss init` lists the folders that have them. Plain `.ts` and `.js` modules in a Vue or Nuxt app are read.",
  },
  {
    technology: "Svelte and SvelteKit components",
    group: "frontend",
    languages: "TypeScript, JavaScript",
    status: "no",
    format: ".svelte",
    reads:
      "`.svelte` files are not read, and `suss init` lists the folders that have them. Plain `.ts` and `.js` modules are read.",
  },
  {
    technology: "Angular",
    group: "frontend",
    languages: "TypeScript",
    status: "no",
    reads: "No pack reads Angular components or services.",
  },
  {
    technology: "SWR",
    group: "frontend",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads:
      "No pack links a `useSWR` hook to its fetcher. A fetcher that calls `fetch` or axios is read as a client.",
  },
  {
    technology: "Redux Toolkit and RTK Query",
    group: "frontend",
    languages: "TypeScript, JavaScript",
    status: "no",
    reads: "No pack reads Redux stores or RTK Query endpoints.",
  },
  {
    technology: "Claude Code",
    group: "tools",
    languages: "Any",
    status: "works",
    reads:
      "The suss plugin starts the MCP server and checks each edit the agent makes against both sides of every boundary it touches.",
    link: "/guides/supervise-an-agent",
  },
  {
    technology: "Cursor",
    group: "tools",
    languages: "Any",
    status: "works",
    reads:
      "Through the MCP server, which takes the same questions as `suss ask`. Links in a `suss map` page can open files in Cursor.",
    link: "/start/use-with-your-agent",
  },
  {
    technology: "Codex",
    group: "tools",
    languages: "Any",
    status: "works",
    reads:
      "Through the MCP server, which takes the same questions as `suss ask`.",
    link: "/start/use-with-your-agent",
  },
  {
    technology: "Other MCP clients",
    group: "tools",
    languages: "Any",
    status: "works",
    reads:
      "`npx @suss/mcp` runs the server for any client that speaks MCP. An agent without MCP can run the CLI with `--json`.",
    link: "/start/use-with-your-agent",
  },
  {
    technology: "VS Code",
    group: "tools",
    languages: "Any",
    status: "works",
    reads: "Links in a `suss map` page open the file at the line in VS Code.",
    link: "/reference/cli/map",
  },
  {
    technology: "JetBrains IDEs",
    group: "tools",
    languages: "Any",
    status: "no",
    reads:
      "There is no plugin, and `suss map` links open files in VS Code, Cursor or the browser.",
    link: "/reference/cli/map",
  },
  {
    technology: "GitHub Actions",
    group: "tools",
    languages: "Any",
    status: "works",
    reads:
      "The `inspect-diff` action posts what a pull request did to each route and table as a comment, and `suss check` fails the job on an error.",
    link: "/guides/ci-integration",
  },
  {
    technology: "Other CI systems",
    group: "tools",
    languages: "Any",
    status: "works",
    reads:
      "`suss check` runs in any CI that runs Node 20 or later, and its exit codes and `--json` output tell the job what happened.",
    link: "/reference/cli/exit-codes",
  },
];
