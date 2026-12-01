---
title: Contract sources
description: The ten things suss contract reads, from an OpenAPI document to a wrangler config, and the boundary each one produces.
---

# Contract sources

`suss contract` reads something your project already declares and writes the same summaries `suss extract` writes from code. Both go in the same folder, and `suss check` pairs them:

```bash
suss extract -f hono -o summaries/code.json
suss contract --from openapi orders.yaml -o summaries/orders.json
suss check --dir summaries/
```

`SPEC` is a file path or an `http(s)` URL. A fetched document is parsed by its extension, `.json` as JSON and anything else as YAML.

## Sources

There are ten sources:

| `--from` | Reads | Writes |
|---|---|---|
| [`openapi`](#openapi) | An OpenAPI 3.x or Swagger 2.0 document | One handler per operation |
| [`graphql`](#graphql) | A GraphQL SDL file | One resolver per Query, Mutation and Subscription field |
| [`graphql-documents`](#graphql-documents) | Committed `.graphql` and `.gql` operation documents | One client per operation |
| [`cloudformation`](#cloudformation) | A CloudFormation or SAM template | Routes, queue consumers and each function's environment |
| [`serverless`](#serverless) | A Serverless Framework service file | The same summaries as `cloudformation` |
| [`terraform`](#terraform) | A `.tf` file, or a module's directory | One summary per store the configuration declares |
| [`wrangler`](#wrangler) | A Worker's `wrangler.toml` or `wrangler.jsonc` | The Worker, and each store it is bound to |
| [`appsync`](#appsync) | A template with `AWS::AppSync::*` resources | One resolver per AppSync resolver |
| [`prisma`](#prisma) | A `schema.prisma` file | One storage provider per model |
| [`storybook`](#storybook) | A CSF3 stories file, or a directory of them | One component summary per story |

## `openapi`

An OpenAPI 3.x or Swagger 2.0 document, JSON or YAML. Every operation becomes one handler-kind summary with a transition per declared response. The path of the first server URL, or Swagger's `basePath`, goes in front of each path.

```bash
$ suss contract --from openapi orders.yaml -o openapi.json
$ suss inspect openapi.json
openapi:orders.yaml
└─ POST /orders/{id}/refund  (openapi handler | line 7)
     Contract: 201, 404, 409
       -> 201 { id, amount }
       -> 404
       -> 409
```

The line is where the operation's method is written in the document. The `Contract:` line lists what the spec declares, and suss compares a handler against that list.

A response without a schema comes out without a body. A range such as `4XX` becomes a transition without a single status code, with the range under `http.statusRange`.

## `graphql`

A plain GraphQL SDL file. Every Query, Mutation and Subscription field becomes a resolver-kind summary on the provider side. These pair against the resolvers the Apollo and NestJS GraphQL packs find in code.

```bash
$ suss contract --from graphql schema.graphql -o gql.json
$ suss inspect gql.json
schema.graphql
└─ schema.graphql  (line 0)

schema.graphql:Mutation.refundOrder
└─ gql:Mutation.refundOrder  (graphql resolver | line 11)
       if  graphql:resolver-error
         -> throw GraphQLError
       else
         -> return Order
```

The first summary is the schema file itself. It has the SDL text under `metadata.graphql.schemaSdl`, and it has no boundary. Each field's summary gives the line the field is declared on.

## `graphql-documents`

Committed `.graphql` and `.gql` operation documents, one file or a directory walked recursively. Every query, mutation and subscription becomes a client-kind summary on the consumer side.

Use this when your repo keeps its operations in files. suss reads each operation from its file instead of tracing it through the code.

```bash
$ suss contract --from graphql-documents src/queries -o operations.json
$ suss inspect operations.json
src/queries/productList.graphql
└─ query ProductList  (graphql-documents client | line 0)
       if  graphql:operation-error
         -> throw GraphQLError
       else
         -> return { products }
   
       !! Fragment spread "...ProductListItem" has no matching fragment definition in the read set; its selections are not part of this summary.
```

The reader resolves each fragment spread against every fragment definition in the files it read. It inlines the fragment into the stored document. Pairing reads the selected fields from that document.

A spread the reader can't expand stays in the document as written and becomes a gap on that summary. The warning in the output above is one of these. Pass the whole directory and the reader finds the fragment.

Each operation summary stores its document text at `metadata.graphql.document`. The TypeScript adapter puts the documents it recovers from call sites in the same place. Moving an operation from a call site into a file doesn't change any findings.

## `cloudformation`

A CloudFormation or SAM template.

| In the template | Comes out as |
|---|---|
| API Gateway REST and HTTP API resources | Route summaries |
| SQS event-source mappings | Consumers |
| A function's `Environment` | Its runtime-config contract |

```bash
$ suss contract --from cloudformation template.yaml -o cfn.json
$ suss inspect cfn.json
cloudformation:template.yaml:WidgetItemFunction:Get
└─ GET /widgets/{widgetId}  (apigateway handler | line 0)
     Contract: 
       if  aws:apigateway:status-504
         -> 504  !! undeclared
       elif  aws:apigateway:status-502
         -> 502  !! undeclared
```

API Gateway sends some statuses itself, whatever the handler's code does. Every route gets the first two, and the others come with the setting that adds them:

| Status | Comes from |
|---|---|
| 504 | An integration timeout |
| 502 | An error in the Lambda |
| 401 and 403 | A configured authorizer |
| 400 | A request validator |
| 429 | Throttling |

`!! undeclared` marks the ones the handler's own code doesn't account for.

## `serverless`

A Serverless Framework service file, or the directory it's in. A route, a queue consumer or an environment contract comes out the same whichever manifest language declared it. The reader rewrites the functions block in SAM's form and passes it to the CloudFormation reader.

```bash
$ suss contract --from serverless serverless.yml -o sls.json
$ suss inspect sls.json
serverless:serverless.yml:createOrder:httpApi0
└─ POST /api/orders  (apigateway handler | line 0)
...
serverless:serverless.yml
├─ runtime-config:createOrder  (serverless library | line 1)
│
├─ runtime-config:processOrders  (serverless library | line 1)
│
├─ processOrders.sqs0 → aws_sqs OrdersQueue  (serverless consumer | line 1)
│
└─ processOrders.sqs1 → aws_sqs env:AUDIT_QUEUE_ARN  (serverless consumer | line 1)

serverless:serverless.yml#resources
├─ aws_sqs OrdersQueue  (serverless library | line 1)
│
└─ aws.dynamodb:OrdersTable  (serverless library | line 1)
...
```

Each function's environment is a separate `runtime-config` summary, and the resources the file's `resources` block declares come out under `#resources`.

`${self:...}` resolves against the document. A reference that only the deploy supplies keeps its token, as `env:AUDIT_QUEUE_ARN` does above. suss records that a queue is there without knowing its name, and pairs the consumer on that basis.

## `terraform`

A `.tf` file, or the directory a module lives in, since a module declares its resources across several files. The reader writes one summary per store the configuration declares.

```bash
$ suss contract --from terraform infra/ -o tf.json
$ suss inspect tf.json
infra/main.tf
├─ redis:<unnamed container>  (terraform library | line 1)
│
├─ s3:archive  (terraform library | line 1)
│    Table: acme-archive
│
└─ gcs:uploads  (terraform library | line 1)
     Table: acme-uploads
```

The reader loads both the AWS and the Google Cloud provider. One command covers a configuration that uses either one, or both. A resource whose name the configuration computes comes out unnamed.

## `wrangler`

A Cloudflare Worker's `wrangler.toml` or `wrangler.jsonc`, or the directory the Worker is in. The Worker comes out as a deployable with its configuration. The reader also writes one summary for each KV namespace, R2 bucket, D1 database and Queues channel the Worker is bound to.

```bash
$ suss contract --from wrangler . -o worker.json
$ suss inspect worker.json
wrangler:wrangler.toml
├─ runtime-config:edge-cache  (wrangler library | line 1)
│
├─ cloudflare-kv:SESSIONS  (wrangler library | line 1)
│    Table: prod-sessions
│
├─ r2:ARCHIVE  (wrangler library | line 1)
│    Table: prod-archive
│
└─ d1:LEDGER  (wrangler library | line 1)
     Table: prod-ledger
```

The binding name is what the Worker's code reads off its environment argument, and the store name is what the binding points at. With `-f cloudflare-workers` on the source, a read of `env.SESSIONS` pairs against `prod-sessions` here.

## `appsync`

A CloudFormation or SAM template with `AWS::AppSync::*` resources. Each resolver becomes a summary with GraphQL resolver semantics.

```bash
$ suss contract --from appsync template.yaml -o appsync.json
$ suss inspect appsync.json
template.yaml:QueryNoteResolver
└─ gql:Query.note  (appsync resolver | line 0)
       if  aws:appsync:resolver-error
         -> throw Error
       else
         -> return Note
```

The schema can be inline in the template or in a `schema.graphql` next to it.

## `prisma`

A `schema.prisma` file. Every model becomes a storage-provider summary with its fields, and those summaries pair against the storage-access effects the Prisma pack finds in code.

A schema split over a folder is read whole, from the folder or from the file in it that has the datasource.

```bash
$ suss contract --from prisma schema.prisma -o prisma.json
$ suss inspect prisma.json
schema.prisma
├─ postgresql:Order  (prisma library | line 1)
│    Serves: id (Int), total (Int), refundedAt (DateTime)
│
└─ postgresql:Refund  (prisma library | line 1)
     Serves: id (Int), orderId (Int), amount (Int)
```

The datasource provider is part of the identity. `postgresql:Order` pairs with a Postgres read, and not with something else called `Order`.

## `storybook`

A CSF3 stories file, or a directory of them. Each named story becomes a summary of the component with the props that story passes.

```bash
$ suss contract --from storybook src/components -o stories.json
$ suss inspect stories.json
src/components/Button.stories.tsx
├─ Button.Primary  (react component | line 12 | confidence: medium)
│      -> render <Button />
│
└─ Button.Disabled  (react component | line 18 | confidence: medium)
       -> render <Button />
```

The checker then has a set of prop combinations the component is expected to take. When the component starts requiring a prop that is missing from every story, that becomes a finding.

## Intent documents

Intent isn't a `--from` source. `check` reads the intent documents your team writes directly:

```bash
suss check --dir summaries/ --intent intent/
```

[Check against your intent](/guides/check-against-intent) shows how.

## Confidence

A contract source marks what it writes with `confidence: { source: "derived", level }`. The readers that say a store, a queue, an environment or an operation document exists, such as the Prisma, Terraform and wrangler readers, mark theirs `declared` instead.

`derived` marks a transition that came from a declaration, and `level` says how precisely the source stated it. Every OpenAPI operation is `high`. A transition a reader adds that the source doesn't state is lower: the error a GraphQL resolver can throw is `low`, and the error path of an AppSync resolver is `medium`.

Read `derived` as a note about where the summary came from. A derived summary can be the better description of the two. A well-formed OpenAPI document is often more precise than the TypeScript behind it.

The checker pairs by method and normalized path whatever the source. `:id` on one side matches `{id}` on the other. `confidence.source` stays on both sides for anybody who wants to filter by it.

## Limitations

A contract source leaves four things out on purpose:

| Left out | What happens instead |
|---|---|
| Validating its own input | A malformed template or a broken `$ref` produces best-effort output. Validation is a job for the format's own tooling. |
| Predicting runtime state | A throttled endpoint can return 429, and whether it does depends on traffic. The summary covers every behavior that is possible. |
| Modeling authorization per caller | The reader records that an authorizer is attached. A route with an authorizer can return 401 and 403. Whether user X is denied on resource Z is runtime state. |
| Backfilling a field the source left out | An OpenAPI response without a body schema emits a null body. |

## Adding a source

A new reader is one package, `@suss/contract-<format>`, plus a loader entry in `packages/cli/src/contract.ts`. Two decisions come first: where the truth is, and whether the resource has more than one manifest language.

### Source of truth

The truth can be in a spec (OpenAPI, GraphQL SDL), a deploy manifest (CloudFormation, Terraform, wrangler), a vendor's documented behavior, or a file the team writes by hand. The answer decides the package's name and what it depends on.

### Manifest languages

An API Gateway route can be written in CloudFormation, in a Serverless service file, or in Terraform. What API Gateway does is written once, in `@suss/contract-aws-apigateway`, and each manifest reader normalizes its own format and delegates to it.

The Terraform reader doesn't reimplement API Gateway behavior. When there is no plausible second reader, as with a single OpenAPI document, one package is enough.

### Settings that change behavior

For each setting in the format that changes behavior, decide three things:

- What statuses, headers or bodies it can produce.
- Whether it interacts with the handler's own transitions or is a separate transition.
- What attribution to record.

### Opaque predicates

A transition gated by something outside the reader's view, such as an authorizer's decision or a throttler's state, uses an opaque predicate named `<vendor>:<service>:<contract>`:

| Predicate | What gates it |
|---|---|
| `aws:apigateway:status-401` | A status the platform adds for an authorizer |
| `aws:apigateway:status-429` | Throttling |
| `stripe:cards:card_declined` | A vendor's contract |

With stable namespaces, inspect and diff can group related transitions across readers.

### Several causes for one status

When several settings produce the same status, emit one transition and list every contributor in `metadata.causes`. An authorizer and an API key requirement both produce 403, and a consumer has no way to tell which one fired.

To the checker, several transitions for one status mean something different: sub-cases the consumer is expected to tell apart.

### Synthetic boundaries

When the platform creates a boundary instead of modifying one, emit a standalone summary. Set `metadata.synthetic` to a short name for the platform behavior that created it. The API Gateway reader sets it to `"cors-preflight"`.

API Gateway with CORS configured responds to OPTIONS on every CORS-enabled path without any handler code behind it. A consumer calling `fetch(path, { method: "OPTIONS" })` pairs with that summary through the ordinary matching rules.
