# suss

suss runs beside your coding agent and shows what each change does to the code around it.

See which callers a change breaks before it merges, with the file and line on both sides. suss reads TypeScript, Python and Ruby on your machine, and Go and Rust in [preview](docs/reference/compatibility.md#languages). The same code gives the same answer every run.

## Check a project

Run one command at the root of a repository:

```bash
npx @suss/cli check
```

suss picks the packs your project uses from its dependencies, reads each service and schema, pairs both sides of every route, table and queue, and prints where they disagree. Here's a finding from the [Quickstart](https://suss.sh/start/quickstart) project:

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:7)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: hono (http) GET /orders/:reference
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /orders/{reference}"
      provider: { transitionId: "get:response:404:ca40ca7" }
      reason: TODO say why you accept this
```

suss reports a disagreement only when it read both sides. If you decide a finding is fine, paste the rule it prints into `.sussignore.yml`.

To see the whole project at once, run `npx @suss/cli map`. It writes one HTML page with the routes, GraphQL fields, tables and env vars, what each route reaches, and the findings. You open it from disk. [See the map of lobsters](https://suss.sh/examples/lobsters.html).

## Ask a question

This is lobsters, a public Rails app. Before changing how stories are saved, ask what else writes the table:

```bash
npx @suss/cli extract --out-dir summaries
npx @suss/cli ask "what writes mysql:Story" --dir summaries
```

```
14 units write mysql:Story:
  CommentsController.create (app/controllers/comments_controller.rb:20) through @comment.story.touch(:last_comment_at)
  StoriesController.update#PATCH /mod/stories/{id} (app/controllers/mod/stories_controller.rb:19) through @story.save
  StoriesController.update#PUT /mod/stories/{id} (app/controllers/mod/stories_controller.rb:19) through @story.save
  StoriesController.undelete (app/controllers/mod/stories_controller.rb:32) through @story.save
  StoriesController.destroy (app/controllers/mod/stories_controller.rb:44) through @story.save
  StoriesController.create (app/controllers/stories_controller.rb:25) through @story.save
  StoriesController.destroy#DELETE /stories/{id} (app/controllers/stories_controller.rb:59) through @story.save
  StoriesController.destroy#PATCH /stories/{story_id}/destroy (app/controllers/stories_controller.rb:59) through @story.save
  StoriesController.undelete (app/controllers/stories_controller.rb:206) through @story.save
  StoriesController.update#PATCH /stories/{id} (app/controllers/stories_controller.rb:224) through @story.save
  ... and 4 more. Run the same command with --all to see them.

warning: app/controllers/comments_controller.rb:20 create: an outcome this run did not read
warning: a writer could be hidden behind one of 78 unfollowed calls in the code at mysql:Story or the code it calls. Run with --json to see them.
```

Each line gives the unit, the file and line where it writes, and the call that does the writing. The warnings say where suss stopped reading.

Your agent asks the same questions over MCP:

```json
{
  "mcpServers": {
    "suss": { "command": "npx", "args": ["-y", "@suss/mcp", "/path/to/project"] }
  }
}
```

In Claude Code, the suss plugin starts that server and also checks each edit the agent makes:

```bash
claude plugin marketplace add nimbuscloud-ai/suss --sparse .claude-plugin plugins
claude plugin install suss@suss
```

[Use suss with your coding agent](https://suss.sh/start/use-with-your-agent) has one prompt that sets it up in Claude Code, Cursor, Codex or another agent.

## Read one service

```bash
npx @suss/cli inspect
```

`inspect` reads the project you run it in. It works out which packs the project needs from its dependencies, the same way `suss init` does, and prints the ones it picked.

```
src/api.ts
├─ GET /users/{id}  (hono handler | line 8)
│      if  !findUser()
│        -> 404 { error }
│          + c.req.param
│          + findUser
│      elif  findUser().deletedAt
│        -> 410 { error }
│          + c.req.param
│          + findUser
│      else
│        -> 200 { id, name, email }
│          + c.req.param
│          + findUser
│  
│    Could not follow:
│      The call to findUser lands on a declaration without a body. What runs there is missing from this summary
│
└─ POST /users  (hono handler | line 19)
       if  !c.req.json().name
         -> 400 "name is required"
           + c.req.json
       else
         -> 201 { id, name }
           + c.req.json

2 summaries.
```

Each handler is listed with every path it can take. Each path shows the status and the body fields it produces, and the calls it makes.

When suss can't follow a call, it lists that call under the handler. A path it couldn't read still shows up.

`suss init` offers to save the packs it picks to `suss.json`. `inspect`, `check`, `map` and the MCP server all read that file.

## Behavior diffs

`inspect --diff` compares two summary files. Run it on the base and the head of a pull request and it reports what the change did to each unit, whichever lines the diff touched:

```
1 boundary changed: 3 outcomes.

~ serves GET /users/{id}  src/routes/users.ts::get  (3 outcomes)
  outcomes
    + responds 200 { id, status }  when  findUser() && findUser().deletedAt
    - responds 410 { error }  when  findUser() && findUser().deletedAt
    ~ responds 200 { id, name, -email }  otherwise

Changes by file

src/routes/users.ts
  ~ get
```

A deleted account used to get a `410` and now gets a `200` with `status: "deleted"`, and `email` is no longer in the response.

Both versions compile and the types still line up. Every caller that treats a `200` as a usable account is now wrong. On a large pull request, read this output first.

## Use cases

- A service you didn't write, or one an agent changed an hour ago. `inspect` prints what each handler, consumer and query does on every path, in a page, without reading the source.
- A pull request too large to read. `inspect --diff` on the base and the head tells you which units changed behavior and how.
- An agent about to edit something. Over MCP it asks what a route reaches, what writes a table, or what calls a function, and gets file and line for each.
- A spec that drifted. `suss contract` reads an OpenAPI document, a Prisma schema or a CloudFormation template into the same form, and `check` reports where the code and the document disagree.
- A field you want to remove. `check` pairs every handler with the clients that call it and tells you which client reads the field, or never handles a status the handler produces.

## Adoption

Each step takes a little more work than the one before, and needs a little more from the codebase. You can stop at any step that already gives you enough.

1. Read one service with `extract` and `inspect`. There's nothing to triage yet.
2. Question it with `suss ask` or the MCP server.
3. Compare it against a document you already keep with `suss contract` and `check`. `suss init` sets this up.
4. Add the consumer side to get findings that point at the caller that breaks.
5. Gate on it: `check --fail-on error` in CI, `inspect --diff` on every pull request.
6. Reuse the summaries as agent context, as endpoint docs, or as the list of paths a test suite should cover.

The [adoption guide](docs/guides/adopting-suss.md) gives the command for each step, what it reports, and what a false positive looks like at that step.

## Languages and frameworks

- TypeScript, the furthest along: HTTP and GraphQL servers and clients, React, ORMs and databases, Lambda and Cloudflare Workers, queues, and the AWS SDK.
- Python: FastAPI and flask-restx, SQLAlchemy and SQLModel, requests, httpx and aiohttp, Celery, Lambda, and pytest.
- Ruby: Rails and graphql-ruby, ActiveRecord, Faraday and Net::HTTP, ActiveJob and Sidekiq, Lambda, and RSpec and Minitest.

The full list is in [Packs](#packs) below. One run reads one repository. To check across two repositories, you publish one side's summaries and hand them to the other side's run; see [Work across services](docs/guides/work-across-services.md).

## Installation

suss ships as one package, `@suss/cli`, with every pack inside it:

```bash
npm install --save-dev @suss/cli
```

You pick packs by name, as in `suss extract -f ts-rest -f axios`. Without `-f`, `extract` reads the packs from `suss.json`. When there's no such file, it picks the ones `init` would have.

`suss contract --from openapi` reads a declared artifact instead of code. A Python, Ruby, Go or Rust project is read with `--dir` instead of a tsconfig; see [Read Python or Ruby](docs/guides/python-and-ruby.md), [Go](docs/reference/compatibility.md#go) and [Rust](docs/reference/compatibility.md#rust).

`suss init` reads your project, works out which packs it needs, and offers to set them up and save them to `suss.json`. This is how it goes on the project from the [Quickstart](https://suss.sh/start/quickstart):

```
┌  suss init
│
◇  Found ───────────────────────────────────────────────────────────────────────────────╮
│                                                                                       │
│  prisma           @prisma/client in dependencies                                      │
│  hono             hono in dependencies                                                │
│  prisma           a Prisma schema at prisma/schema.prisma                             │
│  fetch            TypeScript sources, and fetch reads what the language itself ships  │
│  node             TypeScript sources, and node reads what the language itself ships   │
│                                                                                       │
├───────────────────────────────────────────────────────────────────────────────────────╯
│
◇  Install @suss/cli as a devDependency? It includes the packs above.
│  Yes
│
◇  Installed @suss/cli
│
◇  Read the code now and compare what it finds?
│  Yes
│
◇  suss extract -f hono -f fetch -f prisma -f node -o summaries/code.json
│
◇  suss contract --from prisma prisma/schema.prisma -o summaries/prisma.json
│
◇  Add a .sussignore for findings you decide to accept?
│  No
│
◇  Add a GitHub Actions workflow that runs this on every pull request?
│  No
│
◇  Write suss.json, so later runs know what this project declares?
│  Yes
│
◆  Wrote suss.json. Commit it: it says what the project contains, which is the same for everybody.
│
└  Done. Re-run `suss check --dir summaries/` whenever code changes.
```

`init` doesn't write or install anything unless you say yes. When its output is piped, or when it runs in CI, it prints the commands instead of asking. Pass `--plain` to get the same from a script.

## Commands

All four work on the same `BehavioralSummary[]`:

- `suss extract` derives summaries from source.
- `suss contract` derives summaries from a declared artifact: OpenAPI, CloudFormation and SAM, Serverless Framework, Terraform, AppSync, GraphQL SDL and committed `.graphql` operation documents, Prisma schema, Storybook, Wrangler.
- `suss check` pairs providers with consumers and emits findings where they disagree. It exits nonzero when a finding crosses the `--fail-on error|warning|info|none` threshold.
- `suss inspect` renders summaries as text. `--diff BEFORE AFTER` reports what a change added, removed, or altered. `--flow "GET https://..."` shows who serves a request, hop by hop.

Two more read the same summaries for you: `suss ask` answers one question about one boundary, such as what writes a table, and `suss map` writes the whole project as one HTML page.

`extract` and `contract` produce the same format. A TypeScript handler compares directly against the OpenAPI document for it, a CloudFormation template against the Lambda code it deploys, or a Storybook file against the React component it documents.

suss writes a `BehavioralSummary` for every function reachable from a recognized entry point. The summary lists the transitions the function produces, one per execution path.

Each transition records the predicates that guard it, its output, and the side effects along the way. `@suss/checker` and any other downstream tool read that JSON, and `inspect` is one way of printing it.

## Example

[`examples/petstore-axios-openapi/`](examples/petstore-axios-openapi/) pairs a TypeScript axios consumer against the Petstore OpenAPI spec. `make all` runs extract, contract and check over it.

## Docs

The documentation site is at [suss.sh](https://suss.sh/).

- [Quickstart](./docs/start/quickstart.md): the smallest end-to-end example.
- [Adopt it step by step](docs/guides/adopting-suss.md): the steps above, one at a time.
- [AGENTS.md](AGENTS.md): driving suss from a coding agent, and which docs answer what. [`@suss/mcp`](packages/mcp) puts the same questions in front of a model as MCP tools. `npm install @suss/cli` ships the same file at `node_modules/@suss/cli/AGENTS.md`. Run `suss ask` without a question and it prints the questions it takes.
- [The problem](./docs/why/the-problem.md): the problem, and why existing tools miss it.
- [Compared to other tools](./docs/why/compared.md): what your linter, types, OpenAPI, tests and tracing each tell you, and what suss adds.
- [Glossary](./docs/reference/glossary.md): one canonical definition per term.
- [FAQ](./docs/reference/faq.md): what suss reads, what a boundary is, and what it leaves out.
- [Kinds of contract](./docs/why/kinds-of-contract.md): the kinds of contract, how much each one can tell you, and how that decides what a finding means. Intent docs your team writes have [a separate guide](./docs/guides/check-against-intent.md).
- [Cross-boundary checking](./docs/why/cross-boundary-checking.md): how the pairwise checker works.
- [Accept a finding](./docs/guides/accept-a-finding.md): the `.sussignore` file format.

Reference and theory: [Summary format](./docs/reference/summary-format.md), [IR types](./docs/reference/ir.md), [Architecture](./docs/theory/architecture.md), [How packs work](./docs/packs/what-a-pack-is.md), [Contract sources](./docs/packs/contract-sources.md).

## Packs

The behavioral summary format and the IR types in `@suss/behavioral-ir` are stable. The extraction pipeline and the cross-boundary checker are still in active development, and the set of packs keeps growing.

Seventy-six packs read code today. You pick them by name with `-f`:

| What it reads | Packs |
|---|---|
| HTTP frameworks, TypeScript | `express` `fastify` `hono` `nextjs` `nestjs-rest` `ts-rest` |
| HTTP frameworks, Python | `fastapi` `flask-restx` |
| HTTP frameworks, Ruby | `rails` |
| HTTP servers, Go | `go-net-http` `gin` `chi` `gorilla-mux` |
| HTTP servers, Rust | `axum` |
| GraphQL servers | `apollo` `nestjs-graphql` `graphql-ruby` |
| Serverless and edge | `aws-lambda` `aws-lambda-python` `aws-lambda-ruby` `cloudflare-workers` |
| UI | `react` `react-router` `react-query` |
| HTTP and GraphQL clients | `fetch` `axios` `openapi-fetch` `hey-api` `apollo-client` `requests` `httpx` `aiohttp` `faraday` `net-http` `go-http` `reqwest` |
| Databases and ORMs | `prisma` `drizzle` `mongoose` `typeorm` `pg` `pg-ruby` `sqlalchemy` `sqlmodel` `activerecord` `database-sql` `redis` |
| Warehouses | `bigquery` `bigquery-python` `bigquery-ruby` |
| Client state | `zustand` |
| Object and key-value storage | `aws-s3` `gcs` `aws-dynamodb` |
| Secrets and parameters | `aws-secrets-manager` `aws-ssm` |
| Messaging | `aws-sqs` `aws-sns` `aws-eventbridge` `nestjs-microservices` |
| Background jobs | `activejob` `sidekiq` `celery` `bullmq` |
| gRPC and Connect, registered without any patterns yet | `grpc-js` `connect` `grpcio` `grpc-ruby` |
| Runtime surface | `node`, which includes `process.env` |
| In-process, between workspace packages | `package-exports` |
| Tests a PRD scenario lists as covering it | `vitest` `pytest` `rspec` `minitest`, with `factory-bot` and `fabrication` for what a Ruby test builds |

Ten contract readers turn a declared artifact into the same format, reached with `--from`: `openapi`, `graphql` (SDL), `graphql-documents` (committed `.graphql` operations), `cloudformation` (including SAM, and the API Gateway resources in it), `serverless`, `appsync`, `storybook`, `prisma`, `terraform`, `wrangler`.

The intent docs your team writes are read separately, by `suss check --intent`.

## License

[Apache 2.0](LICENSE).
