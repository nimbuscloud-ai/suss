# suss

suss runs beside your coding agent and tells you what each change does.

Before your agent edits a route or a table, it asks suss what calls it and what writes it, and gets every answer with a file and a line. After the edit, you see what changed in behavior. suss reads TypeScript, Python and Ruby on your machine without using AI, so the same code always gets the same answer.

Code is written faster than anyone can read it. A diff shows you which lines of text changed, and you still have to work out what the service does now. suss reads the code and writes down what each route, job and query does on every path, from the request or message that comes in to the table or queue it touches, so you can read that instead. It also compares each side of a boundary, such as a route and its caller or a query and its table, and reports where the two disagree.

## Ask before you edit

This is lobsters, a public Rails app. Before changing how stories are saved, ask what else writes the table:

```bash
npx @suss/cli extract --out-dir summaries
npx @suss/cli ask "what writes mysql:Story" --dir summaries
```

```
11 units write mysql:Story:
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
  ... and 1 more. Run the same command with --all to see them.

warning: app/controllers/comments_controller.rb:20 create: an outcome this run did not read
warning: a writer could be hidden behind one of 134 unfollowed calls elsewhere in this run. Run with --json to see them.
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

[Give your agent suss](https://suss.sh/start/give-your-agent-suss) has one prompt that sets it up in Claude Code, Cursor, Codex or another agent.

To see a whole project at once, run `npx @suss/cli map`. It writes one page of the routes, GraphQL fields, tables and env vars, what each route reaches, and the findings, which you open from disk. [See the map of lobsters](https://suss.sh/examples/lobsters.html).

## Read one service

```bash
npx @suss/cli inspect
```

`inspect` reads the project you run it in. It works out which packs the project needs from its dependencies, the same way `suss init` does, and prints the ones it picked. `suss init` also saves that choice to `suss.json`, so every later command uses the same packs.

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
│      The call to findUser lands on a declaration with no body, so whatever runs there is missing from this summary
│
└─ POST /users  (hono handler | line 19)
       if  !c.req.json().name
         -> 400 "name is required"
           + c.req.json
       else
         -> 201 { id, name }
           + c.req.json
```

Each handler is listed with every path it can take, and each path shows the status and the body fields it produces, and the calls it makes. When suss cannot follow a call, it lists that call under the handler, so a path it could not read still shows up.

`suss init` writes the `suss.json` that `inspect`, `check`, `map` and the MCP server read.

## Read what a change did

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

A deleted account used to get a `410` and now gets a `200` with `status: "deleted"`, and `email` is no longer in the response. Both versions compile and the types still line up. Every caller that treats a `200` as a usable account is now wrong. On a large pull request, read this output first.

## What you use it for

- A service you did not write, or one an agent changed an hour ago. `inspect` prints what each handler, consumer and query does on every path, in a page, without reading the source.
- A pull request too large to read. `inspect --diff` on the base and the head tells you which units changed behavior and how.
- An agent about to edit something. Over MCP it asks what a route reaches, what writes a table, or what calls a function, and gets file and line for each.
- A spec that drifted. `suss contract` reads an OpenAPI document, a Prisma schema or a CloudFormation template into the same form, and `check` reports where the code and the document disagree.
- A field you want to remove. `check` pairs every handler with the clients that call it and tells you which client reads the field, or never handles a status the handler produces.

Here is what a finding looks like, taken from the project in the [Quickstart](https://suss.sh/start/quickstart):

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

## Adopting it

Each step takes a little more work than the one before, and needs a little more from the codebase. You can stop at any step that already gives you enough. The [adoption guide](docs/guides/adopting-suss.md) gives the command for each step, what it reports, and what a false positive looks like at that step.

1. Read one service with `extract` and `inspect`. There is nothing to triage yet.
2. Question it with `suss ask` or the MCP server.
3. Compare it against a document you already keep with `suss contract` and `check`. `suss init` sets this up.
4. Add the consumer side, so a finding points at the caller that breaks.
5. Gate on it: `check --fail-on error` in CI, `inspect --diff` on every pull request.
6. Reuse the summaries as agent context, as endpoint docs, or as the list of paths a test suite should cover.

## What it reads

TypeScript is the furthest along: Express, Fastify, Hono, NestJS, Next.js and ts-rest on the server, fetch, axios, openapi-fetch, the clients hey-api generates and Apollo on the client, Prisma, Drizzle, Mongoose, node-postgres and BigQuery for storage, Lambda handlers, and the AWS clients for SQS, SNS, EventBridge, DynamoDB and S3. In Python, suss reads FastAPI and flask-restx routes, SQLAlchemy queries, requests, httpx and aiohttp calls, Celery tasks and pytest tests. In Ruby, it reads Rails controllers, graphql-ruby schemas, ActiveRecord, Faraday and Net::HTTP calls, ActiveJob and Sidekiq jobs, and RSpec and Minitest tests. The full list is in [Packs](#packs) below. One run reads one repository. To check across two repositories, you publish one side's summaries and hand them to the other side's run; see [Work across services](docs/guides/work-across-services.md).

## Install

suss ships as `@suss/cli`, with every pack inside it, so there is one install:

```bash
npm install --save-dev @suss/cli
```

You pick packs by name, as in `suss extract -f ts-rest -f axios`, and read a declared artifact with `suss contract --from openapi`. Without `-f`, `extract` reads the packs from `suss.json`, and when there is no such file it picks the ones `init` would have. A Python or Ruby project is read with `--dir` instead of a tsconfig; see [Read Python or Ruby](docs/guides/python-and-ruby.md).

`suss init` reads your project, works out which packs it needs, writes them to `suss.json`, and offers to set them up:

```
┌  suss init
│
◇  Found ─────────────────────────────╮
│                                     │
│  hono          hono in dependencies │
│  apollo-client @apollo/client in .. │
│  cloudformation a SAM template at.. │
│                                     │
├─────────────────────────────────────╯
│
◇  Install 4 packages as devDependencies?
│  ● Yes / ○ No
│
◇  Installed 4 packages
│
◇  Read the code now and compare what it finds?
│  ● Yes / ○ No
│
◇  suss extract -f hono -f apollo-client -o summaries/code.json
◇  suss contract --from cloudformation template.yaml -o summaries/cloudformation.json
│
◆  Add a .sussignore for findings you decide to accept?
│  ○ Yes / ● No
│
└  Done. Re-run `suss check --dir summaries/` whenever code changes.
```

Nothing is written or installed unless you say yes. When its output is piped, or when it runs in CI, it prints the commands instead of asking, so `suss init --plain` works in a script.

## The four commands

All four work on the same `BehavioralSummary[]`:

- `suss extract` derives summaries from source.
- `suss contract` derives summaries from a declared artifact: OpenAPI, CloudFormation and SAM, Serverless Framework, Terraform, AppSync, GraphQL SDL and committed `.graphql` operation documents, Prisma schema, Storybook, Wrangler.
- `suss check` pairs providers with consumers and emits findings where they disagree. It exits nonzero when a finding crosses the `--fail-on error|warning|info|none` threshold.
- `suss inspect` renders summaries as text. `--diff BEFORE AFTER` reports what a change added, removed, or altered. `--flow "GET https://..."` shows who serves a request, hop by hop.

Two more read the same summaries for you: `suss ask` answers one question about one boundary, such as what writes a table, and `suss map` writes the whole project as one HTML page.

`extract` and `contract` produce the same format, so a TypeScript handler compares directly against the OpenAPI document for it, a CloudFormation template against the Lambda code it deploys, or a Storybook file against the React component it documents.

suss writes a `BehavioralSummary` for every function reachable from a recognized entry point. The summary lists the transitions the function produces, one per execution path. Each transition records the predicates that guard it, its output, and the side effects along the way. `@suss/checker` and any other downstream tool read that JSON, and `inspect` is one way of printing it.

## A complete example

[`examples/petstore-axios-openapi/`](examples/petstore-axios-openapi/) pairs a TypeScript axios consumer against the Petstore OpenAPI spec. `make all` runs extract, contract and check over it.

## Docs

The documentation site is at [suss.sh](https://suss.sh/).

- [Quickstart](./docs/start/quickstart.md): the smallest end-to-end example.
- [Adopt it step by step](docs/guides/adopting-suss.md): the steps above, one at a time.
- [AGENTS.md](AGENTS.md): driving suss from a coding agent, and which docs answer what. [`@suss/mcp`](packages/mcp) puts the same questions in front of a model as MCP tools. `npm install @suss/cli` ships the same file at `node_modules/@suss/cli/AGENTS.md`. Run `suss ask` with no question and it prints the questions it takes.
- [The problem](./docs/why/the-problem.md): the problem, and why existing tools miss it.
- [Compared to other tools](./docs/why/compared.md): what your linter, types, OpenAPI, tests and tracing each tell you, and what suss adds.
- [Glossary](./docs/reference/glossary.md): one canonical definition per term.
- [FAQ](./docs/reference/faq.md): what suss reads, what a boundary is, and what it leaves out.
- [Kinds of contract](./docs/why/kinds-of-contract.md): the kinds of contract, how much each one can tell you, and how that decides what a finding means. Intent docs your team writes get [their own guide](./docs/guides/check-against-intent.md).
- [Cross-boundary checking](./docs/why/cross-boundary-checking.md): how the pairwise checker works.
- [Accept a finding](./docs/guides/accept-a-finding.md): the `.sussignore` file format.

Reference and theory: [Summary format](./docs/reference/summary-format.md), [IR types](./docs/reference/ir.md), [Architecture](./docs/theory/architecture.md), [What a pack is](./docs/packs/what-a-pack-is.md), [Contract sources](./docs/packs/contract-sources.md).

## Packs

The behavioral summary format and the IR types in `@suss/behavioral-ir` are stable. The extraction pipeline and the cross-boundary checker are still in active development, and the set of packs keeps growing.

Sixty-four packs read code today. You pick them by name with `-f`:

| What it reads | Packs |
|---|---|
| HTTP frameworks, TypeScript | `express` `fastify` `hono` `nextjs` `nestjs-rest` `ts-rest` |
| HTTP frameworks, Python | `fastapi` `flask-restx` |
| HTTP frameworks, Ruby | `rails` |
| GraphQL servers | `apollo` `nestjs-graphql` `graphql-ruby` |
| Serverless and edge | `aws-lambda` `aws-lambda-python` `aws-lambda-ruby` `cloudflare-workers` |
| UI | `react` `react-router` `react-query` |
| HTTP and GraphQL clients | `fetch` `axios` `openapi-fetch` `hey-api` `apollo-client` `requests` `httpx` `aiohttp` `faraday` `net-http` |
| Databases and ORMs | `prisma` `drizzle` `mongoose` `typeorm` `pg` `pg-ruby` `sqlalchemy` `sqlmodel` `activerecord` `redis` |
| Warehouses | `bigquery` `bigquery-python` `bigquery-ruby` |
| Client state | `zustand` |
| Object and key-value storage | `aws-s3` `gcs` `aws-dynamodb` |
| Secrets and parameters | `aws-secrets-manager` `aws-ssm` |
| Messaging | `aws-sqs` `aws-sns` `aws-eventbridge` `nestjs-microservices` |
| Background jobs | `activejob` `sidekiq` `celery` `bullmq` |
| Runtime surface | `node`, which includes `process.env` |
| In-process, between workspace packages | `package-exports` |
| Tests a PRD scenario lists as covering it | `vitest` `pytest` `rspec` `minitest`, with `factory-bot` and `fabrication` for what a Ruby test builds |

Ten contract readers turn a declared artifact into the same format, reached with `--from`: `openapi`, `graphql` (SDL), `graphql-documents` (committed `.graphql` operations), `cloudformation` (including SAM, and the API Gateway resources in it), `serverless`, `appsync`, `storybook`, `prisma`, `terraform`, `wrangler`. The intent docs your team writes are read separately, by `suss check --intent`.

## License

[Apache 2.0](LICENSE).
