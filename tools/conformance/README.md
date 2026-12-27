# @suss/conformance

Each small app is written once per language, and every adapter has to describe its copy the same way: the same routes and statuses, the same client calls, the same store accesses and environment reads, the same findings from `check`, and the same answers from `suss ask`. A new adapter passes when `check` finds the same planted bug in its copy that it finds in the others.

A second set of apps, one per HTTP framework, GraphQL server, job queue, or database library, is compared with [what each framework does when it runs](#the-framework-apps).

```bash
npm run test:conformance
```

It runs the built `suss` binary, so build first. CI runs it in the checks job beside the acceptance journeys. Nothing here runs a language's toolchain, because no adapter does.

## The orders app

`apps/orders/` has a server, a client and a second copy of the client in each language:

| language | server | client | store |
|---|---|---|---|
| TypeScript | Express | fetch | pg |
| Python | FastAPI | httpx | SQLAlchemy `text()` |
| Ruby | Rails | Faraday | pg |
| Rust | axum | reqwest | sqlx, pending |
| Go | net/http | net/http client | database/sql, pending |

`POST /orders` reads `quantity`, returns 400 below 1, writes the order and returns 201 with `id` and `quantity`. `POST /orders/express` writes and returns 201. `GET /orders/{id}` returns 404 or 200. The server requires `DATABASE_URL`, and the client reads `ORDERS_URL` with a default. `placeOrder` sends to one of two routes depending on a flag.

The second client, the mismatch client, reads `qty` where the server sends `quantity`. Every copy has to report one `misreadProviderResponse` there, at error severity, and nothing for the matching client. The suite tells the two clients apart by the file: any file or directory with `mismatch` in its name belongs to the mismatch client.

## The locals app

`apps/locals/` has one route for each way a function writes a local more than once: straight through, in a branch, in a loop, in a pattern, as a parameter. Each route sends the local back, so its `body` row says what suss takes the local to be. No value there may be one the local can't have when the route sends it. A value that says less than it could goes in `bugs.json`.

## The handlers app

`apps/handlers/` has one route per way to write an error handler, and per way to leave a function from inside an expression. Each copy writes a route with what its language has for it, so `/searched/{id}` is a loop's `else` in Python and a `find` in Ruby, and `/caught-all/{id}` is a method-level `rescue` in Ruby. The calls that raise come from a `lockers` library the copies import and the suite does not have, so a handler is the only place a route's status can come from.

The statuses in `expect.json` are the ones each copy sends when it runs with a `lockers` that raises each error in turn. A server also sends 500 for an error the route does not catch, and `expect.json` leaves that out.

## The lockers app

`apps/lockers/` puts the `lockers` library inside each copy, so the errors come from the project's own helpers. `find` raises `Missing`, `take` calls `find` and raises `Stuck`, and the app's error handler sends 404 for `Missing` and 409 for `Stuck`. Each route calls a helper a different way: with no handler around the call, with a handler that catches what the helper raises, with one that catches only some of it, with one that logs and raises it again, and through a helper that catches `Missing` itself. A status the helper's error would get from the error handler is in `expect.json` only when the error can get out of the route.

## The shared handlers app

`apps/shared-handlers/` has clients that pass their response to a function other clients use too, and that function tests the status. A status that only the function tests says nothing about one client, since another client can be what the test is for. So `readShipment` tests a 410 that neither of its two routes sends, and suss doesn't report it.

suss reports two clients. `fetchLines` tests a 409 in its own body after the call to `readOrder`, and `cancelShipment` tests the same 410 as `readShipment` does. No route sends either status to them.

The other routes are the ways a function can have callers suss can't list: a second caller that sends its request through a library, a function another package exports, and one that two other functions pass their response to. `getReturn` sends the request itself, and its callers give it the path.

## The pages app

`apps/pages/` has clients where one response decides what the next request asks for. Every client matches its route, so `check` has to report nothing.

`fetchEvents` asks for one page after another and reads the cursor after the loop's body, which the path that throws never does. `fetchMessages` keeps the cursor in a name and copes with the `page: null` that the server sends last. `fetchArchive` and `fetchLimits` send two requests without a loop. The first uses one name for a value from each response, and the second uses one name for both responses.

## How a copy is compared

The suite extracts the copy with the packs `languages.ts` gives, runs `check --json` and each `suss ask` question in `expect.json` over the summaries, and turns everything into rows that do not depend on the language:

| row | columns | read from |
|---|---|---|
| `route` | statuses, `bodyRequired`, `requestRead` by part of the request, `responds` by status | a handler's transitions, the declared type of its body parameter, `boundaryInputReads` |
| `body` | for one field of a route's responses, the values it can have: a literal as JSON, or the kind of value, such as `text` or `list` | the bodies of a handler's transitions |
| `client` | `handles`, `reads`, `when` | the statuses its conditions compare with, the fields its branches read off the body, `bindingFrom.when` |
| `store` | system, table, `read` or `write`, columns | storage-access effects |
| `env` | `required` or `defaulted`, and the default | config-read effects |
| `finding` | kind, boundary, severity, the field read | `check --json`, and the two transitions a finding points at |
| `ask` | how many units, and their summary kinds | `ask --json`, with the mismatch client's units left out |

A path parameter is `{}`, and a read of one is left out of `requestRead`, because each copy calls the parameter by its own name. A client's unit is camel case without its receiver, so `create_order` and `OrdersClient#create_order` are both `createOrder`. A status suss could not read is `"unread"`.

An app gets `body` rows only when its `expect.json` lists some. A field suss gives a type's name and nothing else for is `"unread"`.

The body a client sends is not a column. Nothing in the summaries records it in a form `check` reads.

## The order of an answer's rows

`rowOrder.test.ts` extracts each copy twice, the second time with `rowsBackwards.mjs` loaded before the CLI. It hands an adapter the rows of every answer backwards, and both runs have to write the same bytes. When a copy fails, something in its summaries takes its order from the rules, which depends on what a run asked before. Sort it where the rows are read, with `byFileAndPlace` for node keys. A copy also fails when no answer was turned round, since `rowsBackwards.mjs` replaces methods of the engine by name.

## Three files per app

- `expect.json` has the rows every copy produces.
- `known.json` lists what a framework does differently, such as FastAPI's 422 for a body that fails its model. Each entry has a `reason` and a `source`, a page of the framework's documentation or a file of its source where the reason can be checked.
- `bugs.json` lists what suss reads wrongly in one language today, each with a sentence saying what it should read.

An entry picks rows with `row`, a partial row, and changes them with `adds` and `removes` for a list column, `instead` for any other column, or `missing: true` for a row the language does not produce. `extra` adds a whole row. Entries apply in order, so a bug can take away what a framework adds, and Python's `bodyRequired` reads that way until the bug is fixed.

A difference no entry explains fails the test, with a line per missing row, extra row and differing column. When a bug is fixed, the test fails with a line saying which `bugs.json` entry to take out. An entry that changes nothing fails too.

## The framework apps

`frameworks/` has one small app per web framework, written the way the framework's own guides show. The apps whose name ends in `-order` are beside them. They exercise registration order, reassignment, middleware, and error-handler ordering. The ones that end in `-errors` have a route for each way an error or an earlier line decides which status is sent. The ones that end in `-statuses` have a route for each way that Python or Ruby lets a function pick a status or stop early, such as a `for` with an `else`, `catch` with `throw`, and a status that a branch changes. The ones that end in `-paths` have routes and calls whose path suss can only read in part, because the rest is in an environment variable or in a package. The ones that end in `-loops` add routes from a list, by the name of a method, or through a function that gets the app. The ones that end in `-folders` list a folder when they start and load every file in it, in each of the ways people write that. The ones that end in `-guards` have a guard in front of each route that is bound to arguments first, picked from a table, or added by a package. The ones that end in `-receivers` add routes through a router or a helper that suss has to follow first, such as `(router as any).get(...)` or a function out of a table that another file fills. The ones that end in `-libraries` have a route behind each package that a pack lists the statuses of. The one that ends in `-imports` is an ES module that takes its routers and guards from CommonJS files, once for each way to import them. The ones that end in `-loaders` have routes that suss can't follow into the app, such as the ones a package adds or loads from a folder. A few cases in the order apps (a router variable that gets a second router, `"stale"` then `"fresh"`, `code = 400; code = 201`, and `router.dependencies.append`) are there for the rules and rarely appear in production apps. Each one is compared with what the framework sends when the app runs:

| file | contents |
|---|---|
| `app/` | the server, its manifest with exact versions, and a client that calls every route and handles every status |
| `app.json` | the language and packs suss reads the app with, how to install and start it, and the major versions it runs on |
| `app-<version>/` | the files one version needs in another form, including its manifest |
| `runtime/` | files that only the running app gets, such as a package that suss can't read |
| `requests.json` | each request to send, and the route that takes it (or `"unserved": true` for a path expected to return 404) |
| `responses/<version>.json` | the statuses each route gave on that version, plus any `unserved` 404 probes. The script writes these files. |
| `bugs.json` | what suss gets wrong today |

The suite never starts an app. For each version it copies `app/` to a temporary folder, puts that version's own files over it, reads the copy without installed packages, and fails when:

- suss has a wrong path or status, or misses one, and `bugs.json` doesn't list it
- `check` reports anything about the client that `bugs.json` doesn't list
- an entry in `bugs.json` is fixed, or changes nothing
- suss doesn't read any client call to one of the routes, and `bugs.json` doesn't list it
- the recorded responses are for other requests, or another version, than the app has

Entries in `bugs.json` work as they do for the other apps, without a `language`. An `extra` finding has the client function in `unit` and the statuses it's about in `statuses`. A `call` row is a route that the client calls, so an entry with `missing: true` for one says suss doesn't read that call. A limit that a pack's README states goes in as well, so the file has everything a user of that framework would run into. When you fix a bug, take its entries out in the same commit.

A route that takes every method has `*` for its method, and each request to it gives its own. `{}` in a path is a parameter or a wildcard. A route's path has no slash at the end, because suss leaves it off, and the request's `url` has the one the framework asks for. A request sends `body` as JSON, `form` as the fields of a form, or `text` as it's written. A page that renders counts as a 200.

The code doesn't always say whether a library sends a status, such as the 413 of `express.json()`. suss then lists it for the route without an outcome. A request that gets one has `"mayAlso": true`, and the recording has the status under `mayAlso`. An app with such a request is compared by those statuses too.

When `bugs.json` has every route or every call missing, or at another path, `check` has nothing to pair the client with, and the suite expects it to say so.

With `"contract": true` in `app.json`, the suite also writes an OpenAPI document with every path in `responses/`, the `unserved` ones included, and compares the app with it. `check` has to report the unserved operations as unimplemented and none of the others. A finding at low confidence doesn't count.

### More than one version

`app/` is written for the newest version in `app.json`. A form that another version spells differently goes in a file of its own, and that version's folder has the other spelling. Express 5 has `/*page` in `app/src/scans.ts`, and `app-4/src/scans.ts` has `/*`.

`versions` on a request or on an entry in `bugs.json` limits it to those versions. Express 4 never responds when an async route throws, so the request that makes one throw is for version 5 only.

### Recording the responses

```bash
npm run -w @suss/conformance responses express
```

Run it after changing an app or its requests, and after adding a version. For each version it installs the packages in a temporary folder, starts the app, sends the requests in order, and writes the version's file in `responses/`. It needs a network, so CI doesn't run it.

npm and pip don't run any code from the packages they install. Bundler compiles the gems that are partly written in C. The Python apps need `python3` on the `PATH`, and the Rails app needs `bundle` from the Ruby in its `.ruby-version`.

React Router in data mode runs in a browser, and API Gateway is a service, so those two apps have a `serve` file beside their source. It starts a small server that gives each request to the app the way the browser or the service would.

GraphQL server apps (`"protocol": "graphql"` in `app.json`) expose `GET /__suss_resolvers` from their running schema (`field.resolve` in Apollo, `ResolversExplorerService` in NestJS, and methods or wired resolvers on the type classes in `graphql-ruby`) alongside their `/graphql` endpoint. `responses` reads the fields and arguments from introspection, filters to those resolvers, runs every probe in `requests.json`, and records `"value"`, `"null"`, and `"error"` outcomes (counting `null` at a parent with an error at a non-null field's path as `"error"` for that field) together with the error messages in `errors[]`. Subscription resolvers are listed from the schema without recorded outcomes because probes run over HTTP.

Job queue apps (`"protocol": "queue"` in `app.json`) expose `GET /__suss_workers` and `POST /__suss_trigger` beside their producers and workers. When code stops the job before it is sent, add `"sendsNothing": true` to the producer's request. When a worker uses what another job returned, the `results` list has the worker's channel, the other job's channel in `from`, and the fields that job returned. Apps with `"redis": true` (`sidekiq` and `bullmq`) start a temporary `redis-server` on a free local port with persistence disabled (`--save "" --appendonly no`) and stop it when recording finishes, fails, or is interrupted. The recorded Redis responses were captured with Redis `8.12.2`; running the comparison tests never starts Redis.

Store apps (`"protocol": "store"` in `app.json`) are about a library that writes to a database, such as `activerecord` and `typeorm`. A request runs one unit, such as `CreateOrderJob#perform`, and the app's `serve` file returns the SQL the library sent, the jobs that were queued, and the error the caller got. The recording has three lists:

| list | contents |
|---|---|
| `accesses` | each table a unit reads or writes, with the columns, the filters, and whether a write is `kept` `always`, `sometimes` or `never` over the unit's requests |
| `ends` | `returns`, `raises` and the class of the error, or `skipped` when a middleware, guard or callback kept the unit from running |
| `sends` | the jobs a unit queues, as in a queue app, and whether the job is `sent` `always` or `sometimes` over the unit's requests |

The apps about retries, `activejob-errors`, `bullmq-errors` and `celery-errors`, use the same protocol. Their `serve` file runs a job until the library is done with it, and adds a `failure` to the reply. The recording then has a `failures` list: for each unit and class of error, how often the job ran, and whether it `fails` or the error is `dropped`. suss doesn't record retries yet, so `bugs.json` has every one of these rows.

`sqlAccesses.ts` turns the SQL into accesses, and follows transactions to decide whether a write stays. It takes a list of statements, so any script that can log a library's SQL can use it. A table has the name suss gives it, which `GET /__suss_tables` returns beside its columns. The ActiveRecord pack uses the model's name.

A read of the whole row has no columns. A write has `*` when suss says that it sets every column.

suss has no way to say that a write is undone, so for `kept` a write counts on every path that lists it.

### Ways to pass an app on

A server often hands its app to a function in another file, and that function adds the routes:

```js
const { mountPages } = require("./pages");
mountPages(app);
```

`frameworks/passed-app/` has 78 ways to do this with Express and 20 with FastAPI. Each form is a folder with a small server. The names say what is different, such as `bind`, `field-of-a-class` or `loop-over-list`. The Express forms that start with `guarded-` vary how the function is found, and add a guard after the routes, so no route may get its 401.

In the forms with `subclass` in their name, the app or the router is an instance of the project's own class, which extends the framework's. FastAPI has four of them, and flask-restx and Hono have three each.

suss reads all the forms of a framework in one run, so a form with imports of its own needs a module name of its own. `src/passedApp.test.ts` compares each form with `recorded.json` and gives it one of these grades:

| grade | meaning |
|---|---|
| right | every route is there with its statuses |
| in doubt | a route is left out, and suss says that it couldn't read something there |
| silent | a route is left out without a word, so `check` reports a 404 for its clients |
| wrong | suss lists a route or a status that the form doesn't have |

`mayBeUnread` in a framework's `app.json` lists the forms with a part nobody can know from the source, such as a route that a library adds. Those are right when suss says that the part is unread.

`bugs.json` has the forms that aren't right yet, grouped by what suss says about them. When a form gets another grade or another detail, its test fails until the entry changes.

The Express forms load their files with `require`. `src/importForms.ts` writes each one with `import` too, and the suite grades both. An entry in `bugs.json` counts for both, unless `loadedWith` says which one has the bug.

After you change a form, run `npm run -w @suss/conformance passed-app:record`. It installs each framework in a temporary folder, starts all the forms with the `serve` file, and writes `recorded.json`. A form with two apps needs `two-apps` in its name.

### Adding a framework

1. Write `frameworks/<name>/app/` yourself. Don't copy files out of a framework's starter template. Start the server on the port in `PORT`.
2. Write `app.json` and `requests.json`, with a request for every status each route can send, and record the responses.
3. Run the suite. Put each difference in `bugs.json` with a sentence that says what the framework does and what suss does.

The apps are shared out over the `src/frameworks<number>.test.ts` files, which Vitest runs side by side. When the suite gets slow, add a file with the next number.

## Adding a language

1. Add the language to `Language` and `LANGUAGES` in `src/languages.ts`, with the `--lang` value and the packs `suss init` would pick for the copy.
2. Write `apps/<app>/<language>/` for every app, with the libraries a project in that language would use and the project file it needs (`tsconfig.json`, `Cargo.toml`, `go.mod`). Put the mismatch client in a file whose name has `mismatch` in it.
3. Take the language out of `pending.json`, or add it there with a reason if the copy comes later. A language with no copy and no entry fails, and so does an entry for a copy that exists.
4. Run the suite. For each difference, decide whether the framework makes it, which goes in `known.json` with its source, or suss gets it wrong, which goes in `bugs.json`. Do not change `expect.json` to fit one language.

## Adding an app

Write `apps/<app>/` with a copy per language, `expect.json`, and `known.json` and `bugs.json` if it needs them. The suite reads every directory under `apps/`.

## Project helpers

`helpers/<kind>/<case>/<language>/` tests a project's own helper functions across TypeScript, Python, and Ruby using the same helper forms (a plain parameter, a defaulted parameter, an object/dict/hash parameter, a class method, a constructor base or prefix with a method argument, two chained helpers, an imported helper, two parameters combined into one target, a verb/method parameter where the kind has one, an unknown argument alongside a literal caller, a reassigned parameter, and a conditional parameter):

- `helpers/http/`: forms for HTTP client helpers (`fetch`, `axios`, `httpx`, `faraday`). Three of them combine several forms, the way larger apps write their client: `client-in-a-base-class`, `client-in-a-module-variable`, and `made-from-options`. The forms that are only here include options that the helper takes apart, or keyword parameters (`taken-apart-options`), a path that a function returns (`path-from-function`), a caller that a function makes (`made-by-function`), a client or its function that's passed on (`client-param`, `method-passed-on`, `client-in-object`), an options object whose `url` the helper mutates before sending (`mutate-options-url`, `mutate-options-url-conditional`), a response interceptor, hook, or middleware that unwraps the body (`response-interceptor`, `response-interceptor-conditional`), and a helper stored in an object or constant (`imported-helper-behind-a-name`, `imported-helper-in-a-constant`, `helper-in-a-constant`).
- `helpers/env/`: 19 forms for environment variable helpers (`process.env[name]`, `os.environ[name]`, `ENV[name]`, `os.Getenv(name)`, `env::var(name)`). This kind also has programs in Go and Rust. Where a language doesn't have a form, its program does what people write there instead, and the comment at its top says so. In Go that's a variadic parameter for `default-param`, struct tags for `subscript-method`, and a `nil` function for `function-as-a-default`. In Rust it's an `Option` for `default-param`, `envy` for `subscript-method`, a macro for `spread-caller`, and `clap` for `function-as-a-default`. `method-param` is omitted because environment variable lookups have no HTTP method or read/write verb.
- `helpers/queue/`: 17 forms for queue and job helpers (SQS in TypeScript, Celery in Python, Sidekiq in Ruby): the 11 string-target forms, `body-param` (passing both queue name and message body in place of `method-param`), `env-prefix` (queue prefix read from `STAGE`, recorded with a fixed stage and graded as `right` when suss reads the suffix and marks the prefix unread), and the four forms with a caller suss may not read.
- `helpers/table/`: 18 forms for table read and write helpers (DynamoDB in TypeScript, SQLAlchemy in Python, `pg` in Ruby): the 11 string-target forms, `access-param` (read vs write verb parameter), `filter-param` (filter columns passed through the helper), `env-prefix` (table prefix read from `STAGE`), and the four forms with a caller suss may not read. Python and Ruby recordings parse the logged SQL through `src/sqlAccesses.ts`.
- `helpers/graphql/`: 15 forms for GraphQL client helpers (`@apollo/client` in TypeScript, recorded against a local HTTP GraphQL server): operation type, operation name, selected fields, variables passed through a helper (`variables-param`), query vs mutation selection (`operation-kind-param`), and the four forms with a caller suss may not read. Python (`gql`) and Ruby (`graphql-client`) are omitted because suss has no GraphQL client pack for them yet.
- `helpers/bucket/`: 18 forms for S3 bucket and key-prefix helpers (`@aws-sdk/client-s3` in TypeScript, recorded against a local mock S3 server): the 11 string-target forms, `access-param` (`GetObjectCommand` vs `PutObjectCommand`), `key-prefix-param` (`ListObjectsV2Command` passing bucket and `Prefix`), `env-prefix` (`${stage}-orders`), and the four forms with a caller suss may not read. Python and Ruby are omitted because suss has no S3 or bucket pack for them yet.
- `helpers/topic/`: 17 forms for SNS topic publish helpers (`@aws-sdk/client-sns` in TypeScript, recorded against a local mock SNS server): the 11 string-target forms, `body-param` (passing topic and message payload), `env-prefix` (`${stage}-orders`), and the four forms with a caller suss may not read. Python and Ruby are omitted because suss has no SNS or Kafka pack for them yet.
- `helpers/response/`: 16 forms across TypeScript, Python, and Ruby for routes whose status, body, or error comes out of a helper (Express, FastAPI, Rails: `status-param`, `status-default`, `status-object`, `status-chained`, `status-imported`, `status-set-before-send`, `status-conditional`, `status-unknown`, `body-helper`, `body-and-status`, `raise-helper`, `raise-param`), and jobs that return or raise through a helper (BullMQ, Celery, ActiveJob: `job-raise-helper`, `job-raise-param`, `job-raise-imported`, `job-return-helper`). Return values are recorded and graded for BullMQ and Celery, which store job results; ActiveJob only records whether a job returns or raises.

Four forms of each outgoing kind (`http`, `env`, `queue`, `table`, `graphql`, `bucket`, and `topic`) have one caller suss can read and one it may not be able to. The second caller gets the helper from a dictionary (`dict-caller`), hands it to a library (`library-caller`), spreads a list into it (`spread-caller`), or is in another project that installs the package (`exported-helper`). The right result is the first caller's value at high confidence, and for the second caller either its value or an entry saying suss didn't read it. The helper must not get the first caller's value, because that would say no other caller exists.

For `http`, `env`, `graphql`, `bucket`, and `topic`, those forms set `otherCallers: true`, and the test then also asks `what calls <helper>`. The answer is right when it lists every caller that ran, or when it has a caveat. `exported-helper` always needs the caveat, since its other callers are in projects suss doesn't have. The test takes any caveat, because it doesn't read the wording. A list that leaves a caller out without a caveat is `silent`, and `bugs.json` says which caller. This check adds to the detail of a form that's already in `bugs.json` for something else.

Each kind has its own `recorded.json` (captured by running the programs offline via `npm run -w @suss/conformance helpers:record`) and `bugs.json`. Recording `env` needs `go` and `cargo` on the path, and `src/recordCompiledEnv.ts` explains how it finds out which variables a compiled program read. To print how many programs are right per kind and language without running suss, run `npm run -w @suss/conformance helpers:counts`. `src/helpers.test.ts` extracts the plain files without executing user code, checks `suss ask` attribution where applicable, grades each `(kind, case, language)` as `right`, `in doubt`, `missing`, `silent`, or `wrong`, and checks both verdict and detail against `helpers/<kind>/bugs.json`. A recorded caller marked `mayBeUnread: true` grades as `right` when suss records either the value or an unread entry for that caller, `silent` when the caller is omitted without one, and `wrong` when it attributes another caller's value.
