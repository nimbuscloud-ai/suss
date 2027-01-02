---
title: Changelog
description: What changed in each suss release, newest first.
---

# Changelog

One section per release, newest first.

## 0.43.4 (2027-01-02)

0.43.4 is about repositories with several services and about environment variables. Each service is compared with its own API document or GraphQL schema, and suss stops asking for variables that nobody has to declare.

### Services with an API document each

```
services/a/openapi.yaml    GET /health  ->  { name }
services/a/src/app.ts      returns { name }
services/b/openapi.yaml    GET /health  ->  { uptime }
services/b/src/app.ts      returns { uptime }
```

suss compared both services with both documents, so `services/a` got errors because its response doesn't match the document of `services/b`. A document now belongs to the package whose folder it's in ([#2159](https://github.com/nimbuscloud-ai/suss/pull/2159)). GraphQL schemas work the same way, and the subgraphs of a federated graph count as one service ([#2160](https://github.com/nimbuscloud-ai/suss/pull/2160)).

One case is still mixed up: two services whose documents only differ in the port, such as `localhost:4001` and `localhost:4002`.

### Calls with a fixed text where the route has a parameter

```ts
app.get("/domains/:name/validate", validate);

await fetch("/domains/example/validate");
```

suss didn't compare this call with anything. It now finds the route, and when several routes fit, it picks the one that the framework picks ([#2158](https://github.com/nimbuscloud-ai/suss/pull/2158)). More calls are compared this way, so a project can get new findings, and some of them are errors.

### Routes that turn errors into responses in one shared function

```ts
export function handleError(err: ApiError) {
  switch (err.type) {
    case "not_found":
      return Response.json({ error: "missing" }, { status: 404 });
    default:
      return Response.json({ error: "internal" }, { status: 500 });
  }
}
```

A route that returns `handleError(err)` got every status in the function, so suss gave errors for a 404 that the route can't send. suss now reads the conditions too. A call such as `handleError({ type: "internal" })` gives 500 only. When suss can't tell which branch runs, as with an error from a `catch`, the finding stays with low confidence and doesn't fail the run ([#2162](https://github.com/nimbuscloud-ai/suss/pull/2162)).

This is for TypeScript and JavaScript. Ruby already worked this way, and Go and Python still have the mistake.

### Environment variables

These no longer give a finding:

- a variable that the code tests on the left of `&&` or `and`, as in `process.env.API_PREFIX && process.env.API_PREFIX.trim()` ([#2143](https://github.com/nimbuscloud-ai/suss/pull/2143))
- command line arguments such as `process.argv[2]`, and variables that get a default through `??=` or `||=` ([#2146](https://github.com/nimbuscloud-ai/suss/pull/2146))
- variables that the language or AWS Lambda reads itself, such as `NODE_OPTIONS` ([#2149](https://github.com/nimbuscloud-ai/suss/pull/2149))
- variables that a Python module reads when it's in the folder of the script that imports it ([#2144](https://github.com/nimbuscloud-ai/suss/pull/2144))

When a Lambda function has layers, a variable that no code reads now gets low confidence, because the code in the layer can read it. The same goes for a missing variable when a script in `AWS_LAMBDA_EXEC_WRAPPER` can set it ([#2161](https://github.com/nimbuscloud-ai/suss/pull/2161)).

### Mistakes that suss missed

```ts
@Post()
async create() {
  return this.orders.create(); // Promise<OrderDto>, without await
}
```

suss didn't know which fields this route sends. It does now, so it finds a client that reads a field `OrderDto` doesn't have ([#2145](https://github.com/nimbuscloud-ai/suss/pull/2145)). It also reads the code in a folder called `stories`, which it took for Storybook files before ([#2150](https://github.com/nimbuscloud-ai/suss/pull/2150)).

### Fixes

- A call to a host that suss can't place gives findings with low confidence ([#2156](https://github.com/nimbuscloud-ai/suss/pull/2156)).
- In Go, a client only needs the fields that it uses after it decodes the response, and no longer every field of the struct ([#2157](https://github.com/nimbuscloud-ai/suss/pull/2157)).
- A comparison outside an `if`, such as `setAvailable(data.status === "available")`, counts as handling both values ([#2153](https://github.com/nimbuscloud-ai/suss/pull/2153)).
- A variable at the end of an address can be the query string ([#2152](https://github.com/nimbuscloud-ai/suss/pull/2152)).
- In NestJS, a route that a module from a package may serve is reported as missing with low confidence ([#2154](https://github.com/nimbuscloud-ai/suss/pull/2154)).
- suss doesn't report unknown GraphQL fields when it hasn't read any server or schema ([#2147](https://github.com/nimbuscloud-ai/suss/pull/2147)).
- An API document no longer counts as running code, so one mistake isn't reported twice ([#2148](https://github.com/nimbuscloud-ai/suss/pull/2148)).
- `suss extract -f activerecord` and other packs find their settings in the project, as `suss init` does ([#2151](https://github.com/nimbuscloud-ai/suss/pull/2151)).

## 0.43.3 (2026-12-31)

0.43.3 stops more findings on code that's right: clients that check the response in a helper or add their own fields to it, columns that a query does use, and message fields that a consumer can do without. It also finds three kinds of mistakes that 0.43.2 missed.

### Checks in a helper below a helper

```ts
async function parseError(res: Response) {
  if (!res.ok) {
    throw new Error(await res.text());
  }
}
async function check(res: Response) {
  await parseError(res);
}

const res = await fetch("/item"); // 200 { title }, 404 { error }
await check(res);
return (await res.json()).title;
```

suss read `check`, but not the function that `check` calls, so it said that nobody handles the 404. It now reads the helpers below a helper too, however many there are, in TypeScript, Python and Ruby ([#2136](https://github.com/nimbuscloud-ai/suss/pull/2136)).

suss doesn't follow a helper that returns whether the request failed yet, as in `if (failed(res)) { return null; }`. In Go and Rust it doesn't read a check in a helper at all.

### Fields that the client sets itself

```ts
const body = await res.json(); // the server sends { title }
body.localTag = 1;
return [body.title, body.localTag];
```

suss gave an error because the server doesn't send `localTag`. That error is gone, and so is the one for `body.count ??= 0`, for `Object.assign`, and for the same code in Python and Ruby ([#2141](https://github.com/nimbuscloud-ai/suss/pull/2141)).

### Columns that a query uses

```sql
SELECT o.id, u.email FROM orders o JOIN users u ON o.user_id = u.id
```

suss warned that `orders.user_id` is unused, although the join reads it. A column now counts as read wherever it appears in a statement. A query that loads whole rows, such as `db.query(Order).all()` in SQLAlchemy or `Order.find(id)` in ActiveRecord, counts as reading every column ([#2137](https://github.com/nimbuscloud-ai/suss/pull/2137)).

Summaries say `["*"]` for such a query, where the list of fields was empty before, so a comparison with an older run shows those reads as changed.

### Message fields that a consumer can do without

```ts
const msg = JSON.parse(record.body); // the producer sends { id }
const note = msg.note ?? "none";
```

suss no longer warns that no producer sends `note`. For `msg.note ?? msg.title` it gives one warning when the producer sends neither ([#2140](https://github.com/nimbuscloud-ai/suss/pull/2140)).

### Mistakes that suss missed

A project can get new findings from these, and some of them are errors:

- **axios with `validateStatus`:** suss reads the option on a call and in `axios.create`. With `validateStatus: () => true`, a 404 doesn't throw, so code that reads `res.data.title` without a test gets a finding ([#2138](https://github.com/nimbuscloud-ai/suss/pull/2138)).
- **A helper that ends in an `if`:** when a helper throws for a 404 and then ends in `if (verbose) { ... }`, suss warns again that nobody handles the 422 ([#2139](https://github.com/nimbuscloud-ai/suss/pull/2139)).
- **Fields in brackets:** in TypeScript, `body["title"]` counts as a read of `title` ([#2140](https://github.com/nimbuscloud-ai/suss/pull/2140)).

## 0.43.2 (2026-12-30)

0.43.2 stops reporting clients that handle a failed response correctly. Some of these findings were errors, so they could fail a build. It also needs less memory on large TypeScript projects.

### Clients that handle a failure are no longer reported

```python
try:
    res = requests.get(url)
    res.raise_for_status()
    return res.json()["title"]
except requests.HTTPError as e:
    if e.response.status_code == 404:
        return None
    raise
```

suss said that the 404 branch reads `title`, although only the code in the `try` does. The same happened with `try` and `catch` around axios.

These forms were reported too, and aren't any more:

- a status test inside an expression, such as `res.json()["title"] if res.ok else None` in Python, or `res.ok ? body.title : null` in TypeScript and Ruby's version of it
- `if (res.status === 200) { return ...; }` with a `throw` after it, or with a return for every other status
- `response.value` in Ruby's Net::HTTP, which raises unless the status is a 2xx

suss still reports a client that doesn't test the status, or that tests for a different one. Some of those findings are more precise now. After `res.status === 404 ? null : body.title`, suss used to warn about a 404 and a 422, and now it reports the 422 alone, as an error.

Summaries of clients list one path for each way such a test can come out, so a comparison with an older run shows new paths ([#2130](https://github.com/nimbuscloud-ai/suss/pull/2130)).

### Clients of routes with several success statuses

```ts
const res = await axios.post("/orders"); // 200 { title }, 202 { jobId }, 404 { error }
if (res.status === 202) {
  return res.data.jobId;
}
return res.data.title;
```

suss reported an error here, because it thought that a 202 could still reach the last line. With an `else`, it reported the 404 too, although axios throws on a 404 before the test runs. Both are gone, and so is the warning on `return null` after `if (res.status === 200)` when the route also sends a 201, a 202 or a 204 ([#2134](https://github.com/nimbuscloud-ai/suss/pull/2134)).

suss doesn't read axios's `validateStatus` yet. If you use it to stop axios from throwing, suss no longer reports a field that's missing from a 404.

### A status test in a variable, in Go and Ruby

suss now follows `ok := resp.StatusCode >= 200 && resp.StatusCode < 300` and `ok = res.is_a?(Net::HTTPSuccess)` to a later test of `ok`. It used to warn that nobody handles the 404 ([#2135](https://github.com/nimbuscloud-ai/suss/pull/2135)).

### Less memory on large TypeScript projects

suss runs out of memory later on a large repository. Its own repository didn't fit into a 10.8 GB heap with 0.43.1, and now it needs 10.2 GB. A large Next.js app went from 4.7 GB to 4.4 GB in the same time ([#2132](https://github.com/nimbuscloud-ai/suss/pull/2132)).

## 0.43.1 (2026-12-28)

0.43.1 fixes a slowdown that came with 0.43.0. Some TypeScript and JavaScript projects with a long command line program took minutes to read.

### Long command line programs are quick again

```ts
async function api(path: string) {
  const res = await fetch(base + path);
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body.errors.map((one) => one.text));
  }
  return body;
}

switch (process.argv[2]) {
  case "orders": {
    const orders = await api("/orders");
    // ...
    break;
  }
  // many more commands
  case "news": {
    const news = await import(join(import.meta.dirname, "news.js"));
    // ...
  }
}
```

suss read this kind of file again for every call of `api`. A project with one file of 2,800 lines took 427 seconds on an M2 Max. It takes 8 seconds now, close to the 7 it took with 0.42.6, and the summaries haven't changed.

You're affected if a file has an `import()` or a `require()` whose path is worked out while the program runs, and also a function that the file calls from many places. If `suss check` or `suss extract` got much slower with 0.43.0, please update ([#2125](https://github.com/nimbuscloud-ai/suss/pull/2125)).

## 0.43.0 (2026-12-28)

0.43.0 reads Go and Rust for the first time, both as a preview. It also hides passwords and tokens in everything it writes, follows environment variables and routes to where they're used, and reports fewer errors on code that works.

### Breaking changes

#### `suss check` can fail in a Go or Rust repository

A bare `suss check` used to skip a repository that only has Go or Rust, and exited 0. Now it reads the code, so it can exit with another code:

| What suss finds | 0.42.6 | 0.43.0 |
|---|---|---|
| Two sides that disagree, with a finding at error severity | 0 | 1 |
| Only one side of every boundary | 0 | 3 |
| No library it has a pack for, such as a server on Echo | 0 | 4 |

Pass `--allow-empty` to turn the 3 into a 0. It doesn't change the 4. If your repository uses a library suss doesn't read yet, take the step out of CI for now.

#### Calls to missing routes that weren't reported before

In Express, one router at a path that suss couldn't read turned off the check for missing routes in the whole service:

```ts
app.get("/users", listUsers);
app.use(settings.base, orders); // the deployment sets settings.base
```

```ts
export const loadOrders = () => fetch("/api/orders");
export const loadCustomers = () => fetch("/customers");
```

0.42.6 has no findings here. Now suss says which call it couldn't compare, and reports the one that no route can take:

```
1 REST call was not compared, because a route suss couldn't read may take it:
  GET /{path*}/orders (get at src/server.ts:5): the mount at src/server.ts:9 has a prefix suss couldn't read, so that prefix is missing from this route's path
    GET /api/orders, from shop::src/client.ts::loadOrders

[ERROR] restMethodOnUnknownPath
  loadCustomers calls GET /customers, and shop, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /orders, GET /users.
```

Fastify apps get this error for the first time. If a finding is right and you want to keep the code, add the rule that `suss check` prints under it to `.sussignore.yml` ([#1893](https://github.com/nimbuscloud-ai/suss/pull/1893), [#2052](https://github.com/nimbuscloud-ai/suss/pull/2052)).

#### If you wrote a pack or read the summary JSON

`mayAlso` in a pack's `libraryWrappers` was a sentence, and is now an object that can also list the statuses:

```ts
mayAlso: "the key store can send another status" // before
mayAlso: { because: "the key store can send another status", statuses: [403] } // now
```

A pack that still has the sentence runs, and the reason is missing from the summary. In the summary JSON, `mayAlso` in a wrapper's `library` changes the same way. suss still reads summaries with the sentence ([#2029](https://github.com/nimbuscloud-ai/suss/pull/2029)).

These exports are gone: `KeySupplied`, `SuppliedKey`, `firstLineOfError` and `javascriptLeftOutCheck` from `@suss/extractor`, `SuppliedKey` from `@suss/recognize`, `EnvironmentNamers` and `helperCalleeOf` from `@suss/adapter-typescript`, `noteReads` and `ReadsNoted` from `@suss/datalog`, and `TAKEN_OUT_QUESTION`, `UNDER_ANSWER_RELATIONS` and `resolutionUnderProgram` from `@suss/resolution`. suss used them internally, and there is no replacement.

### Go, in preview

suss reads the routes of `net/http`, chi, Gin and gorilla/mux, with the status and the body each handler sends. It also reads requests sent with `net/http`, and queries through `database/sql`. You don't need Go installed.

```go
func getOrder(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	total, ok := totals[id]
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	json.NewEncoder(w).Encode(Order{ID: id, Total: total}) // sends { id, total }
}
```

```ts
export async function loadTotal(id: string): Promise<number | null> {
  const response = await fetch(`/orders/${id}`);
  if (!response.ok) {
    return null;
  }
  const order = await response.json();
  return order.amount;
}
```

With the server in `api/` and the page in `web/`, `npx suss check` compares the two:

```
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "amount", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: main.go::getOrder (main.go:17)
  consumer: order.ts::loadTotal (order.ts:1)
  boundary: chi (http) GET /orders/{id}
```

What suss can't do in Go yet:

- It doesn't know the fields of a body that comes from a call such as `store.Find(id)`. The route then has its status, and the fields aren't compared.
- When a Go client only checks `err != nil` and never looks at the status, suss doesn't report a field the server doesn't send.
- When a helper takes the path or the method of a request and has several callers, suss doesn't compare what they request.
- When a helper takes the name of an environment variable, as in `mustEnv("PORT")`, suss doesn't say which variable its callers read.
- It has no pack for Echo, Fiber, GORM or sqlx, and it leaves out tests.

([#2036](https://github.com/nimbuscloud-ai/suss/pull/2036), [#2042](https://github.com/nimbuscloud-ai/suss/pull/2042), [#2033](https://github.com/nimbuscloud-ai/suss/pull/2033))

### Rust, in preview

suss reads the routes of axum servers and the requests sent with reqwest. That includes routes written with `utoipa-axum` and aide. You don't need Rust installed.

```rust
async fn show(Path(id): Path<String>) -> Result<Json<Order>, StatusCode> {
    match total_of(&id) {
        Some(total) => Ok(Json(Order { id, total })),
        None => Err(StatusCode::NOT_FOUND),
    }
}
```

```rust
pub async fn load_total(client: &Client, id: &str) -> Result<u32, reqwest::Error> {
    let order: Order = client
        .get(format!("http://orders/orders/{id}"))
        .send()
        .await?
        .json()
        .await?;
    Ok(order.total)
}
```

reqwest returns a 404 as a response like any other, so `load_total` tries to read the order from it. `npx suss check` finds that:

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/main.rs::show (src/main.rs:16)
  consumer: src/client.rs::load_total (src/client.rs:9)
  boundary: axum (http) GET /orders/{id}
```

What suss can't do in Rust yet:

- It doesn't list the functions a handler calls, or its database queries.
- It doesn't read what a layer of your own sends, such as the 401 from a `from_fn` layer. The summary of each route behind the layer says so, and a finding that a client handles a status the route never sends has low confidence there. suss knows what common library layers such as `TraceLayer`, `CorsLayer` and `TimeoutLayer::new` can send.
- When a client uses `?` and never looks at the status, suss doesn't report a field the server doesn't send.
- It doesn't read environment variables, and it doesn't say so in the output.
- It has no pack for Actix Web, Rocket, warp, sqlx, Diesel or SeaORM, and it leaves out tests.

In both languages, suss reads the whole project again after any edit, and `suss ask` can't say why a name leads to a function. What the summaries contain can still change between minor releases while a language is in preview. The [Go](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/compatibility.md#go) and [Rust](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/compatibility.md#rust) sections have the other limits ([#2053](https://github.com/nimbuscloud-ai/suss/pull/2053), [#2038](https://github.com/nimbuscloud-ai/suss/pull/2038), [#2084](https://github.com/nimbuscloud-ai/suss/pull/2084)).

### Passwords, tokens and keys are hidden

```python
API_TOKEN = "made-up-value-1"

db.login(f"v1:{API_TOKEN}")
db.connect("postgres://app:made-up-value-2@db.example/app")
```

suss writes `<hidden>` in their place. This is what the summary has for the two calls:

```json
{ "kind": "string", "value": "v1:<hidden>" }
{ "kind": "string", "value": "postgres://app:<hidden>@db.example/app" }
```

suss goes by the name a text has, such as `password`, `apiKey` or `x-admin-token`, and by its form, such as a JSON web token or a key that starts the way a known service's keys do. The same goes for the cache, and for what `suss inspect`, `suss ask`, `suss map` and `suss feedback` print. The checks treat a hidden value as one they couldn't read.

suss can miss a value, for example a password under a name that doesn't say so. [Hidden values](https://github.com/nimbuscloud-ai/suss/blob/main/docs/reference/summary-format.md#hidden-values) lists what it recognizes. Run `suss extract` again to replace summary files that an earlier version wrote. If a `.sussignore.yml` rule has a hidden value in it, such as the path of a webhook, its finding comes back with a new rule to paste ([#2091](https://github.com/nimbuscloud-ai/suss/pull/2091), [#2115](https://github.com/nimbuscloud-ai/suss/pull/2115)).

### Environment variables a helper reads for its callers

```python
def setting(name: str) -> str:
    name = f"APP_{name}"
    return os.environ[name]


@app.get("/region")
def region():
    return {"region": setting("REGION")}
```

`suss ask "what does region reach"` gave a variable that this app never reads:

```
region, 1 summary, reaches 1 boundary:
  reads runtime-config REGION  through os.environ["REGION"]
```

suss now follows the name from the helper to each caller:

```
region, 1 summary, reaches 1 boundary:
  reads runtime-config APP_REGION  through os.environ["APP_REGION"]
```

A name that's set again has the value it has at that line. After `name = "FIRST"`, `pick(name)`, `name = "SECOND"` and `pick(name)`, suss lists both variables. This works in TypeScript, Python and Ruby ([#2095](https://github.com/nimbuscloud-ai/suss/pull/2095), [#2015](https://github.com/nimbuscloud-ai/suss/pull/2015), [#2079](https://github.com/nimbuscloud-ai/suss/pull/2079)).

### Fewer errors on code that works

**A field the client tests first.** This client copes with a server that sends `error` and with one that sends `message`:

```ts
let text = "Something went wrong.";
if (typeof data.error === "string") {
  text = data.error;
} else if (typeof data.message === "string") {
  text = data.message;
}
```

Next to a route that sends a 402 with `{ message }`, `suss check` failed at high confidence:

```
[ERROR] misreadProviderResponse
  This consumer branch reads "error", but the 402 body the provider sends does not include it, and neither does any other response.
```

suss doesn't report that now, in TypeScript, Python or Ruby. It also stops reporting `if (data.page) { show(data.page.next); }` when `page` can be null, and a `data.page?.next` that's kept in a variable first ([#2026](https://github.com/nimbuscloud-ai/suss/pull/2026), [#2023](https://github.com/nimbuscloud-ai/suss/pull/2023)).

**A field that's only sent sometimes.** When a server sends `next` on every page but the last, a client can read it without a branch:

```ts
return page.next?.cursor ?? null;
```

suss warned at high confidence that no branch tests for the field, and of the usual ways to write this, only `if (page.next)` was quiet. Now it warns only when the client can't do without the field, as in `page.next.cursor`. The same goes for `page.get("next", {}).get("cursor")` in Python and `page.dig("next", "cursor")` in Ruby ([#2123](https://github.com/nimbuscloud-ai/suss/pull/2123)).

**A variable that's set again.** After `body = body.data`, suss took `body.items` for a field of the whole response. Each read now has the value of its own line ([#2014](https://github.com/nimbuscloud-ai/suss/pull/2014), [#2015](https://github.com/nimbuscloud-ai/suss/pull/2015)).

**One response handler for all calls.** With `fetch(url).then(handle)`, suss said that nobody handles the 404, although `handle` throws for it. It follows `handle` now. When a shared handler tests a status that one of the routes never sends, that isn't reported either ([#2016](https://github.com/nimbuscloud-ai/suss/pull/2016), [#2044](https://github.com/nimbuscloud-ai/suss/pull/2044), [#2012](https://github.com/nimbuscloud-ai/suss/pull/2012)).

**Middleware from a package.** Behind `passport.authenticate("jwt")`, suss told a client that its branch for the 401 never runs. The Express and Hono packs now know what the most used middleware sends. For any other package, the finding has low confidence and says why ([#2029](https://github.com/nimbuscloud-ai/suss/pull/2029)).

### Routes in files that an app loads from a folder

```python
for found in pkgutil.iter_modules(routers.__path__):
    module = importlib.import_module(f"app.routers.{found.name}")
    app.include_router(module.router, prefix=f"/{found.name}")
```

suss listed the routes of such an app as `GET ?`, so `suss check` couldn't compare them. It now lists the folder and reads each file:

```
app/routers/orders.py
└─ GET /orders/{item_id}  (fastapi handler | line 7)
       -> 200 { id }

app/routers/refunds.py
└─ GET /refunds/{item_id}  (fastapi handler | line 7)
       -> 200 { id }
```

It does the same for a loop over `Dir["config/routes/*.rb"]` in Rails, and for one over `fs.readdirSync(...)` in Express and Fastify. It can't read a folder whose name comes from the environment, or the routes of `@fastify/autoload` ([#2099](https://github.com/nimbuscloud-ai/suss/pull/2099), [#2110](https://github.com/nimbuscloud-ai/suss/pull/2110), [#2065](https://github.com/nimbuscloud-ai/suss/pull/2065)).

### FastAPI dependencies that are objects

```python
class RoleGuard:
    def __init__(self, required: str):
        self.required = required

    def __call__(self, request: Request):
        if request.headers.get("x-role") != self.required:
            raise HTTPException(status_code=403)


@app.get("/admin", dependencies=[Depends(RoleGuard("admin"))])
def read_admin():
    return {"ok": True}
```

suss left the guard out without saying so, and warned a client that its branch for the 403 never runs. Now the route has the 403:

```
└─ GET /admin  (fastapi handler | line 16 | wrapped by RoleGuard.__call__ (app.py))
       from RoleGuard.__call__, before the handler
         if  request.headers.get("x-role") !== self.required
           -> 403
             + request.headers.get
             + HTTPException
       from the handler
         -> 200 { ok }
```

When suss can't follow a dependency, the route says which one, and findings that depend on it have low confidence ([#2109](https://github.com/nimbuscloud-ai/suss/pull/2109), [#2108](https://github.com/nimbuscloud-ai/suss/pull/2108)).

### Tables that a template passes by reference

```yaml
Environment:
  Variables:
    TABLE_NAME: !Ref OrdersTable
```

Code that reads `process.env.TABLE_NAME` uses `OrdersTable` here, and suss never compared the two. Now a query with the wrong key gets a finding:

```
[ERROR] boundarySelectorMismatch
  ReadOrder.readOrder picks items on OrdersTable by "id", which is not one of its key attributes (orderId). aws.dynamodb refuses a request keyed on anything else, so this fails when it runs.
```

This works for CloudFormation, Serverless and Terraform ([#2113](https://github.com/nimbuscloud-ai/suss/pull/2113)).

### JavaScript that your tsconfig leaves out

When the server is `server.js` and the tsconfig only includes `src`, suss used to skip the server. It reads the app's JavaScript now, and prints a line about it:

```
suss reads 1 JavaScript file that tsconfig.json doesn't include, server.js, which package.json points to. To leave it out, add the file to the `exclude` in that tsconfig, or set its `allowJs` to false.
```

These projects get more summaries, can get more findings, and take longer on the first run ([#2030](https://github.com/nimbuscloud-ai/suss/pull/2030)).

### Speed

When nothing changed since the last run, suss is faster in all four apps we measure. First runs and runs after an edit got a bit slower in most of them, because suss follows more of the code and hides secrets. These are seconds on a MacBook with an M2 Max, from 0.42.6 to 0.43.0:

| App | First run | Nothing changed | After an edit |
|---|---|---|---|
| Next.js, the largest | 77.7 → 79.6 | 3.9 → 1.5 | 52.9 → 49.8 |
| Rails | 20.4 → 20.7 | 1.0 → 0.5 | 7.8 → 8.7 |
| FastAPI | 18.1 → 14.5 | 0.9 → 0.5 | 5.9 → 6.0 |
| NestJS | 6.2 → 6.9 | 1.0 → 0.8 | 5.9 → 6.7 |

### Fixes

Routes and responses

- When a TypeScript handler returns something suss doesn't read, such as `return render(order)`, the summary keeps that path with its calls and queries. The status stays unknown ([#2112](https://github.com/nimbuscloud-ai/suss/pull/2112)).
- A path ends at a call of a function that always throws, such as `refuse("no such team")` ([#2104](https://github.com/nimbuscloud-ai/suss/pull/2104)).
- suss reads the status that a helper returns from a `catch` or a `finally` ([#2056](https://github.com/nimbuscloud-ai/suss/pull/2056), [#2031](https://github.com/nimbuscloud-ai/suss/pull/2031)).
- Controllers, resources and jobs that only inherit their methods are listed, in Rails, Flask-RESTX and NestJS ([#2060](https://github.com/nimbuscloud-ai/suss/pull/2060)).
- Fastify plugins that are registered in a loop over a list keep their prefix ([#2040](https://github.com/nimbuscloud-ai/suss/pull/2040)).
- An Express route whose path or method suss can't read is listed with a note. Its clients aren't told that they get a 404 ([#1919](https://github.com/nimbuscloud-ai/suss/pull/1919)).
- suss reads a `next.config` that's passed through functions such as `withSentryConfig` ([#2013](https://github.com/nimbuscloud-ai/suss/pull/2013)).
- An operation in your OpenAPI file isn't reported as missing when suss didn't read the server that may have it ([#1999](https://github.com/nimbuscloud-ai/suss/pull/1999), [#2052](https://github.com/nimbuscloud-ai/suss/pull/2052)).

Clients

- The 422 that FastAPI sends for a path value of the wrong type is a low confidence finding now, since most clients never send such a value. The same goes for the 400 in NestJS and axum ([#2096](https://github.com/nimbuscloud-ai/suss/pull/2096)).
- A helper that returns the response itself no longer gives its callers an error for `response.json()` ([#2007](https://github.com/nimbuscloud-ai/suss/pull/2007)).
- With `const { TENANT = "sales" } = process.env`, suss doesn't take `"sales"` for the only value any more ([#2083](https://github.com/nimbuscloud-ai/suss/pull/2083)).
- Python and Ruby format strings in a URL come out as the language writes them, so `f"/pages/{page:02d}"` is `/pages/05` ([#2061](https://github.com/nimbuscloud-ai/suss/pull/2061), [#2059](https://github.com/nimbuscloud-ai/suss/pull/2059)).

Calls and queries

- `settings["PORT"]` is a call of the class's own `[]` or `__getitem__` when it has one ([#2043](https://github.com/nimbuscloud-ai/suss/pull/2043)).
- A method call on a TypeScript union lists the method of each class in it ([#2009](https://github.com/nimbuscloud-ai/suss/pull/2009)).
- A SQL query on a table whose name suss can't read stays in the summary, and `suss check` lists it as not checked ([#2073](https://github.com/nimbuscloud-ai/suss/pull/2073), [#2078](https://github.com/nimbuscloud-ai/suss/pull/2078)).
- suss reads SQL with Python's `%s` and `%(name)s`, and with `LIMIT ?` in MySQL and SQLite. These queries were missing from the summaries. A subquery such as `WHERE id IN (SELECT order_id FROM items)` gives its own table, and `order_id` no longer counts as a column of the outer one ([#2124](https://github.com/nimbuscloud-ai/suss/pull/2124)).
- suss finds the tables of a join in parentheses, `a LEFT JOIN (b JOIN c ON ...) ON ...`, in Postgres and MySQL ([#2120](https://github.com/nimbuscloud-ai/suss/pull/2120)).
- `suss check` counts fewer calls into other packages as calls without a provider, so the number that `--fail-on-unpaired` compares can go down ([#2086](https://github.com/nimbuscloud-ai/suss/pull/2086)).

Projects

- About 290 TypeScript functions that call each other in a row ended the run with "Maximum call stack size exceeded" ([#2094](https://github.com/nimbuscloud-ai/suss/pull/2094)).
- suss finds the source behind package entries with a `*`, and behind entries that are built into a folder other than `dist` ([#2054](https://github.com/nimbuscloud-ai/suss/pull/2054)).
- An entry in `suss.json` can point to a tsconfig outside the folder of `suss.json` ([#2001](https://github.com/nimbuscloud-ai/suss/pull/2001)).

### Known limits

- A client that reads one field when another is missing still gets a wrong error when it's written with a plain `else`, as in `if (data.error) { text = data.error; } else { text = data.message; }`. `data.error ?? data.message` is fine.
- A client that keeps its test in a variable first, as in `const missing = res.status === 404`, that returns `response.ok`, or that has several branches on one line can still get a wrong finding.
- A loop over a list of routers written in the code, with `app.include_router(router, prefix=prefix)`, still gives FastAPI routes without a path.
- Most other limits of [0.42.4](https://github.com/nimbuscloud-ai/suss/releases/tag/v0.42.4) and [0.42.6](https://github.com/nimbuscloud-ai/suss/releases/tag/v0.42.6) still apply. These are fixed: a body that's set to a part of itself, an Express route with a path suss can't read, a NestJS route from a base class, the 401 from Hono's `basicAuth`, and a helper that returns the response itself.

The first run after the upgrade reads everything again, because suss doesn't use a cache that an earlier version wrote.

### Upgrade

```sh
npm install -D @suss/cli@0.43.0
```

Or run `npx @suss/cli@0.43.0`. If you use the MCP server, `@suss/mcp` has the same version. If you pin the GitHub action to a release, move it to `@v0.43.0`.

## 0.42.6 (2026-12-24)

0.42.6 stops suss from reporting an error on correct code that reads `statusText` from a response. It also picks the right error handler in FastAPI and Flask-RESTX, and reads more of CommonJS projects.

### No more errors for `response.statusText`

```ts
export async function loadOrder(id: string) {
  const r = await fetch(`/orders/${id}`);
  if (!r.ok) {
    throw new Error(r.statusText);
  }
  return r.json();
}
```

Next to a route that sends a 404 with `{ message }`, `suss check` reported this as an error at high confidence:

```
[ERROR] misreadProviderResponse
  This consumer branch reads "statusText", but the 404 body the provider sends does not include it, and neither does any other response.
```

`statusText` belongs to the response and not to its body, so the code is right. The same happened with `url`, `blob()` and `clone()` in fetch, with `statusText`, `config` and `request` in axios, and with `response` in openapi-fetch and hey-api. suss doesn't report any of them now. If you accepted such an error in `.sussignore`, you can delete the rule ([#1980](https://github.com/nimbuscloud-ai/suss/pull/1980)).

A helper that returns the response itself, such as `const getRaw = (path) => fetch(path)`, can still give its callers this error, at low confidence.

### The right error handler in FastAPI and Flask-RESTX

```python
@app.exception_handler(Exception)
def on_error(request, exc):
    return JSONResponse(status_code=500, content={})


@app.get("/orders/{order_id}")
def get_order(order_id: int):
    if order_id == 0:
        raise HTTPException(status_code=404)
    return {"id": order_id}
```

This route sends a 404, because FastAPI has its own handler for `HTTPException`. suss said 500, and told a client that handles the 404 that the route never sends it. suss now follows each library's own order when it picks a handler. In FastAPI, a handler only covers the routes of its own app, and one for a status, such as `@app.exception_handler(404)`, is read too ([#1928](https://github.com/nimbuscloud-ai/suss/pull/1928)).

Statuses can change on routes whose app has a handler for `Exception` or for a status, so `suss check` can report different findings there.

### More of CommonJS projects

```js
// helpers.js
const helpers = module.exports;

helpers.setupPageRoute = function (app, name, handler) {
  app.get(name, handler);
};
```

suss didn't see that this file exports `setupPageRoute`, and left out functions that are only used that way. It now follows every name for the exported object. In one large app it lists 3,225 functions, up from 1,258.

Reading more takes longer. That app's first run went from 25 to 33 seconds on an M2 Max Mac ([#1927](https://github.com/nimbuscloud-ai/suss/pull/1927)).

### Faster runs without changes on large Rails apps

A run where nothing changed takes 1.9 seconds of processor time instead of 2.7 on a Rails app with 582 routes, on an M2 Max Mac. Its cache is 49.9 MB instead of 73.4 MB ([#1952](https://github.com/nimbuscloud-ai/suss/pull/1952)).

### Fixes

- suss reads environment variables whose name goes through `...args`, `*args` or `**options`, as in `read_setting("DATABASE_URL")` with `def read_setting(*args)`. In TypeScript and Ruby, one of these forms gave a wrong variable before ([#1951](https://github.com/nimbuscloud-ai/suss/pull/1951)).
- An Apollo server that loads its resolver map with `require` isn't reported as partly unread any more. When a client asks such a server for a field without a resolver, `suss check` reports it again, which can be a new finding for you. suss also reads a field that another file adds to the map ([#1923](https://github.com/nimbuscloud-ai/suss/pull/1923)).
- A call inside a middleware could be linked to a function that only has the same name as the right one ([#1979](https://github.com/nimbuscloud-ai/suss/pull/1979)).
- After you add or remove a file in `public/` of a Rails app, the next run notices it ([#1968](https://github.com/nimbuscloud-ai/suss/pull/1968)).
- When `suss ask "what calls load"` doesn't find a caller, it says that a function suss didn't read may still call it. The question also works for Ruby methods that end in `?` ([#1965](https://github.com/nimbuscloud-ai/suss/pull/1965)).
- The Claude Code plugin could start a second background reader after an edit ([#1940](https://github.com/nimbuscloud-ai/suss/pull/1940)).

### Known limits

- When an axios interceptor returns `response.data`, or hey-api has `responseStyle: "data"`, suss doesn't know that the call gives the body itself. It no longer reports fields that are missing from such a body.
- In FastAPI, suss doesn't read a handler that's added with `app.add_exception_handler(...)` inside a function the app is passed to, and it doesn't say so yet.
- The other limits listed under 0.42.4 still apply, except the one about projects without a `tsconfig.json`.

The first run after the upgrade reads everything again, because suss doesn't use a cache that an earlier version wrote.

### Upgrade

```sh
npm install -D @suss/cli@0.42.6
```

Or run `npx @suss/cli@0.42.6`. If you use the MCP server, `@suss/mcp` has the same version. If you pin the GitHub action to a release, move it to `@v0.42.6`.

## 0.42.5 (2026-12-24)

0.42.5 fixes a severe slowdown in 0.42.4. If you installed 0.42.4, please upgrade.

### The slowdown

0.42.4 could take minutes on code where many places call one helper that returns its argument:

```js
function withDefaults(options = {}) {
  options.timeout ??= 1000;
  return options;
}

options = withDefaults(options); // in 25 places or more
```

These are processor seconds for one small file, on an M2 Max Mac:

| Callers | Language | 0.42.3 | 0.42.4 | 0.42.5 |
|---|---|---|---|---|
| 25 | JavaScript | 1.9 | 6.0 | 1.8 |
| 50 | JavaScript | 2.3 | 82.5 | 2.7 |
| 50 | Python | 1.3 | 30.4 | 1.2 |
| 50 | Ruby | 1.1 | 15.4 | 1.0 |
| 200 | JavaScript | 11.3 | not run | 13.8 |

A JavaScript app with 111 such calls went from 176.6 to 18.5 seconds. With 100 callers or more, JavaScript still takes a quarter to a half longer than in 0.42.3. The output of 0.42.4 was right, it only took too long ([#1930](https://github.com/nimbuscloud-ai/suss/pull/1930)).

### Faster runs without a tsconfig

suss now keeps a cache for projects without a `tsconfig.json`, which includes most JavaScript projects. With nothing changed, a run on a large Express app takes 1.1 seconds instead of 21.5 on an M2 Max Mac. After an edit, suss reads only the files the edit can affect ([#1920](https://github.com/nimbuscloud-ai/suss/pull/1920)).

### Hono middleware runs in the right order

```ts
app.get("/health", health);
app.use("*", logRequest, requireUser); // requireUser sends a 401
app.route("/orders", orders);
```

In Hono, the middleware here runs for `/orders` and not for `/health`, because `/health` is registered first. suss had it the other way round, and it read only the first function in a `use`. Routes now have the statuses Hono sends, so `suss check` can report different findings for a Hono app ([#1924](https://github.com/nimbuscloud-ai/suss/pull/1924)).

### Fewer wrong findings

- **A client that handles a 5xx is right to do so.** suss called that branch dead when no path of the route sends a 500 or more. It doesn't any more, in any framework ([#1916](https://github.com/nimbuscloud-ai/suss/pull/1916)).
- **Defaults in Python and Ruby clients.** With `body.get("data", body)` or `body.fetch("data", body)`, suss said that the response must have a `data` field. It follows the default now ([#1926](https://github.com/nimbuscloud-ai/suss/pull/1926)).

### If you wrote a pack

A `wraps` entry has a new field, `runs`, that says in which order the framework runs its middleware. We recommend it for every wrapper. Packs that use the fields from 0.42.4 keep working ([#1929](https://github.com/nimbuscloud-ai/suss/pull/1929)).

### Known limits

The limits listed under 0.42.4 still apply, except the one about projects without a `tsconfig.json`. A resolver map that an Apollo server loads with `require` can also be reported as partly unread.

The first run after the upgrade reads everything again, because suss doesn't use a cache that an earlier version wrote.

### Upgrade

```sh
npm install -D @suss/cli@0.42.5
```

Or run `npx @suss/cli@0.42.5`. If you use the MCP server, `@suss/mcp` has the same version. If you pin the GitHub action to a release, move it to `@v0.42.5`.

## 0.42.4 (2026-12-24)

0.42.4 finds many of the routes and statuses that suss missed in NestJS, Fastify, Next.js, Rails and Flask-RESTX. It also fixes cases where suss gave an outdated result, or no result at all because of one file.

It contains the two security fixes of [0.42.3](https://github.com/nimbuscloud-ai/suss/releases/tag/v0.42.3) as well.

### Before you upgrade

**`suss check` can fail on code that didn't change.** suss now compares routes, statuses and requests that it used to leave out, and some of the new findings are errors, which make it exit 1. Most come from:

- routes in NestJS, Fastify, Next.js, Rails and Flask-RESTX, which have more statuses now, or a path for the first time
- Lambda functions suss didn't find before. A variable that such a function reads and its template doesn't set is an error
- requests that suss lost when two files called the same wrapper ([#1871](https://github.com/nimbuscloud-ai/suss/pull/1871)), or when an app built one client class many times ([#1874](https://github.com/nimbuscloud-ai/suss/pull/1874))

**`suss extract` can exit 0 where it used to exit 1.** It now skips a file it can't read, and says so. If your CI relies on the failure, pass `--gaps strict` ([#1834](https://github.com/nimbuscloud-ai/suss/pull/1834)).

**`--gaps strict` can fail on a project that passed,** because suss now reports more things it couldn't read:

| Project | What suss reports now |
|---|---|
| NestJS | an interceptor, exception filter, middleware or pipe of your own, and a guard suss can't read completely, `AuthGuard` included ([#1855](https://github.com/nimbuscloud-ai/suss/pull/1855), [#1900](https://github.com/nimbuscloud-ai/suss/pull/1900)) |
| Next.js | a function in `proxy.ts` that a library built ([#1853](https://github.com/nimbuscloud-ai/suss/pull/1853)) |
| Fastify | a hook that calls something suss can't follow, such as `request.jwtVerify()` ([#1852](https://github.com/nimbuscloud-ai/suss/pull/1852)) |
| Apollo Server | a part of the resolver map that suss can't read ([#1895](https://github.com/nimbuscloud-ai/suss/pull/1895)) |
| Any TypeScript project | a function that suss threw an error on ([#1891](https://github.com/nimbuscloud-ai/suss/pull/1891)) |

**Findings in a NestJS app can go from high to low confidence.** That happens when the app has an exception filter or a guard of its own that suss can't read completely, and `--confidence high` then leaves them out. In one large public app with a global exception filter, all 191 errors that had high confidence have low confidence now. suss also reported 678 new errors there, all with low confidence. Most are a missing 401 or 403 in the API document. About one in five is wrong, because the guard lets some routes through and suss doesn't follow how it decides ([#1855](https://github.com/nimbuscloud-ai/suss/pull/1855), [#1898](https://github.com/nimbuscloud-ai/suss/pull/1898)).

**Saved summaries change once.** If you keep a file from `suss extract` to compare later runs with, write it again after you upgrade. This doesn't affect `suss check --base` or the GitHub action.

**The first run reads everything again,** because suss doesn't use a cache that an earlier version wrote. In a CommonJS project it can also take longer, because suss reads functions it used to leave out. One public app went from 295 summaries to 1,258, and from 7.8 to 12.7 seconds on an M2 Max Mac ([#1880](https://github.com/nimbuscloud-ai/suss/pull/1880)).

#### Rules in `.sussignore` that stop matching

When a rule stops matching, `suss check` reports the finding again and can fail. It prints the new rule under the finding. Put that one in your `.sussignore` with your old reason, and delete the old rule.

**Function names.** suss named some TypeScript and JavaScript functions after the first call it came across. The name now comes from the place the function is written at ([#1902](https://github.com/nimbuscloud-ai/suss/pull/1902)). A `.sussignore` rule stops matching if its `summary` or `transitionId` contains a function name that changed, such as `store.find`, which is now `find`. Rules that only use `boundary`, `kind` or `field` keep working, and a new number like `@2` doesn't matter, because rules don't contain it.

These changed as well ([#1880](https://github.com/nimbuscloud-ai/suss/pull/1880), [#1913](https://github.com/nimbuscloud-ai/suss/pull/1913)):

| 0.42.3 | 0.42.4 | Where |
|---|---|---|
| `helpers.build` | `build` | a function a CommonJS file exports |
| `orders.js::get` | `orders.js::load` | a request in `exports.load = ...` |
| `Panel.jsx::anonymous` | `Panel.jsx::Panel.<anon>` | a request in an effect of `Panel` |
| `exports` | `default`, or the function's own name | middleware that is a whole CommonJS module |

This is how many ids changed in six public apps:

| App | Ids in 0.42.3 | Changed |
|---|---|---|
| Small JavaScript app | 53 | 0 |
| Large JavaScript app | 295 | 20 |
| Medium TypeScript app | 2,345 | 42 |
| Large React app | 8,141 | 114 |
| Python app | 742 | 0 |
| Ruby app | 681 | 0 |

**Intent documents.** One that contains the complete id of such a function needs the new id. Look at every id that is `anonymous` or ends in a number, such as `getAsset@2`, because it can now mean another function in the same file. `suss check --intent` reports that (`testMissesSubject`) only when the scenario's test doesn't reach that function. In Python and Ruby, the second of two functions with one name in a file now always has `@2`.

**Other rules:**

| The rule has | It stops matching when |
|---|---|
| `cause: "shape ..."` | the type your code returns there has a union of object literals further down, or is a whole module ([#1883](https://github.com/nimbuscloud-ai/suss/pull/1883)) |
| a file, as in `summary: shop/src/app.ts::get` | no `package.json` in the repository has a name, and one in a folder above it does. The path is `src/app.ts::get` then, also under `module` in an intent document ([#1883](https://github.com/nimbuscloud-ai/suss/pull/1883)) |
| the path of a route | the Next.js project is in a folder called `app` or `pages` ([#1901](https://github.com/nimbuscloud-ai/suss/pull/1901)), or a mounted Express or Hono router has a wildcard, where `/files*` is now `/files/*` ([#1910](https://github.com/nimbuscloud-ai/suss/pull/1910)) |
| the 200 of a NestJS route with `@Redirect` | always, because the route now has the redirect's own status ([#1855](https://github.com/nimbuscloud-ai/suss/pull/1855)) |

#### If you call suss from your own code

`stubOverlayOf` returns a promise, and a why question about TypeScript needs `await preloadForQuestion(...)` first ([#1843](https://github.com/nimbuscloud-ai/suss/pull/1843)):

```ts
const overlay = await stubOverlayOf(loadStubs(root));
const whyPacks = await preloadForQuestion(question, root);
ask({ question, dir: "summaries", project: root, whyPacks });
```

- `linkLeadingOut(root, folders)` in `@suss/extractor` is now `obstacleOnTheWay(root, folders)`. It returns `{ at, why }` or null, where the old one returned a path or null ([#1863](https://github.com/nimbuscloud-ai/suss/pull/1863)).
- Since 0.42.3, `extractionCacheDirFor` and `liveRecordFor` can return null, and `mapFolderFor` returns `{ dir, summaries }` or null.

### Functions that call themselves twice

`suss extract` was still running on this small project when we stopped it after 100 seconds:

```ts
// tree.ts
export const copy = (n: Tree): Tree => ({
  left: n.left ? copy(n.left) : null,
  right: n.right ? copy(n.right) : null,
});

// app.ts
app.post("/trees", (req, res) => {
  res.json(copy(req.body));
});
```

0.42.2 and 0.42.3 do this when a route or a client returns the result of a TypeScript or JavaScript function that calls itself twice. We put 20 ordinary functions behind a route, and seven were still running when we stopped them after 25 seconds. All 20 now take between 1.4 and 2.3 seconds on the same M2 Max Mac ([#1907](https://github.com/nimbuscloud-ai/suss/pull/1907)).

### NestJS guards and pipes

```ts
canActivate(context: ExecutionContext) {
  const { user } = context.switchToHttp().getRequest();
  if (!user) throw new UnauthorizedException();
  return user.role === "admin";
}
```

suss listed only the 200 of a route behind this guard, and warned a client that handles the 401 that the route never sends it. The route now has the 401, and the 403 that NestJS sends when `canActivate` returns false. A `ParseIntPipe` or `ValidationPipe` on the route adds its 400 ([#1855](https://github.com/nimbuscloud-ai/suss/pull/1855), [#1900](https://github.com/nimbuscloud-ai/suss/pull/1900)).

### Fastify plugins, hooks and `app.route()`

```js
app.addHook("onRequest", async (request, reply) => {
  if (!request.headers.authorization) {
    return reply.code(401).send({ error: "sign in" });
  }
});
app.route({ method: "GET", url: "/orders", handler: listOrders });
app.register(import("./users.js"), { prefix: "/v1" });
```

suss didn't find any route in this app. It now lists `GET /orders` and every route in `users.js` under `/v1`, each with the 401 from the hook ([#1852](https://github.com/nimbuscloud-ai/suss/pull/1852)).

### Clients are compared with the responses for their own method

This Next.js API route serves several methods:

```ts
if (req.method === "POST") {
  return res.status(201).json({ id: 1 });
}
return res.status(200).json({ orders: [] });
```

suss compared a GET client that reads `orders` with both responses, and reported a `misreadProviderResponse` error because the 201 has no `orders`. It now compares that client with the 200 alone. This also works in Express, Fastify, Hono, NestJS, FastAPI, Flask-RESTX, Rails and Lambda ([#1828](https://github.com/nimbuscloud-ai/suss/pull/1828)). If you accepted one of these errors in your `.sussignore`, you can delete the rule.

### Cached runs notice more edits

In a TypeScript project, a second run sometimes used an old summary after an edit like this one:

```ts
// app.ts, where someone adds requireUser
app.use("/orders", requireUser, orders);
```

It still said that the routes in `orders.ts` never send a 401. They have the 401 now. suss also notices when you edit a type or a constant in another file, a tsconfig that yours extends ([#1836](https://github.com/nimbuscloud-ai/suss/pull/1836)), or a file that only exports from others ([#1888](https://github.com/nimbuscloud-ai/suss/pull/1888), [#1894](https://github.com/nimbuscloud-ai/suss/pull/1894)). After you install or update a package that your code imports, the next run takes as long as a first run ([#1839](https://github.com/nimbuscloud-ai/suss/pull/1839)).

### One file doesn't end a run

A folder that suss isn't allowed to list, such as the files of a database in Docker, used to end the run with an error. suss now reads everything else and says what it left out ([#1841](https://github.com/nimbuscloud-ai/suss/pull/1841)):

```
Skipped the folder pgdata because it couldn't be opened: permission denied
```

It does the same for a file it can't open or throws an error on ([#1834](https://github.com/nimbuscloud-ai/suss/pull/1834)).

### Performance

A first run is slower in TypeScript and JavaScript projects, by 12% in a large Next.js app, where peak memory also went from about 9 to 10 GB. Python and Rails projects take about as long as before. Winning that back is planned for 0.43.0.

These are wall times in seconds on an Apple M2 Max with 12 cores, with 0.42.3 first and 0.42.4 second:

| Project | First run | Again, with nothing changed | After an edit to one file |
|---|---:|---:|---:|
| A large Next.js app | 74.5 → 83.8 | 4.9 → 4.4 | 47.1 → 55.9 |
| A medium TypeScript app | 5.4 → 5.9 | 0.9 → 0.9 | 5.1 → 5.5 |
| A large JavaScript app without a `tsconfig.json` | 7.8 → 12.7 | 7.8 → 12.7 | 7.8 → 12.7 |
| A Python app | 15.8 → 15.4 | 1.0 → 0.8 | 5.3 → 5.3 |
| A Rails app | 21.5 → 21.6 | 1.4 → 1.5 | 8.7 → 8.8 |

The JavaScript app takes longer because suss now reads about four times as many functions in it.

- A first run of a TypeScript project does more work, because it records what each result depends on ([#1836](https://github.com/nimbuscloud-ai/suss/pull/1836)).
- suss reads Express apps that mount hundreds of routers faster ([#1845](https://github.com/nimbuscloud-ai/suss/pull/1845), [#1848](https://github.com/nimbuscloud-ai/suss/pull/1848)).

### Fixes and improvements

**NestJS**

- `AuthGuard` has a 401 and `ThrottlerGuard` a 429 ([#1900](https://github.com/nimbuscloud-ai/suss/pull/1900)). `@Redirect` and `HttpException` have the status you pass ([#1855](https://github.com/nimbuscloud-ai/suss/pull/1855)).
- Messages sent with `emit` and `send` pair with their handlers. A handler in another repository can give a new warning ([#1904](https://github.com/nimbuscloud-ai/suss/pull/1904)).
- GraphQL resolvers have the name from `@Query("recipe")`, so clients pair with them ([#1855](https://github.com/nimbuscloud-ai/suss/pull/1855)).

**Express and Hono**

- suss follows an app into every file it's passed to, as in `require("./admin")(app)` ([#1852](https://github.com/nimbuscloud-ai/suss/pull/1852)).
- In Express, `router.get("/", exports.list)` is a route now ([#1880](https://github.com/nimbuscloud-ai/suss/pull/1880)).
- Two routers in one file with the same variable name each have their own prefix ([#1897](https://github.com/nimbuscloud-ai/suss/pull/1897)).

**Next.js**

- Routes have the 401 from `proxy.ts` or `middleware.ts`, the 404 from `notFound()` and the 307 from `redirect()` ([#1853](https://github.com/nimbuscloud-ai/suss/pull/1853)).
- Paths are right when the project is in a folder called `app` or `pages`, as it often is in a container ([#1901](https://github.com/nimbuscloud-ai/suss/pull/1901)).

**Rails and Flask-RESTX**

- suss follows `allow_unauthenticated_access`, `http_basic_authenticate_with`, and `if:` and `unless:` on a Rails filter ([#1851](https://github.com/nimbuscloud-ai/suss/pull/1851)).
- Flask-RESTX routes in `Namespace("todos")` are under `/todos`, and `@api.expect(order, validate=True)` adds the 400 ([#1849](https://github.com/nimbuscloud-ai/suss/pull/1849)).

**Lambda and queues**

- suss finds a handler written as `exports.handler = ...`. When a template deploys a function that suss can't find, the run prints the template's line ([#1880](https://github.com/nimbuscloud-ai/suss/pull/1880)).
- Wrong warnings are gone for SAM functions without a `CodeUri` ([#1890](https://github.com/nimbuscloud-ai/suss/pull/1890)), and for a Lambda that is called by name and also has an event ([#1889](https://github.com/nimbuscloud-ai/suss/pull/1889)).
- A wrapper such as `publish(queue, body)` pairs with the consumer of each queue its callers pass. A misspelled queue is a new warning ([#1909](https://github.com/nimbuscloud-ai/suss/pull/1909)).

**GraphQL**

- suss reads Apollo resolvers that a function returns, as in `Query: { exhibits, ...deskQueries() }` ([#1895](https://github.com/nimbuscloud-ai/suss/pull/1895)).
- suss finds fragments that no file imports, which can add findings ([#1873](https://github.com/nimbuscloud-ai/suss/pull/1873), [#1886](https://github.com/nimbuscloud-ai/suss/pull/1886)).

**Every framework**

- `HEAD /health` isn't reported as a missing route when you only wrote `app.get("/health")` ([#1854](https://github.com/nimbuscloud-ai/suss/pull/1854)).
- A client that reads `body.message ?? body.error` needs only one of the two. A default for a field that no response has is a new warning ([#1853](https://github.com/nimbuscloud-ai/suss/pull/1853)).
- suss follows a client or a router through any number of functions that return one another's calls ([#1906](https://github.com/nimbuscloud-ai/suss/pull/1906)).
- suss no longer mixes up a parameter and a constant with the same name ([#1908](https://github.com/nimbuscloud-ai/suss/pull/1908)).
- A finding has low confidence when suss isn't sure that the route sends the status ([#1898](https://github.com/nimbuscloud-ai/suss/pull/1898)).

**Commands and tools**

- The GitHub action reuses the summaries that a push to your default branch saved, if your workflow also runs on those pushes. In our repository, that step went from 273 s to 1 s on a CI machine with 4 vCPUs ([#1866](https://github.com/nimbuscloud-ai/suss/pull/1866)).
- `suss check --base` no longer reports an old finding as new because your branch calls the function it's in ([#1902](https://github.com/nimbuscloud-ai/suss/pull/1902)).
- `suss extract` goes on without a cache when it can't open `.suss` ([#1863](https://github.com/nimbuscloud-ai/suss/pull/1863)), and the MCP server starts in a checkout it can't write to ([#1870](https://github.com/nimbuscloud-ai/suss/pull/1870)).
- When one of several reads that `suss extract -o` merges fails, `suss check --dir` lists what wasn't read ([#1911](https://github.com/nimbuscloud-ai/suss/pull/1911)).
- The MCP server notices an edit to another package, a `.graphql` file, or a tsconfig above its folder ([#1861](https://github.com/nimbuscloud-ai/suss/pull/1861), [#1872](https://github.com/nimbuscloud-ai/suss/pull/1872)).
- The Claude Code plugin keeps checking after an edit that fixes something suss couldn't read ([#1912](https://github.com/nimbuscloud-ai/suss/pull/1912)).

**Code that other people can change**

If you run suss on pull requests from outside your team, or on repositories you cloned to try something, these changes are a reason to upgrade ([#1915](https://github.com/nimbuscloud-ai/suss/pull/1915)):

- The Claude Code plugin runs the project's own copy of suss only when somebody installed it. If the copy is checked into git, the plugin runs its own and says so. The plugin also fetches its copy with the npm settings in your home folder, and leaves out the project's `.npmrc`.
- When `suss.json` lists a folder outside the repository, suss keeps the cache for it in your project.
- `infer stub`, `infer intent`, `infer prd` and `intent keep` don't write through a link that leads out of the repository. They exit 1 when that leaves nothing to write.
- The plugin and the MCP server check that a local socket belongs to the project and to you before they use it.

### Known limits

The first one is new in 0.42.4. All others are in 0.42.3 too.

**Apollo Server resolvers loaded with `require`.** In an app that has `const { resolvers } = require("./resolvers")`, suss reads every resolver and still says that it couldn't read all of them. It then lists a query for a field without a resolver as not checked, where 0.42.3 reported it. A plain `import { resolvers } from "./resolvers"` isn't affected.

**Wrong findings on code that works.** Write the code another way, or accept the finding with the rule that `suss check` prints under it, when:

- a client function with several branches is written on one line
- a test is kept in a variable first, as in `const missing = res.status === 404`
- a client returns `response.ok` to its caller
- a client sets the body to a part of itself, as in `body = body.data`, and then reads a field
- an Express route has a path or a handler that suss can't read, such as one from a package that isn't installed, or a handler that a function returns, as in `router.get("/orders", tryRoute(list))`. suss reports calls to it as calls to a missing route, and its operation in your OpenAPI file as one that no route implements
- a Lambda reads the method as `event.httpMethod ?? event.requestContext.http.method`
- a message is sent from a method that only the framework calls, such as a NestJS `@Cron()` job

**Edits that a cached run misses.** Pass `--no-cache` to `suss extract` once after you:

- export something for the first time that another TypeScript file already uses
- start to use a handler made in a helper, as in `orders.get("/orders", wrap())`
- add a file to `public/` or edit one in `config/` in a Rails app
- assign a function to a field of an object from another file, as in `hooks.book = book`
- edit a file in `node_modules`, or install other contents under the same version

**Projects without a `tsconfig.json`.** suss doesn't keep a cache for a JavaScript project that has none, so every run takes as long as the first.

When you edit a SAM or Serverless template while the MCP server runs, stop the server, delete `.suss/cache`, and start it again.

**Frameworks.** suss misses these routes and statuses, or gets them wrong. A client that handles one of the statuses can get a wrong `deadConsumerBranch` warning.

| Framework | Routes that are missing or have a wrong path | Statuses that are missing or wrong |
|---|---|---|
| Express | `app.route("/book").get(...)`; a list, a wildcard or a regular expression as the path | the 500 after `next(err)` |
| FastAPI | the prefix of an app mounted with `app.mount("/api", api)`; `include_router` in a loop | the 401 from `OAuth2PasswordBearer` |
| Fastify | `@fastify/autoload` | the 400 from a schema; what `setErrorHandler` sends; `reply.notFound()`; the 301 in `reply.redirect(url, 301)` |
| Flask-RESTX | `api.add_resource(...)`; the second path in `@ns.route("/", "/all")` | the 400 when `validate=True` is on the `Namespace` or the `Api` |
| Hono | `new Hono().get(...).post(...)`; `basePath("/api")`; `app.on([...], path, handler)` | the 401 from `basicAuth` or `createMiddleware` |
| NestJS | a route from a base class | what your own exception filters and middleware send |
| Next.js | | the 500 for an error nobody catches; `NextResponse.redirect(url, 301)`; `res.redirect(...)` in `pages/api` |
| Rails | `to: redirect(...)` | what a gem's filter sends, such as `load_and_authorize_resource` |
| React Router | `Component:` in a route object; `app/routes.ts`; a child of `path: "/"` | `data(body, { status: 404 })` |
| ts-rest | `pathPrefix: "/api"`; a router inside another one | |

### Upgrade

```sh
npm install -D @suss/cli@0.42.4
```

Or run `npx @suss/cli@0.42.4`. If you use the MCP server, `@suss/mcp` has the same version. If you pin the GitHub action to a release, move it to `@v0.42.4`.

## 0.42.3 (2026-12-23)

0.42.3 fixes two security problems. Please upgrade if you run suss on code that other people can change, such as pull requests from outside your team or repositories you cloned to try something.

### Who is affected

Both problems need a repository that somebody prepared on purpose. We found both ourselves, and we don't know of any case where one was used.

| Problem | Versions |
|---|---|
| suss could delete folders outside the repository | 0.39.0 to 0.42.2 |
| suss could run code from the repository it reads | 0.33.0 to 0.42.2 |

### Deleting folders outside the repository

suss keeps a cache in `.suss/cache` and deletes the oldest parts when it grows past 1 GB. A repository could contain a link inside that folder, and the cleanup then deleted what was behind the link.

suss now leaves links inside its cache alone. If `.suss` or `.suss/cache` is a link that leads out of the repository, suss reads without a cache and says so. To keep the cache in another place, pass `--cache-dir <path>` or set `SUSS_CACHE_DIR`.

`suss map`, `suss init --write`, `suss check --base`, the MCP server and the Claude Code plugin also wrote files through such links. They don't any more, and each one says when it leaves a file out because of a link.

To see whether a repository contains links at or under `.suss`, ask git for them:

```sh
git ls-files --stage | grep -E '^120000.*\.suss(/|$)'
```

### Running code from the repository

`suss.json` lists the packs a project uses. A pack is a program, and suss loaded whatever the file gave as its name, including a path or an address with the code in it.

`suss.json` can now list a pack only by its package name, such as `express` or `@acme/suss-pack`. For anything else, suss stops and says which entry it is. If your `suss.json` has a path to a pack of your own, install that pack as a package and list its name.

Upgrade with `npm install -D @suss/cli@0.42.3`, or run `npx @suss/cli@0.42.3`.

## 0.42.2 (2026-12-23)

0.42.2 reads more of the everyday ways people write a service: Express apps that use `require`, routers mounted more than once, clients that test a status in Python or Ruby, and the responses a FastAPI or Flask-RESTX route builds.

### Before you upgrade

**Saved summaries change once.** Some paths, statuses, conditions and arguments come out differently for code you didn't touch. If you keep a file from `suss extract` to compare later runs with, write it again after you upgrade. `suss check --base` reads both revisions with the version you have installed, so it doesn't report these changes as new.

**Some `.sussignore` rules for Express need a new name.** suss used to give a middleware without a name of its own, such as the function that `requireRole("admin")` returns, a name made from the route that lists it. The name now comes from the function that returns it, and a rule with the old one stops matching ([#1814](https://github.com/nimbuscloud-ai/suss/pull/1814)):

```yaml
# 0.42.1
provider: { transitionId: "get@GET /users:response:403:c4f7b43" }
# 0.42.2
provider: { transitionId: "requireRole:response:403:c4f7b43" }
```

`suss check` prints the new rule under the finding.

**SQLModel tables have the name SQLModel gives them.** When a model such as `HeroTeamLink` doesn't set `__tablename__`, suss now records its table as `heroteamlink`. A `.sussignore` rule that contains the class's name needs the new one ([#1808](https://github.com/nimbuscloud-ai/suss/pull/1808)).

**You may see new findings on code that didn't change.** suss now sees routes, statuses and callers it used to miss. For example, a caller that tests for 404 and 410 together gets a `deadConsumerBranch` warning when the route never sends 410.

**A large read may use more memory than before.** The limit was 8 GB. It's now 11 GB on a machine with 16 GB, and 16 GB on one with 32 GB or more, which can slow down a laptop that has other programs open. To go back, pass `--read-memory 8192` to `suss check` or `suss map`, or set `NODE_OPTIONS=--max-old-space-size=8192`.

### Express apps that use `require`

suss looked only at `import` statements to decide which files use a library. When an app loads its packages with `require`, it didn't find any of the app's routes, requests or stores:

```js
// server.js
const express = require("express");
const app = express();

app.use("/orders", require("./orders"));

app.get("/health", (req, res) => {
  res.status(200).json({ ok: true });
});
```

On this app, `suss check` in 0.42.1 failed because it didn't have anything to compare. 0.42.2 finds `/health`, the route in `orders.js` with its `/orders` prefix, and the axios client that calls it ([#1810](https://github.com/nimbuscloud-ai/suss/pull/1810)). This is part of what `suss inspect` prints:

```
client.js
└─ GET /orders/{id}  (axios client | line 3)
       -> return
         + axios.get

orders.js
└─ GET /orders/{id}  (express handler | line 6)
       if  !orders.get()
         -> 404 { error }
           + orders.get
       else
         -> 200 order
           + orders.get
```

This works for every JavaScript and TypeScript library suss reads. It also covers `await import()`, the `require` calls a compiler writes, and a `require` of your own file from TypeScript ([#1799](https://github.com/nimbuscloud-ai/suss/pull/1799)). Express, Fastify, axios and graphql-tag can now be imported under any name, as in `import server from "express"`.

### Express routers with several mounts, and middleware that routes share

When an app mounted a router twice, suss gave its routes the path written in the router, which nobody serves:

```ts
app.use("/v1", orders); // orders has GET /list
app.use("/v2", orders);
```

0.42.1 reported a client that works:

```
[ERROR] restMethodOnUnknownPath
  listOrders calls GET /v1/list, and shop, the service it calls, does not serve that path. Every call gets a 404.
```

0.42.2 gives the route both paths, and reports the client that does get a 404 ([#1816](https://github.com/nimbuscloud-ai/suss/pull/1816)):

```
[ERROR] restMethodOnUnknownPath
  listOrdersOld calls GET /list, and shop, the service it calls, does not serve that path. Every call gets a 404.
```

A list of paths and a loop over mounts work too. When suss can't read a prefix, as in `app.use(config.basePath, orders)`, the route keeps the path written in the router, at low confidence.

suss also lost what a middleware sends when several routes share it:

```ts
const adminOnly = requireRole("admin"); // sends a 403

app.get("/users", adminOnly, listUsers);
app.get("/orders", adminOnly, listOrders);
```

In 0.42.1, `GET /orders` had only the 200. Both routes now have the 403 ([#1814](https://github.com/nimbuscloud-ai/suss/pull/1814)):

```
└─ GET /orders  (express handler | line 20 | wrapped by requireRole (src/app.ts))
       from requireRole, before the handler
         if  req.header("x-role") !== role
           -> 403 { error }
             + req.header
       from the handler
         -> 200 [any]
```

### Clients that test a status in Python and Ruby

Both of these functions handle the 404 that the orders route sends:

```python
def fetch_order(order_id):
    response = requests.get(f"/orders/{order_id}")
    if response.status_code == HTTPStatus.NOT_FOUND:
        return None
    return response.json()


def fetch_order_or_raise(order_id):
    response = httpx.get(f"/orders/{order_id}")
    response.raise_for_status()
    return response.json()
```

0.42.1 understood little more than a status compared with a number, and said that neither one does:

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: service.py::show_order (service.py:9)
  consumer: client.py::fetch_order (client.py:7)
```

0.42.2 doesn't report either of them ([#1813](https://github.com/nimbuscloud-ai/suss/pull/1813), [#1818](https://github.com/nimbuscloud-ai/suss/pull/1818)). These are the main forms it now reads:

| Python (requests, httpx, aiohttp) | Ruby (Faraday, Net::HTTP) |
|---|---|
| `r.status_code == HTTPStatus.NOT_FOUND` | `r.is_a?(Net::HTTPSuccess)` |
| `r.status_code in (400, 404)` | `[404, 410].include?(r.status)` |
| `400 <= r.status_code < 500` | `(200..299).cover?(r.status)` |
| `r.status_code // 100 == 4` | `r.code == "404"` |
| `r.json() if r.ok else None` | `r.success? ? r.body : nil` |
| `r.raise_for_status()` | `when Net::HTTPNotFound` |

We wrote 14 Python callers that each handle a 404 in a different way, and nine in Ruby. 0.42.1 said that all 14 and eight of the nine don't handle it. 0.42.2 says so about one, which tests `if not r:`. It also doesn't read aiohttp's `ClientSession(raise_for_status=True)`, Net::HTTP's `r.value` or Faraday's `:raise_error` middleware yet.

### Statuses that FastAPI and Flask-RESTX routes send

When a Python route built its own response, suss often gave it the route's default status:

```python
@app.get("/latest")
def latest():
    return RedirectResponse("/orders/1")


@app.get("/legacy")
def legacy():
    return JSONResponse({"error": "gone"}, 410)


@app.get("/users/{name}")
def show_user(name: str):
    return {"name": name}
```

0.42.1 said that the first two routes send a 200, and that `/users/{name}` can send a 422. 0.42.2 has the statuses FastAPI sends:

```
├─ GET /latest  (fastapi handler | line 11)
│      -> 307
│        + RedirectResponse
│
├─ GET /legacy  (fastapi handler | line 16)
│      -> 410 { error }
│        + JSONResponse
│
└─ GET /users/{name}  (fastapi handler | line 21)
       -> 200 { name }
```

- **Responses.** suss reads the status of every response class in FastAPI and Starlette. When it can't tell the status, it says why and leaves it out. In Flask-RESTX, it reads `ns.abort(404)`, `api.abort(404)`, `redirect(...)` and `Response(..., status=404)` ([#1802](https://github.com/nimbuscloud-ai/suss/pull/1802)).
- **The 422.** A FastAPI route has one only when an input can fail validation. Any text is a valid `str` in a path, so `/users/{name}` never sends it. The inputs of a `Depends(...)` count too ([#1804](https://github.com/nimbuscloud-ai/suss/pull/1804)).
- **Templates.** A status passed by position to `templates.TemplateResponse(...)` has low confidence, because the order of the arguments depends on the version of Starlette ([#1812](https://github.com/nimbuscloud-ai/suss/pull/1812)).

### Large projects can use the memory the machine has

The 0.42.1 notes said that `suss extract` ran out of memory on the largest Rails app we test, and that a fix was on the way. suss stopped every read at 8 GB, whatever the machine had. It now works out the limit from the memory of the machine or the container ([#1801](https://github.com/nimbuscloud-ai/suss/pull/1801)):

| Memory | Limit for one read |
|---:|---:|
| 8 GB | 5 GB |
| 16 GB | 11 GB |
| 32 GB | 16 GB |
| 64 GB | 16 GB |

That Rails app now finishes on a 32 GB machine, with the cache on, and uses 13.7 GB at its peak.

When `suss check` reads several packages at once, they share the memory. A read that runs out beside others gets one more try after they finish. If the system kills a read for using too much memory, suss now says so ([#1783](https://github.com/nimbuscloud-ai/suss/pull/1783)).

### suss says which JavaScript it left out

A `tsconfig.json` leaves JavaScript files out unless it sets `allowJs`. When most of an app was JavaScript, suss read the few TypeScript files and didn't mention the rest. `suss check`, `suss extract` and `suss init` now say what was left out and how to read it ([#1815](https://github.com/nimbuscloud-ai/suss/pull/1815)):

```
Not read (1):
  the project root: 1 JavaScript file, src/index.js, which package.json points to, because tsconfig.json doesn't include it. To read JavaScript too, set `allowJs` in that tsconfig and add the files to its `include`, or pass `suss extract` a tsconfig that does with -p.
```

In Python, suss couldn't read a `requirements.txt` whose lines list hashes, such as the ones `pip-compile --generate-hashes` and `uv export` write. It said that it didn't find anything to read in the project. Now it finds the libraries, and running `suss check` there can report findings for the first time ([#1817](https://github.com/nimbuscloud-ai/suss/pull/1817)).

### Performance

A full read of a TypeScript project takes up to 7.5% more CPU instructions than in 0.42.1. The Python and Ruby projects take about the same:

| Project | Billion instructions, 0.42.1 | Billion instructions, 0.42.2 | Change |
|---|---:|---:|---:|
| A Next.js web app | 853 | 917 | +7.5% |
| A second Next.js web app | 946 | 963 | +1.8% |
| A NestJS server | 535 | 542 | +1.4% |
| A larger NestJS server | 2,149 | 2,256 | +5.0% |
| A NestJS GraphQL server | 92.7 | 95.8 | +3.3% |
| A Rails app | 236 | 236 | 0% |
| A FastAPI app | 138 | 138 | -0.4% |

These are full reads with no cache, one for each version of suss. We count instructions instead of time, because other programs running on the machine change the count much less. Peak memory was lower on some of these projects and higher on others, from 19% less to 23% more.

Two kinds of project take much more work to read than in 0.42.1:

- An app that uses `require`, because suss now reads code it used to skip. One Express app takes about twice as many instructions.
- An Express app with hundreds of mounts, because suss compares each middleware with every mount. A project we generated, with 300 mounts and about four middleware on each, takes 38% more. A fix is written for 0.42.3, and with it the same project takes fewer than in 0.42.1.

### Fixes and improvements

**Routes and middleware**

- When two mounts of an Express router have different middleware, each route gets only the middleware on the way to its own path. suss also reads a list of middleware, as in `app.use("/admin", [needUser, needAdmin], orders)`. On a mount whose path suss can't read, the middleware has low confidence ([#1824](https://github.com/nimbuscloud-ai/suss/pull/1824)).
- A FastAPI route that returns `JSONResponse(..., status_code=404)` in one branch and a dict in another now has a 200 for the dict. suss used to leave that status out ([#1823](https://github.com/nimbuscloud-ai/suss/pull/1823)).
- A router that a test file mounts no longer changes the paths of production's routes, in Express ([#1816](https://github.com/nimbuscloud-ai/suss/pull/1816)) and in Python ([#1819](https://github.com/nimbuscloud-ai/suss/pull/1819)). When only tests mount a router, its FastAPI routes don't get a path, and suss says why. Its Express routes get the path written in the router, at low confidence.
- `suss check` no longer reports a `providerContractViolation` error on a ts-rest route, or a Hono route made with `createRoute`, because the handler makes a call suss can't follow ([#1803](https://github.com/nimbuscloud-ai/suss/pull/1803)).

**Calls and values**

- When a name in TypeScript or JavaScript can be one of two functions, as with a `let` that an `if` replaces, suss stops at the call and says that it has more than one possible source. It used to follow the first function as if that were certain ([#1798](https://github.com/nimbuscloud-ai/suss/pull/1798)).
- `suss inspect` says which functions a call such as `HANDLERS[kind](payload)` may run, and marks what it reaches through them as possible ([#1793](https://github.com/nimbuscloud-ai/suss/pull/1793)).
- In Python, the first argument of a call to a `@staticmethod` goes to its first parameter. suss used to read that parameter as `self` ([#1811](https://github.com/nimbuscloud-ai/suss/pull/1811)).
- After `kind = COLUMNS.get(name) or "UNKNOWN"` in Python, suss reads `if kind == "UNKNOWN"` as a test of `kind`. It used to compare `"UNKNOWN"` with itself ([#1820](https://github.com/nimbuscloud-ai/suss/pull/1820)).
- In Python and Ruby, an argument with a default, such as `send(kind or "id")`, is kept as it's written. suss used to record `send("id")` ([#1821](https://github.com/nimbuscloud-ai/suss/pull/1821)).

**Cache and commands**

- A bare `suss check` and the MCP server's `suss_check` now apply the `.sussignore` in your project. They used to ignore it, so a run that failed before can pass now. When a rule isn't valid, suss prints what is wrong with it, where it used to print a stack trace. In a package of a monorepo with its own `package.json`, suss doesn't look for the file above the package ([#1825](https://github.com/nimbuscloud-ai/suss/pull/1825)).
- A run with the cache notices when you change a dependency's version in `package.json`, such as a move from Express 4 to 5 ([#1796](https://github.com/nimbuscloud-ai/suss/pull/1796)).
- In Ruby, when a file starts to define a constant called `ENV`, a run with the cache reads every method that uses it again ([#1806](https://github.com/nimbuscloud-ai/suss/pull/1806)).
- `suss feedback slow` drafts a report about a run that takes too long, and the link to its form. It doesn't post anything ([#1805](https://github.com/nimbuscloud-ai/suss/pull/1805)).

### Known limits

**Wrong findings on code that works.** All four are in 0.42.1 too. The first three are `misreadProviderResponse` errors, which make `suss check` exit 1:

- One handler serves several methods and sends a different status and body for each, such as a 201 for POST and a 200 for GET. A client of one method gets an error about the other method's body. This happens with a Next.js `pages/api` handler, and with a Lambda that has two HttpApi events. When both methods send a 200, the clients can get wrong `unhandledProviderCase` warnings instead.
- A Next.js `proxy.ts` sends a 401, and the route sends a 401 with another body. A client that reads the body from `proxy.ts` gets an error.
- A client function is written on one line. suss uses line numbers to match what the function reads to its branches, so it can mix up the bodies. Put the function on several lines.
- A client puts the test in a variable first, as in `const missing = res.status === 404; if (missing) ...`. It gets an `unhandledProviderCase` warning for the 404, in TypeScript, Python and Ruby. Test the status in the `if`.

If you can't change the code, accept the finding. Put the rule that `suss check` prints under it in a `.sussignore.yml` file next to your `package.json`, with your reason, and run `suss check` again:

```yaml
version: 1
rules:
  - kind: misreadProviderResponse
    boundary: "* /api/orders"
    provider: { transitionId: "handler:response:200:7d1be67" }
    reason: POST and GET send different bodies, and each client reads its own
```

**Old summaries from the cache.** After some edits to a TypeScript project, a run with the cache still uses summaries from before the edit, and nothing in the output tells you. This happens in 0.42.1 too. These are the edits you're most likely to make:

- You change the middleware on an app that mounts a router. For example, after you add `needUser` to `app.use("/orders", needUser, orders)`, the routes in the router's file still don't have its 401.
- You add a call to a function in another file, from a new file or from one you already had.
- You change a path in a tsconfig that the project's own `tsconfig.json` extends.
- You change `main` in the `package.json` of a workspace package.
- You edit a SAM or Serverless template while the MCP server runs. Here, stop the server, delete `.suss/cache`, and start it again.

A few rarer edits have the same problem. In every case, it helps to delete `.suss/cache` and run suss again. In a git worktree, that folder is in the main checkout. 0.42.3 follows soon and fixes this.

**Frameworks.** suss misses these routes and statuses, or gets them wrong. They are in 0.42.1 too, and 0.42.3 works on them. A client that handles one of the statuses in the last column can get a wrong `deadConsumerBranch` warning.

| Framework | Routes that are missing or have a wrong path | Statuses that are missing or wrong |
|---|---|---|
| Fastify | routes in a plugin, `app.register(orders, { prefix })`; `app.route({ ... })` | the 401 from a `preHandler` hook; the 301 in `reply.redirect(url, 301)` |
| Hono | `new Hono().get(...).post(...)`; `new Hono().basePath("/api")`; `app.on([...], path, handler)` | the 401 from `basicAuth`, or from middleware made with `createMiddleware` |
| Express | `app.route("/book").get(...)`; a list of paths or a regular expression as the path; `require("./admin")(app)` in plain JavaScript; the prefix of a sub-app that your own function around `express()` makes | the 500 after `next(err)` |
| Flask-RESTX | `api.namespace(...)`; `api.add_resource(...)` | |
| React Router | `Component:` in a route object; paths in `app/routes.ts`; a child of `path: "/"`, which comes out as `//about` | `data(body, { status: 404 })`, which has a 200 |
| Rails | `to: redirect(...)` | the 401 from `http_basic_authenticate_with`; a 302 on public routes that use `allow_unauthenticated_access`, which they never send |
| FastAPI | two routers made by one function, which get each other's paths | the 401 from `OAuth2PasswordBearer` |
| ts-rest | the prefix in `pathPrefix: "/api"` | |
| NestJS | | what `@UseGuards`, `ParseIntPipe`, `@UseFilters` and middleware added with `forRoutes` send; `@Redirect(url, 301)`, which has a 200 |
| Next.js | | the 401 from `proxy.ts`; the 404 from `notFound()`; the 307 from `redirect()` |

Until then, suss reads these spellings:

- **Express:** a file that exports a router, which the app mounts, and a sub-app made by calling `express()` directly.
- **Flask-RESTX:** `Namespace("todos", path="/todos")` with `api.add_namespace(ns)`.
- **FastAPI:** a separate `APIRouter()` for each router.

Upgrade with `npm install -D @suss/cli@0.42.2`, or run `npx @suss/cli@0.42.2`.

## 0.42.1 (2026-12-21)

0.42.1 reads projects in less time, follows a base class's calls into the methods its subclasses override, and is more careful about which values can come from a response.

### Performance

A full read takes less CPU time than it did in 0.42.0 on every project we timed, between 7% and 23% less:

| Project | CPU, 0.42.0 | CPU, 0.42.1 | Change | Wall time change | Peak memory change |
|---|---:|---:|---:|---:|---:|
| A Next.js web app | 98.0 s | 84.4 s | -13.9% | -15.3% | -8.4% |
| A second Next.js web app | 114.6 s | 92.7 s | -19.1% | -22.3% | -2.5% |
| A NestJS server | 51.8 s | 48.2 s | -7.0% | -6.8% | -15.1% |
| A larger NestJS server | 312.6 s | 240.4 s | -23.1% | -19.4% | +0.1% |
| A NestJS GraphQL server | 10.3 s | 9.5 s | -7.3% | -9.1% | -6.3% |
| A Rails app | 25.0 s | 22.4 s | -10.2% | -13.9% | -2.2% |
| A FastAPI app | 15.9 s | 13.6 s | -14.8% | -21.7% | -11.3% |

These are full reads with no cache, two rounds each, with the two versions taking turns on one machine. A second `suss check` on a project suss has already read takes about as long as before.

suss works out most of what it knows about a codebase, such as which function a call runs, by applying a set of rules to facts it read from the source. 0.42.1 does less bookkeeping each time it applies them ([#1773](https://github.com/nimbuscloud-ai/suss/pull/1773)). On TypeScript projects, it also stopped checking a remembered result again when no file read later could change it ([#1775](https://github.com/nimbuscloud-ai/suss/pull/1775)).

A very large project can still run out of memory. On the largest Rails app we test, `suss extract` stops with `JavaScript heap out of memory` at the 8 GB suss allows itself, in 0.42.0 and in 0.42.1. Two things got it through:

- Run `suss extract` with `--no-cache`. The read finishes within the 8 GB, but suss can't reuse it next time.
- Give it a 16 GB heap, if the machine has the memory. For one read, set `NODE_OPTIONS=--max-old-space-size=16000`. When `suss check` reads the project itself, pass `--read-memory 16000`.

A fix is on the way.

### Calls a base class makes on `this` or `self` reach the subclass's method

A base class often runs the setup and leaves one step for each subclass to fill in. suss gave a call to that step only the base class's own method, and what the subclass does there was cut off from the code that runs it:

```ts
abstract class BaseServer {
  start() {
    this.app.get("/healthz", healthz);
    this.configure();
  }
  protected abstract configure(): void;
}

class Server extends BaseServer {
  protected configure() {
    this.app.use(fallback);
  }
}
```

`fallback` sends a 404 to any request no route took. 0.42.0 didn't connect `app.use(fallback)` to `start`, so `suss inspect` said it runs before the `/healthz` handler:

```
├─ GET /healthz  (express handler | line 3 | wrapped by fallback (src/server.ts))
│      from fallback, before the handler
│        -> 404 { error }
│      from the handler
│        -> 200 { ok }
```

0.42.1 follows `this.configure()` into each override a subclass declares, in TypeScript, Python and Ruby, and knows that `/healthz` is registered before `fallback` ([#1780](https://github.com/nimbuscloud-ai/suss/pull/1780)):

```
├─ GET /healthz  (express handler | line 3)
│      -> 200 { ok }
```

On a large Express server built this way, middleware the base class registers first now applies to the subclass's routes at full confidence, and a fallback registered last no longer applies to the webhook routes registered before it.

An argument passed in such a call reaches the override's parameter too. When a Python base class calls `self.configure("prod")`, suss now reads `mode` as `"prod"` in a subclass's `configure(self, mode)`.

A parameter typed as the base class still reaches only the base class's method, and so does a method the subclass gets from a module it mixes in.

### Values captured from the function around a handler

A React handler often tests something the component set up, such as a ref, between tests of the response:

```tsx
function AdminPanel() {
  const latestIdRef = useRef<string | null>(null);

  async function load(requestedId: string) {
    const response = await fetch(`/api/admin/${requestedId}`);
    if (!response.ok) {
      if (latestIdRef.current !== requestedId) {
        return;
      }
      showError(await response.text());
    }
  }
}
```

When the route behind it sends 400 for two different reasons, 0.42.0 reported that this client treats them the same, at low confidence:

```
[INFO] unhandledProviderCase
  Provider returns status 400 in 2 different situations, and the consumer treats them all the same
  confidence: low, because The consumer's branches for status 400 also test the result of `useRef`, and suss couldn't tell whether that comes from the response
```

The ref was set before `load` ran, so it can't come from the response. suss now records it as `state`, and reports the same finding at full confidence ([#1776](https://github.com/nimbuscloud-ai/suss/pull/1776)). The same goes for a route or a client defined inside a Python app factory.

When `load` may change the value, by writing to it or by passing it to a call suss can't read, suss still says it doesn't know. In a TypeScript project whose dependencies aren't installed, suss can't see the types it needs here, and it records fewer values as `state`.

On the 13 groups of summaries this changed, `check` reports the same findings as before, and four of them went from low to high confidence. If your CI runs `check --confidence high`, a finding it used to leave out can now appear.

### A status that code suss didn't read may have changed

When a TypeScript handler passes its response object to a library before sending it, the library may set the status. suss ignored that and read the status at full confidence:

```ts
app.get("/orders/:id", (req, res) => {
  stampAudit(res); // from a library, and it may set the status
  res.json({ id: req.params.id });
});
```

suss still reads 200 here, now at low confidence, with this reason ([#1777](https://github.com/nimbuscloud-ai/suss/pull/1777)):

```
stampAudit(res) is handed the response before it is sent, and suss didn't read whether it sets the status
```

A finding that compares such a response with your OpenAPI document is low confidence too, and `check --confidence high` leaves it out. This covers Express, Fastify, Hono, Nest and Next. A status your code sets after the library call is still read at full confidence.

When the handler passes the response to a function in your own project, and that function sets the status, suss reads the function but still reports the status as it was before the call. A fix is on the way.

### Requests built first and sent later in Python

`requests` lets you build a request in one place and send it through a session in another. suss didn't read that as a call at all:

```python
session = requests.Session()

def cancel_order(order_id):
    req = requests.Request("POST", f"/orders/{order_id}/cancel")
    response = session.send(req.prepare())
    if response.status_code == 409:
        return None
    return response.json()
```

`cancel_order` is now a client of `POST /orders/{order_id}/cancel`, and suss reads that it handles a 409 ([#1772](https://github.com/nimbuscloud-ai/suss/pull/1772)). When suss can't tell which request a session sends, as in `session.send(session.prepare_request(req))`, it lists the function as a client with no method or path, and that pairs with nothing.

### `suss ask why` on a busy machine

A why question about Python or Ruby code could fail before suss read anything, with a message that blamed the source:

```
suss cannot explain job.on_failure at app/reports.py:17.

The source under /tmp/suss-why-named-store-abdPz7 could not be read as a Python project: Incompatible language version 1507485. Compatibility range 13 through 15.
```

suss loads its Python and Ruby parsers at the same time, and when the two loads overlapped, each started its own copy of the parsing library and one could end up using the other's. The library now starts once, and both parsers wait for it ([#1784](https://github.com/nimbuscloud-ai/suss/pull/1784)). If that start fails, a process that keeps running, such as the MCP server, tries again the next time it parses a file.

### Fixes and improvements

- In Ruby, suss follows a call on what another call returns, as in `new_request(uri).perform`, when every method that call may run returns the same class ([#1780](https://github.com/nimbuscloud-ai/suss/pull/1780)).
- A condition in a route that tests a captured value no longer adds an info finding saying it could not be compared ([#1776](https://github.com/nimbuscloud-ai/suss/pull/1776)).
- For people who write packs, `sentBy` describes a request that a later call sends, and `parts` says which calls set its body, query, headers or auth ([#1772](https://github.com/nimbuscloud-ai/suss/pull/1772)). `words.leavesArgumentsAlone` lists a library's calls that don't change what they are passed ([#1776](https://github.com/nimbuscloud-ai/suss/pull/1776)).
- The inspect-diff Action has a shorter description, which GitHub Marketplace accepts ([#1769](https://github.com/nimbuscloud-ai/suss/pull/1769)).

## 0.42.0 (2026-12-14)

0.42.0 makes the first report suss gives on a project shorter and easier to trust: findings that share a cause print once, each one says how sure suss is, the report lists what suss couldn't read, and a route's statuses follow an exception to the handler that catches it.

### Background

suss records what each route can respond with by walking its handler's paths, then adds what the code around the handler contributes: a middleware that sends 401, a helper that raises, an error handler that turns an exception into a 404. `check` compares that list with every client that calls the route and with any OpenAPI document that describes it. A status missing from the list hides a client that doesn't handle it, and a status the route can't send becomes a finding about code that works.

This release follows an exception from where it's raised to the handler that catches it, whether that's a `catch` in the same function, a `rescue` around the call, or an error handler registered with the framework, and puts the status that handler sends on the route. Where suss can't settle a step, the finding it leads to keeps its severity and is marked low confidence with the reason. Before, suss either left such a finding out or reported it as certain.

### Breaking changes

#### Findings suss used to leave out now count

When suss read one side of a boundary only in part, it used to leave the finding out or print a `lowConfidence` note in its place. Now it reports the finding at its own severity, marked low confidence with the reason, and `--fail-on` counts it ([#1693](https://github.com/nimbuscloud-ai/suss/pull/1693)). A CI run that passed on 0.41.0 can fail on 0.42.0. To gate only on the findings suss is sure of, pass `--confidence high` to `check`, which also leaves the low ones out of the report and says how many it left out. The Claude Code plugin reads `SUSS_SUPERVISOR_CONFIDENCE` and the inspect-diff Action takes a `confidence` input for the same thing.

#### The MCP server's `suss_check` and `suss_boundaries`

`suss_check` returns `groups`, one per shared cause, where it returned `findings`. `total` and `findingCounts` are still there, and it takes a `confidence` argument ([#1693](https://github.com/nimbuscloud-ai/suss/pull/1693)). `suss_boundaries` lists each boundary once and counts distinct boundaries, where it counted pairs ([#1733](https://github.com/nimbuscloud-ai/suss/pull/1733)).

#### For programs that read summaries

The summary format stays at version 7, and every new field is optional. Three changes reach a program that reads summaries:

- A `nullCheck` condition can have `strictly` ([#1728](https://github.com/nimbuscloud-ai/suss/pull/1728)). Validate against this release's JSON schema, since 0.41.0's doesn't allow extra properties there.
- A `service-call` effect leaves out `method` when suss couldn't read the method the call sends ([#1722](https://github.com/nimbuscloud-ai/suss/pull/1722)).
- A FastAPI model's definition key ends in `:request` or `:response`, since a pydantic model can have different keys in each direction ([#1713](https://github.com/nimbuscloud-ai/suss/pull/1713)). A tool that looked a definition up by its old key won't find it.

### Highlights

#### Findings grouped by cause, each with a confidence

A first `check` could print one cause dozens of times, at error, without saying which field differed, and the findings worth acting on got lost among them. `map`, `check` and the MCP server also counted the same findings three different ways. Now a report prints the findings one cause explains once, lists the fields a body differs at, gives each finding a confidence, and counts them with one tally every surface shares ([#1693](https://github.com/nimbuscloud-ai/suss/pull/1693)):

```
[ERROR] providerContractViolation at 3 boundaries
  cause: the code may return null at properties the declared schema marks optional and never null
  boundary: fastapi (http) GET /parcels/{parcel_id}
    Handler returns a body on status 200 that does not match the declared schema: label: the code may return null, and the declared schema says a string, or nothing; weight: the code may return null, and the declared schema says an integer, or nothing
    provider: app/parcels.py::get_parcel (app/parcels.py:12)
    consumer: openapi:openapi.yaml::get_parcel (openapi:openapi.yaml:5)
  ...
  to silence it at all 3, add to the rules in .sussignore.yml:
    - kind: providerContractViolation
      cause: "shape openapi:openapi.yaml null-where-optional"
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  confidence: low, because part of the consumer could not be read, so it may handle this status there
  provider: app/parcels.py::get_parcel (app/parcels.py:12)
  consumer: web/src/parcels.ts::loadParcel (web/src/parcels.ts:3)
  boundary: fastapi (http) GET /parcels/{parcel_id}
────────────────────────────────────────────────────────────
4 findings: 3 error, 1 warning (1 low confidence), 0 info
3 of them come from 1 shared cause, each printed once with the boundaries it reaches.
```

A group prints one `.sussignore` rule that accepts every finding in it, by the transition its outcome comes from or by the new `cause` key. A low-confidence finding prints its reason, such as a condition suss couldn't read or a key whose name it couldn't settle ([#1718](https://github.com/nimbuscloud-ai/suss/pull/1718)). `check --json` adds `counts` and marks each grouped finding with its `group`, and `map` counts boundaries and findings the way `check` does and filters its page by confidence. To start with the findings suss is sure of, pass `--confidence high`. It leaves the low-confidence findings out of `check`, `--at`, `--since`, `--base` and `map`.

#### What suss didn't read

A report used to say a call isn't served, or a field isn't read, without saying which parts of the project suss never looked at. A folder of Vue components, a project deeper than `init` looks, or a library without a pack went unmentioned. Now every read writes down what it didn't read, and `check` lists it after the findings ([#1710](https://github.com/nimbuscloud-ai/suss/pull/1710), [#1711](https://github.com/nimbuscloud-ai/suss/pull/1711), [#1729](https://github.com/nimbuscloud-ai/suss/pull/1729)):

```
$ suss check
Compared 1 boundary.

No findings. Every compared boundary agreed.

Not read (4):
  /work/shop/apps/api/tsconfig.json: the options it takes from @shop/tsconfig/base.json, because that doesn't resolve here. Install the project's dependencies, or point extends at a file that exists.
  apps/web: 1 Vue single-file component, because suss doesn't read that format.
  tools/admin/apps/console: a project the axios pack would read, because init doesn't look that deep. Run `suss init tools/admin/apps/console`.
  apps/api: the code that uses koa, because suss has no pack for koa.
```

`check --json` gives the same parts under `unread`, each with its folder, its files and the sides of a boundary it could be on, and the MCP server's `suss_status` lists the same lines. A partial run that the cache serves reports the same parts a full run does. The checker doesn't use the list yet, and findings and exit codes stay as they were. Working out what no single read can see runs the lookups `init` runs, which adds a few seconds to a `check` on a large monorepo when every read comes from the cache.

#### `suss init` writes suss into agent instruction files

A coding agent had to be told about suss by hand, with instructions pasted from the docs. `suss init --write`, and the interactive `init` when you say yes, now writes a marked block into the instruction files coding agents read ([#1747](https://github.com/nimbuscloud-ai/suss/pull/1747)):

```md
<!-- suss:start -->
## suss

suss checks both sides of each boundary in this repository, such as a route and the code that calls it, or a table and the code that reads and writes it.
...
### What suss reads here

- `apps/api`: express, prisma
- `apps/web`: react, fetch; contract: `apps/api/openapi.yaml` (openapi)

### Not read by suss

- `apps/admin`: Vue single-file components, a format suss doesn't read
<!-- suss:end -->
```

It writes `AGENTS.md`, and also `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md`, `.windsurfrules`, `.cursor/rules/suss.mdc` or an Antigravity plugin's rules when the repository already has that file or its folder. It skips a `CLAUDE.md` or `GEMINI.md` that only points at `AGENTS.md`, and creates `AGENTS.md` when the repository doesn't have any of these files. Running it again rewrites only the text between the markers, even when `suss.json` is already there and left alone. A script that runs `init --write` now changes these files too.

The guided `init` also installs only `@suss/cli`, which includes every pack. It used to add a package for each pack, and npm has some of those only as stale copies or not at all ([#1752](https://github.com/nimbuscloud-ai/suss/pull/1752)).

#### Statuses an error handler sends

A route whose helper throws, in an app whose error handler turns the throw into a status, looked as if it only ever sent 200. suss now follows the throw to the error handler and puts the handler's status on the route ([#1730](https://github.com/nimbuscloud-ai/suss/pull/1730), [#1743](https://github.com/nimbuscloud-ai/suss/pull/1743), [#1748](https://github.com/nimbuscloud-ai/suss/pull/1748), [#1764](https://github.com/nimbuscloud-ai/suss/pull/1764)):

```ts
class NotFound extends Error {
  status = 404;
}

function loadOrder(id: string) {
  const order = orders.get(id);
  if (!order) throw new NotFound(`no order ${id}`);
  return order;
}

const api = express.Router();
api.get("/orders/:id", (req, res) => {
  res.json(loadOrder(req.params.id));
});

app.use("/api", api);
app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ error: err.message });
});
```

```
0.41.0  GET /api/orders/:id  -> 200
0.42.0  GET /api/orders/:id  -> 200
                             -> 404 { error }   when loadOrder throws NotFound
```

In Express, suss reads a thrown error's `status` or `statusCode` and puts it into `res.status(err.status || 500)`. When it can't read the status a throw sets, the 500 is low confidence. Middleware and error handlers reach a route in the order they were registered, through each `app.use` that mounts a router. An uncaught throw gets Express's own 500, and on Express 4 an async route's throw stays a throw unless `express-async-errors`, `express-async-handler` or a `catch` that calls `next(err)` passes it on.

In FastAPI and Flask, a handler registered with `@app.exception_handler`, `add_exception_handler`, `exception_handlers={...}` written in the call, `register_error_handler` or `@bp.app_errorhandler` catches the classes it lists and their subclasses, nearest class first. An `HTTPException` subclass sends the status its constructor passes up.

A status set on a line of its own before the response is sent is kept too, where the response used to come out as the framework's default ([#1745](https://github.com/nimbuscloud-ai/suss/pull/1745)):

```ts
app.get("/coupons/:code", (req, res) => {
  if (!coupons.has(req.params.code)) {
    res.status(404);
    return res.send("no such coupon");
  }
  res.send(coupons.get(req.params.code));
});
```

0.41.0 read both responses as 200. suss now reads a status set this way in Express (`res.status`, `res.statusCode =`, `res.writeHead`), Fastify (`reply.code`, `reply.status`), Next.js pages, Hono (`c.status`), FastAPI (`response.status_code`), Flask (`make_response`) and Rails (`response.status =`, `self.status =`). A NestJS handler that takes a plain `@Res()` gets the status and body it sends through `res`, where suss used to take its return as the response ([#1749](https://github.com/nimbuscloud-ai/suss/pull/1749)).

A handler that sends through a function of its own, such as `sendError(res, 400, "id is required")` written as a statement, used to lose that response, because suss read the helper only when the handler returned its call. suss now follows the response object into any project function it is passed to, up to four calls down, and reads a status the helper writes from its parameter as the value this call passed. In Express and Next.js pages handlers, `pipeline(file, res)` and `file.pipe(res)` read as sends. When the response goes into code suss can't follow, such as a library, and the path ends without a send, the route gets a response suss didn't read, named after that call ([#1760](https://github.com/nimbuscloud-ai/suss/pull/1760)).

A Fastify handler that sends from a callback returns `reply` to tell Fastify to wait, and 0.41.0 read each `return reply` as a 200 with no body. suss now reads `return reply`, `await reply`, `reply.hijack()` and `reply.sent = true` as the reply going out somewhere else, and reads Node's own response at `reply.raw`. A path through one of them that sends nothing gets a response suss didn't read. Next.js pages handlers also read `res.send(body)`, `res.status(n).send(body)` and `res.status(n).end()` ([#1761](https://github.com/nimbuscloud-ai/suss/pull/1761)).

Still not read: FastAPI's `exception_handlers=` when the dictionary is in a variable, a handler registered for a status code such as `@app.exception_handler(404)` catching `abort(404)`, and an Express router mounted inside a function whose parameter isn't typed.

#### A throw reaches the handler that catches it

suss used to treat most throws as the end of the function, even when a `catch`, an `except` or a `rescue` right there would catch them. A client that throws on a failed status inside its own `try` looked as if the failure escaped to its caller ([#1754](https://github.com/nimbuscloud-ai/suss/pull/1754)):

```ts
export async function loadInvoice(id: string): Promise<Invoice | null> {
  try {
    const res = await fetch(`/api/invoices/${id}`);
    if (!res.ok) {
      throw new Error(`status ${res.status}`);
    }
    return await res.json();
  } catch {
    return null;
  }
}
```

Now the throw goes into the `catch`, and `loadInvoice` returns null when `!res.ok`. A call written after the throw in the `try` no longer counts on the path through the `catch`, which used to put a success toast on the path where the request failed. The same change runs through all three languages:

- A `try` with several `except` clauses, or a Ruby method with its own `rescue`, keeps every handler and the `else`. A Rails action with a method-level `rescue` used to come out as always sending the rescue's status ([#1717](https://github.com/nimbuscloud-ai/suss/pull/1717)).
- A `rescue` or `except` around a call catches what the helper raises before `rescue_from` or an app-wide handler sees it ([#1724](https://github.com/nimbuscloud-ai/suss/pull/1724)).
- `raise e` raises again the class the clause lists, or any class under it, and a handler for a subclass may catch it ([#1750](https://github.com/nimbuscloud-ai/suss/pull/1750)).
- Rails reads the classes in `rescue_from *HTTP_ERRORS` and `rescue *ERRORS`, where it took such a handler to catch anything ([#1724](https://github.com/nimbuscloud-ai/suss/pull/1724), [#1758](https://github.com/nimbuscloud-ai/suss/pull/1758)). A controller finds the parents of an exception class defined anywhere in the project, such as `lib/errors.rb` ([#1751](https://github.com/nimbuscloud-ai/suss/pull/1751)).

ActiveRecord's `transaction`, `with_lock` and `create_or_find_by` stop a `Rollback` raised in their block, and so does ActiveSupport's `suppress(KeyError) { ... }`. `find_or_create_by` does from ActiveRecord 7.2, which suss reads from `Gemfile.lock` ([#1757](https://github.com/nimbuscloud-ai/suss/pull/1757)):

```ruby
class TransfersController < ApplicationController
  rescue_from ActiveRecord::ActiveRecordError do
    head :conflict
  end

  def create
    Transfer.transaction do
      @transfer = Transfer.create(transfer_params)
      raise ActiveRecord::Rollback if params[:dry_run]
    end
    head :created
  end
end
```

`create` sends 201 whether or not the block raises, and doesn't send the 409. Still not read: a bare `raise` inside a `rescue`, which doesn't say a class, and a `Rollback` raised in a model callback that `save` or `update` runs.

#### FastAPI bodies and OpenAPI documents

suss took each pydantic attribute's name as its key. A model with `alias_generator=to_camel` then disagreed with the TypeScript client that reads `trackingCode`. It also read `response_model` only when it was a bare name. Now each model is read with the keys pydantic sends in a response and accepts in a request, and what the handler returns is read the way the route's response model sends it ([#1713](https://github.com/nimbuscloud-ai/suss/pull/1713)):

```python
class ApiModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)

class Shipment(ApiModel):
    tracking_code: str
    weight_grams: int | None = None
    internal_note: str = Field(exclude=True)

@app.get("/shipments", response_model=list[Shipment])
def list_shipments():
    shipments = load_shipments()
    return shipments
```

```
0.41.0  GET /shipments  -> 200 shipments
0.42.0  GET /shipments  -> 200 [Shipment]
        Shipment:response  { trackingCode: text, weightGrams: integer | null }
```

A FastAPI `JSONResponse` sends its `content`, and a returned dict whose fields come from locals gets their values, such as `"done" | "pending"` for a status set in an `if` ([#1721](https://github.com/nimbuscloud-ai/suss/pull/1721)). When the project writes its own alias generator, which suss doesn't run, a finding about one of those keys is low confidence with that reason ([#1718](https://github.com/nimbuscloud-ai/suss/pull/1718)).

OpenAPI 3.0 ignores every key written beside a `$ref`, which means a 3.0 document can't say that a field written as a bare `$ref` may be null, and FastAPI writes an optional nested model that way. suss took it to mean never null and reported every handler that returns null there. Now suss leaves null unstated in those places, and in a Swagger 2.0 schema without `x-nullable`, and `suss inspect` prints `null (unstated)`. A 3.1 type list is a union, a required `readOnly` field is optional in a request, and a required `writeOnly` field is optional in a response ([#1714](https://github.com/nimbuscloud-ai/suss/pull/1714)).

A client that read a field under a nullable object or a `oneOf` got a warning with a blank field name, `Consumer reads  on status 200`. Now suss checks each variant: a field every variant has is covered, a field missing from every variant is reported, and a field only some have is low confidence unless the client's tests leave only the variants that have it. A read off a value the provider allows to be null, when the client doesn't check for null first, is a new `misreadProviderResponse` error at low confidence ([#1716](https://github.com/nimbuscloud-ai/suss/pull/1716), [#1728](https://github.com/nimbuscloud-ai/suss/pull/1728)).

Still not read: query models taken through `Depends`, and a returned local that comes from a method returning a `Response`, which suss takes for the response model.

#### Report a problem from where suss runs

suss's output didn't say where to report a wrong finding or a crash. `suss feedback` drafts a report and prints a link to the GitHub form for it, for a wrong finding, a missed bug, a library suss doesn't have a pack for, or a crash ([#1755](https://github.com/nimbuscloud-ai/suss/pull/1755)). A crash now ends with the link:

```
Error: Cannot read properties of undefined (reading 'transitions')
    at ...

This looks like a bug in suss. Report it with the error above. Nothing is posted until you submit the form: https://github.com/nimbuscloud-ai/suss/issues/new?template=crash.yml&title=Crash%3A+&version=0.42.0&node=22&os=macOS
```

`check` prints one line after its findings with the form for a wrong finding. A run that doesn't pair anything, a project that doesn't match a pack, and an `ask` that needs a library suss doesn't have a pack for offer a support request, after a search of the existing requests to vote on. The MCP server has a `suss_feedback` tool, and the Claude Code plugin and the inspect-diff Action print the same links. suss doesn't post anything. A link fills in only values from lists suss keeps, such as its version, the OS family and a library one of its packs reads. It never fills in a path, a route or an identifier from your code.

#### `inspect --at` and help for one command

`suss inspect` printed every summary in the project, thousands of lines on a large app, and you couldn't ask it for one route. `inspect --at` takes the targets `check --at` and `ask` take: a route, a file, a file and line, a function, a table or a summary id ([#1698](https://github.com/nimbuscloud-ai/suss/pull/1698)):

```
$ suss inspect --at "GET /users/{id}"
src/routes/users.ts
└─ GET /users/{id}  (express handler | line 17)
       if  !req.params.id
         -> 400 { error }
       elif  !db.findById()
         -> 404 { error }
           + db.findById
       else
         -> 200 { id, name, role }
           + db.findById

1 summary.
```

A bare `inspect` that prints more than 300 lines ends with a line pointing at `--at`. `suss <command> --help` prints that command's usage and flags, where it printed the whole manual, and `suss --help` still prints everything. The help now agrees with the reference pages, which it didn't for most commands ([#1701](https://github.com/nimbuscloud-ai/suss/pull/1701), [#1712](https://github.com/nimbuscloud-ai/suss/pull/1712)).

#### Docs for building a pack

`@suss/recognize`, the library the built-in packs are written with, has a Build a pack section in the docs ([#1735](https://github.com/nimbuscloud-ai/suss/pull/1735)). It walks through a pack for a made-up key-value client, from the declaration to `suss inspect` output, then gives a page for each kind of call (storage and SQL, HTTP requests, messages, invocations, callbacks, runtime reads) with TypeScript, Python and Ruby examples, and pages on route tables and on testing a pack:

```ts
const CALLS = storageCalls({
  system: "stash",
  client: declaredBy("stash-kv"),
})
  .methods({
    get: { kind: "read", selector: { at: 0 } },
    hset: { kind: "write", selector: { at: 0 }, fields: { at: 1 } },
  })
  .container(bucketOf)
  .example('stash.get("ticket:42")');
```

#### Performance

0.42.0 extracts 6 to 17% slower than 0.41.0. Most of the difference comes from features in this release: following a throw to the error handler that turns it into a status ([#1730](https://github.com/nimbuscloud-ai/suss/pull/1730)), reading a local by every write that reaches it ([#1744](https://github.com/nimbuscloud-ai/suss/pull/1744)), and keeping a function's own parameters as inputs when a summary traces where a value comes from ([#1753](https://github.com/nimbuscloud-ai/suss/pull/1753)).

Before the release, the first and third of those cost far more than they do now. The first evaluated every argument of every project error a handler throws, running the code before each throw to do it. On a large NestJS server that added about 70 s. Now suss evaluates only the arguments a status field reads, and reads enum members and options made of literals without running anything. The third ran a function's statements again for every literal it traced. Those runs are now remembered. Both fixes write the same summaries as before ([#1762](https://github.com/nimbuscloud-ai/suss/pull/1762), [#1763](https://github.com/nimbuscloud-ai/suss/pull/1763)).

These are CPU times (user plus sys) for `suss extract`, on one machine, with each version run in turn:

| Project | 0.41.0 | 0.42.0 |
|---|---:|---:|
| A large public NestJS server with TypeORM, 8 GB heap | 266.1 s | 306.6 s |
| A public NestJS server with TypeORM | 43.8 s | 51.3 s |
| A public Next.js app | 86.8 s | 95.6 s |
| A public Next.js app with Prisma | 108.4 s | 114.4 s |
| A public NestJS GraphQL server with Prisma | 9.5 s | 10.1 s |
| A public Rails app | 23.1 s | 24.8 s |
| A public FastAPI app | 14.7 s | 15.6 s |

Without a `suss.json`, a bare `suss check` on a monorepo is faster, because `init` reads the workspace once for each package's dependencies ([#1729](https://github.com/nimbuscloud-ai/suss/pull/1729)). On a public TypeScript monorepo with 28 packages, a second `check` on a warm cache took 67.6 s of wall time on 0.41.0 and takes 17.5 s on 0.42.0.

With a `suss.json`, a second `check` is slower. To write the "Not read" list, `check` now looks through the workspace for what the file leaves out, which 0.41.0 didn't do. On the same monorepo that change took the check from 11.2 s to 18.2 s.

The cache format changed ([#1711](https://github.com/nimbuscloud-ai/suss/pull/1711)), and the first run after upgrading reads every file again.

### Fixes and improvements

#### Findings and pairing

- When a route returns one status in several situations, a client test that can't depend on the response, such as a prop or component state, no longer counts as telling them apart. Where suss used to say it couldn't compare them, `unhandledProviderCase` now says the client treats them all the same, at low confidence when suss can't tell whether a test reads the response ([#1746](https://github.com/nimbuscloud-ai/suss/pull/1746)).
- A request whose options suss can't read, such as `fetch(url, load())`, no longer counts as a GET. It pairs with the route at its path when one method is served there, with every finding on it at low confidence, and otherwise it's listed under `unchecked.routes`. In Python and Ruby a call whose method suss can't read now gives a client, where before it didn't give one ([#1722](https://github.com/nimbuscloud-ai/suss/pull/1722)).
- A request whose base URL comes from a name suss can't read, such as a constant set from `ENV.fetch("RELAY_URL", "")`, is marked as having an unread host. suss used to take the empty default and compare the call with the app's own routes ([#1676](https://github.com/nimbuscloud-ai/suss/pull/1676)).
- A Python or Ruby route, which doesn't belong to a workspace, no longer takes a call away from another service that serves the same path. A route a deployment template declares pairs together with the handler it points at, and a React Router route no longer decides which service a call goes to ([#1692](https://github.com/nimbuscloud-ai/suss/pull/1692)).

#### Every language

- A call written under a guard, such as a Ruby modifier `if`, an `else`, an `except` or a `finally`, keeps that guard. In Ruby, `check_response(resp) if strict` used to raise on every path, and `update!(...) if params.key?(:email)` ran on every request ([#1715](https://github.com/nimbuscloud-ai/suss/pull/1715)).
- A parameter that one caller fills with something suss can't read no longer settles on what the other callers pass. A status, URL or condition that came from the other callers is left open ([#1759](https://github.com/nimbuscloud-ai/suss/pull/1759)).
- When a summary traces a value to where it comes from, a function's own parameter stays an input. suss used to take the one call in the project as what every caller passes, as in `Order.create(admin: !!flag)` called once with `false` ([#1753](https://github.com/nimbuscloud-ai/suss/pull/1753)).

#### TypeScript

- A local written more than once is read by what its writes leave. `let status = "pending"; if (paid) status = "done";` sends `"done"` or `"pending"`, where suss said `"pending"` at full confidence. A parameter a function writes again is no longer taken as what its caller passed ([#1706](https://github.com/nimbuscloud-ai/suss/pull/1706), [#1744](https://github.com/nimbuscloud-ai/suss/pull/1744)).
- A destructuring that renames or nests, such as `const { id: label } = row` or `const { data: session } = useSession()`, reads the property it takes, where suss read the property named after the local ([#1700](https://github.com/nimbuscloud-ai/suss/pull/1700)).
- A `switch` without a `default` no longer makes the code after it look unreachable, which marked a route's 404 as one that can never happen ([#1702](https://github.com/nimbuscloud-ai/suss/pull/1702)).
- An array built with a spread, such as `[...byId.values()]`, has the items the spread adds, where it had the iterator as its item ([#1684](https://github.com/nimbuscloud-ai/suss/pull/1684)).
- NestJS: a handler that takes a plain `@Res()` gets the status and body it sends through `res`, and `res.redirect(url)` keeps its 302 under a route status. A handler that passes `res` to a helper gives a response whose status suss couldn't read, at low confidence ([#1749](https://github.com/nimbuscloud-ai/suss/pull/1749)).

#### Python

- A test of a list or a dict that something else may have filled, such as `errors` after `first, second = check_rows(rows, errors)`, is left open. suss used to mark the branch as one that can't run, which dropped the route's 400 ([#1708](https://github.com/nimbuscloud-ai/suss/pull/1708)).
- FastAPI: `include_router(make_router(), prefix="/api")` follows the function to the router it returns, and a route decorated on a helper's router parameter, where two places call the helper, is served under each router ([#1678](https://github.com/nimbuscloud-ai/suss/pull/1678), [#1680](https://github.com/nimbuscloud-ai/suss/pull/1680)).

#### Ruby and Rails

- A method whose result another call is made on, such as `connection` in `connection.exec_params(...)`, is followed, and its environment reads and database calls show up ([#1726](https://github.com/nimbuscloud-ai/suss/pull/1726)).
- The arms of a `respond_to` block exclude each other, and a call in the `html` arm no longer shows up on the `json` response. `format.any(:html, :atom)` is a named arm, where suss took it for the catch-all and dropped the arm after it ([#1727](https://github.com/nimbuscloud-ai/suss/pull/1727)).
- A project `scope` and `where.not` return the model's relation, and `Asset.ready.find(id)` is an `Asset`. A method that `define_method` creates from a class method, such as a concern's `class_methods` macro, is followed ([#1731](https://github.com/nimbuscloud-ai/suss/pull/1731)).
- A body field that falls back over a value suss can't read, such as `ENV["REGION"] || "us"`, `ENV.fetch("REGION", "us")` or `params[:region] || "us"`, is `unknown` or `"us"`, where it was `"us"` alone ([#1719](https://github.com/nimbuscloud-ai/suss/pull/1719)).
- `ENV["X"].present?` and `.blank?` count as code that handles the variable being unset, as `if ENV["X"]` already did ([#1742](https://github.com/nimbuscloud-ai/suss/pull/1742)).
- A bare call no longer goes to a `def` written inside a block, such as a helper inside `RSpec.describe ... do` that happened to share a model method's name ([#1720](https://github.com/nimbuscloud-ai/suss/pull/1720)).

#### CLI, init and MCP

- The text suss prints and stores is reworded in plainer sentences, in the CLI, finding descriptions, the MCP tools, the map page and the plugin. JSON keys, rule ids, cause keys and finding kinds are the same, and `.sussignore` rules still match ([#1709](https://github.com/nimbuscloud-ai/suss/pull/1709)).
- `suss init` reads a monorepo's workspace once for each package's dependencies, where it read it again for every lookup, which made it several times faster on a large monorepo before an install ([#1729](https://github.com/nimbuscloud-ai/suss/pull/1729)).
- Two MCP servers of different versions on one repository no longer crash `suss_status` ([#1733](https://github.com/nimbuscloud-ai/suss/pull/1733)).
- For pack authors: a pack declaration can state the sides of boundaries it reads with `sides`, which the Not read list uses. Terminals gain `statusWrites` and `sendsWrittenStatus`, Ruby packs `suppressingCalls`, and request packs `leavesArgumentsAlone`. All of them are optional ([#1710](https://github.com/nimbuscloud-ai/suss/pull/1710), [#1745](https://github.com/nimbuscloud-ai/suss/pull/1745), [#1757](https://github.com/nimbuscloud-ai/suss/pull/1757), [#1722](https://github.com/nimbuscloud-ai/suss/pull/1722)).

#### Docs

- The guides, reference and theory pages are reworded the way people talk, with plain headings, tables for reference and shorter paragraphs. Each CLI reference page opens with a run and a flag table. The findings catalog and the pack patterns reference are split into a page per category, and old links still go to the right heading ([#1683](https://github.com/nimbuscloud-ai/suss/pull/1683), [#1687](https://github.com/nimbuscloud-ai/suss/pull/1687), [#1689](https://github.com/nimbuscloud-ai/suss/pull/1689), [#1690](https://github.com/nimbuscloud-ai/suss/pull/1690), [#1694](https://github.com/nimbuscloud-ai/suss/pull/1694), [#1695](https://github.com/nimbuscloud-ai/suss/pull/1695), [#1696](https://github.com/nimbuscloud-ai/suss/pull/1696), [#1697](https://github.com/nimbuscloud-ai/suss/pull/1697), [#1699](https://github.com/nimbuscloud-ai/suss/pull/1699), [#1701](https://github.com/nimbuscloud-ai/suss/pull/1701), [#1712](https://github.com/nimbuscloud-ai/suss/pull/1712), [#1736](https://github.com/nimbuscloud-ai/suss/pull/1736), [#1737](https://github.com/nimbuscloud-ai/suss/pull/1737), [#1738](https://github.com/nimbuscloud-ai/suss/pull/1738), [#1739](https://github.com/nimbuscloud-ai/suss/pull/1739), [#1741](https://github.com/nimbuscloud-ai/suss/pull/1741)).
- A Map page links to the example maps, the README and quickstart open with `npx @suss/cli check`, and the agent setup page and suss.sh/setup.md have an Antigravity tab ([#1681](https://github.com/nimbuscloud-ai/suss/pull/1681), [#1732](https://github.com/nimbuscloud-ai/suss/pull/1732), [#1734](https://github.com/nimbuscloud-ai/suss/pull/1734), [#1740](https://github.com/nimbuscloud-ai/suss/pull/1740)).

#### Go, Rust and gRPC

- Groundwork for Go, Rust and gRPC is in: a parser and project reader for Go and for Rust, the route table forms their routers use, and an `rpc` boundary. suss doesn't run the Go or Rust adapters yet and doesn't publish them, and the four gRPC packs (`grpc-js`, `connect`, `grpcio`, `grpc-ruby`) don't read anything yet ([#1677](https://github.com/nimbuscloud-ai/suss/pull/1677), [#1678](https://github.com/nimbuscloud-ai/suss/pull/1678), [#1679](https://github.com/nimbuscloud-ai/suss/pull/1679), [#1680](https://github.com/nimbuscloud-ai/suss/pull/1680), [#1682](https://github.com/nimbuscloud-ai/suss/pull/1682), [#1691](https://github.com/nimbuscloud-ai/suss/pull/1691), [#1703](https://github.com/nimbuscloud-ai/suss/pull/1703), [#1704](https://github.com/nimbuscloud-ai/suss/pull/1704), [#1705](https://github.com/nimbuscloud-ai/suss/pull/1705), [#1707](https://github.com/nimbuscloud-ai/suss/pull/1707), [#1756](https://github.com/nimbuscloud-ai/suss/pull/1756)).

## 0.41.0 (2026-11-30)

0.41.0 finds more of the places where a client and a server disagree: a call to a route its service no longer serves, a response field the client reads that the route never sends, requests that used to be folded into another request or made through a generated client, and statuses a route sends from the helpers it calls.

### Background

suss reads each side of an HTTP boundary on its own. On the server it records each route and the responses it can return. On the client it records each request, with its method, host and path, and the fields the code reads from the response. `suss check` then pairs each request with the route that serves it and compares the two. A request suss cannot pair, or one it recorded wrongly, is never compared with anything, so a mistake on either side of it goes unreported.

This release adds a finding for a request that pairs with nothing because the route it calls is gone. It reads response fields in the ways TypeScript, Python and Ruby code usually reads a body, where before it read only two of them. And it gives each request a function makes a client of its own, so more requests pair and get checked.

### Breaking changes

#### Ids of clients in a function that makes more than one request

A function that makes more than one request used to give one client, and now gives one per request, whether a branch picks the request or the function sends two in a row ([#1659](https://github.com/nimbuscloud-ai/suss/pull/1659), [#1661](https://github.com/nimbuscloud-ai/suss/pull/1661)). Each of those clients has the request after its name, after the workspace and file as before (`app::lib/sprocket.ts::saveSprocket#POST /api/sprockets`):

```
0.40.1  saveSprocket
0.41.0  saveSprocket#PATCH /api/sprockets/{id}
        saveSprocket#POST /api/sprockets
```

A script that passes the old id to `suss ask` or `suss inspect` needs the new spelling, and a run directory saved for `check --since` shows those clients as changed once. A finding still gives the consumer as `file::name`, so a `.sussignore` rule on `consumer.summary` keeps matching.

#### For pack authors

A pack config's `readFromProject` now returns `{ values, from }`, where `from` says which file each value came from, so `suss init` can tell the user where it found the database ([#1651](https://github.com/nimbuscloud-ai/suss/pull/1651)). A pack outside this repo that implements it needs the same change.

### Highlights

#### A call to a route its service does not serve

Rename a route and leave a client on the old path, and every call gets a 404. suss used to list that client as unpaired and say nothing else. Now `check` reports it as an error when it can be sure nothing in the service takes the call ([#1660](https://github.com/nimbuscloud-ai/suss/pull/1660)):

```ts
// app/api/orders/[id]/totals/route.ts, renamed from summary
export async function GET(_request: Request, context: { params: { id: string } }) {
  return NextResponse.json({ id: context.params.id, total: 42 });
}

// lib/panel.ts, still calling the old path
export async function loadSummary(id: string) {
  const res = await fetch(`/api/orders/${id}/summary`);
  return (await res.json()).total;
}
```

```
[ERROR] restMethodOnUnknownPath
  loadSummary calls GET /api/orders/{id}/summary, and shop, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.
  consumer: lib/panel.ts::loadSummary (lib/panel.ts:1)
  service: shop, 1 route read
  boundary: fetch (http) GET /api/orders/{id}/summary
```

A wrong error here would fail a run on working code, so suss reports a call only when it settled which service the call goes to, read the whole URL, and read everything in that service that can respond to a request. That last part covers more than the route table. The Next.js, Express, Rails, FastAPI and flask-restx packs now record what else their framework serves: pages, public and static files, rewrites and redirects, mounts, proxies, and middleware that responds on its own. Anything a pack cannot read counts as serving every path, and the call is not reported.

Today that leaves most services unchecked:

- **Rails apps are not checked.** Nearly every Rails app calls `Bundler.require`, which lets any gem add routes or middleware, and the gems are not in the code suss reads.
- **Most Next.js apps are not checked.** A `next.config` wrapped in a plugin call such as `withSentryConfig`, or built by a function, can add rewrites suss does not see.
- **A host written out is not checked.** suss settles the service only for a relative URL, which goes to the service whose own code makes the call, or for a base URL a deployment file sets, such as a Worker's `wrangler.toml` or a Lambda's `serverless.yml`. A call to `http://api:4000` is left alone.
- **An app kept on an object is not checked**, such as `this.app = express()` or `self.app = FastAPI()`, and neither is one handed to a library call the pack does not know, such as `Instrumentator().expose(app)`.
- **A service whose route paths read from configuration is not checked**, such as `` app.get(`${process.env.ROOT}/health`, h) ``, `app.use(settings.basePath, orders)` or a Rails `scope ENV.fetch("BASE_PATH")`. suss cannot know the deployed base, so it cannot say a call to `/shop/health` misses ([#1672](https://github.com/nimbuscloud-ai/suss/pull/1672), [#1673](https://github.com/nimbuscloud-ai/suss/pull/1673)). One form still slips through: a path that falls back to a default when the setting is missing, such as `` `${process.env.ROOT ?? ""}/health` `` or `ENV.fetch("ROOT", "")`, reads as the default, so a call through the deployed base can be reported. If you hit it, `.sussignore` takes the finding until a later release reads the base.

On the 24 public apps we test first runs against, 35 services serve REST routes, suss reads 2 of them in full, and it reports nothing, which is right, since none of their calls goes to a missing route. When we renamed a route in four public Next.js apps and left the client on the old path, suss reported none of the four, for the reasons above. `check --json` lists every call it could not check under `unchecked.routes`, with the reason, and the text report lists them too, so you can see which calls were checked and which were left alone.

#### Reading a field the response does not have

`misreadProviderResponse` reports a client that reads a field the route never sends. It used to see reads only through a TypeScript `.then` chain and axios's `{ data }`, which left out most code ([#1656](https://github.com/nimbuscloud-ai/suss/pull/1656)). Now it follows the body through whatever names the code gives it, in all three languages:

```ts
const res = await fetch(`/orders/${id}`);
const order = await res.json();
return order.customerName;            // the route no longer returns customerName
```

```python
order = requests.get(f"{BASE}/orders/{order_id}").json()
return order["customer_name"]
```

```ruby
JSON.parse(Faraday.get("#{BASE}/orders/#{id}").body)["customer_name"]
```

```
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "customerName", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: src/api.ts::get (src/api.ts:13)
  consumer: src/orderPanel.ts::loadOrder (src/orderPanel.ts:1)
  boundary: express (http) GET /orders/:id
```

TypeScript also counts a destructured body and a project helper that returns `res.json()`, Python counts `.get("customer_name")`, and Ruby counts `fetch` and `dig`. This finding is an error, so suss reads each status test the way round it is written: a read in the `else` of `res.status === 200`, or after `if (res.ok) return`, never runs on a 200 and is not judged against the 200 body. A field the code tests before reading, such as `if (body.error)`, is never reported.

#### Each request a function makes is checked

A function that picks its request with a branch came out as one client with no method or path, so it paired with nothing ([#1659](https://github.com/nimbuscloud-ai/suss/pull/1659)):

```ts
export async function saveSprocket(sprocket: { id?: string; name: string }) {
  const target = sprocket.id
    ? { method: "PATCH", url: `/api/sprockets/${sprocket.id}` }
    : { method: "POST", url: "/api/sprockets" };
  const res = await fetch(target.url, { method: target.method });
  return res.json();
}
```

```
0.40.1  saveSprocket                            GET null, pairs with nothing
0.41.0  saveSprocket#PATCH /api/sprockets/{id}  when sprocket.id
        saveSprocket#POST /api/sprockets        when !sprocket.id
```

The same works for Python and Ruby, where a method picked in a branch used to make no client at all. On a public Next.js app this took REST pairs from 149 to 160, and every new pair was checked against the source. `suss ask "what calls POST /api/links"` there now lists the form that submits it, where before it said nothing calls the route.

A TypeScript function that sends two requests one after the other used to give one client, so the second request was never paired or checked ([#1661](https://github.com/nimbuscloud-ai/suss/pull/1661)):

```ts
export async function saveOrder(order: Order) {
  await fetch("/api/orders", { method: "POST", body: JSON.stringify(order) });
  await fetch(`/api/orders/${order.id}/notify`, { method: "POST" });
}
```

Now it gives `saveOrder#POST /api/orders` and `saveOrder#POST /api/orders/{id}/notify`. Python and Ruby already gave two clients here. On a public Next.js app 11 functions were read as one client while making more than one request, and on a public Next.js monorepo 7. Each now gives a client per request, which added 1 REST pair on the first app and 4 on the second, each checked against the source.

#### Ask how a helper is used

`suss ask "how is <unit> used"` is a new question ([#1648](https://github.com/nimbuscloud-ai/suss/pull/1648)). It takes a helper, a class, a file or a boundary, and lists every call into it, grouped by what each call passes, with the callers and the routes and jobs that reach each one. For an HTTP helper that sends whatever method it is given, each call lands with the request it makes, read from its argument or from the parameter's default ([#1650](https://github.com/nimbuscloud-ai/suss/pull/1650), [#1657](https://github.com/nimbuscloud-ai/suss/pull/1657)):

```ruby
def fetch(url, body = nil, verb: :get)
  uri = URI.parse(url)
  host = Net::HTTP.new(uri.host, uri.port)
  if verb == :get
    host.get(uri.path)
  elsif verb == :delete
    host.request(Net::HTTP::Delete.new(uri.path))
  else
    host.post(uri.path, body)
  end
end
```

```
$ suss ask "how is HttpClient.fetch used"
app/http_client.rb::HttpClient.fetch (app/http_client.rb:9) makes service calls (net-http). 4 calls from 1 file go into it.

  Through  sends                         calls  passes
  fetch    could be GET, DELETE or POST  1      verb
  fetch    DELETE                        1      "delete"
  fetch    GET                           1      "get" by default
  fetch    POST                          1      "post"
```

To make this work, summaries now record a parameter's default, and a client records which of its function's parameters its method and host came from, under a new optional `bindingFrom` field. The summary format stays at version 7.

#### `suss init` sets up the database packs

A Rails app that checks in only `config/database.yml.sample`, or a FastAPI app with `psycopg` in `pyproject.toml`, used to get no database pack from `suss init`, so `map` showed no tables. init now works out the database from the library's settings, then a `DATABASE_URL` in an environment file, then the driver in the manifest, and says which it used ([#1651](https://github.com/nimbuscloud-ai/suss/pull/1651)). On a public Rails app `map` went from 0 tables to 31, and on the FastAPI template from 0 to 2.

init also says what no command it printed will read, and prints the setup steps once for a monorepo, so the report on a public Next.js monorepo went from 272 lines to 31:

```
  ! Source suss does not read
    <the Vue client, four folders down>
      init does not look for projects this deep, and axios would read it; run `suss init <that folder>`
      428 Vue single-file components, a format suss does not read
```

#### Clients that OpenAPI generators write

A frontend that calls its backend through a client generated from the backend's OpenAPI document paired with nothing, because suss did not know the generated code made requests. Now it reads clients written by hey-api and openapi-fetch, and orval's axios output already read through the axios pack ([#1671](https://github.com/nimbuscloud-ai/suss/pull/1671)):

```ts
// src/client/sdk.gen.ts, as @hey-api/openapi-ts writes it
export class HarvestService {
  public static recordHarvest(options: Options<RecordHarvestData>) {
    return (options.client ?? client).put({
      url: "/orchards/{orchardId}/harvests/{season}",
      ...options,
    });
  }
}
```

`recordHarvest` is now a client of `PUT /orchards/{orchardId}/harvests/{season}`, and pairs with the FastAPI route that serves it. On public apps that use these generators:

| App | Generator | Client pairs, 0.40.1 | 0.41.0 |
|---|---|---:|---:|
| a FastAPI and React template | hey-api | 0 | 23 |
| a FastAPI app with a Vite frontend | hey-api | 47 | 112 |
| a FastAPI flashcards app | hey-api, older SDK | 0 | 40 |
| a FastAPI and Next.js template | hey-api, older SDK | 0 | 19 |
| an agent platform | openapi-fetch | 4 | 192 |

Every new pair was checked against the source. A generated function returns the response to its caller, so suss now asks the caller, not the generated function, to handle each status. A copy of the result such as `{ ...result, data }` counts as handing it back for openapi-fetch, hey-api and axios, whose results are plain objects. Still not read: hey-api's class SDK that keeps its client on `this`, `response.ok` on an openapi-fetch result, and orval's fetch output, whose query string makes the path unreadable.

#### A status a helper raises reaches the route that calls it

suss used to read a route's own body and nothing it called, so a FastAPI route whose helper raises `HTTPException(404)` looked as if it never sent 404 ([#1670](https://github.com/nimbuscloud-ai/suss/pull/1670)):

```python
def _find_orchard(orchard_id: str):
    orchard = ORCHARDS.get(orchard_id)
    if orchard is None:
        raise HTTPException(404, "no orchard")
    return orchard

@app.get("/orchards/{orchard_id}")
async def read_orchard(orchard_id: str):
    return _find_orchard(orchard_id)
```

A client that tests for that 404 was reported as a `deadConsumerBranch`, a branch the server never takes. Now the route sends the 404 its helper raises, and so does a NestJS route whose service throws `NotFoundException`, and a Rails action whose helper raises `ActiveRecord::RecordNotFound` or an exception a `rescue_from` handler catches. On a public agent platform 13 false `deadConsumerBranch` warnings are gone.

On a public NestJS app, `providerContractViolation` errors went from 52 to 211. Its services throw `BadRequestException`, `UnauthorizedException` and the like, and the OpenAPI document it generates lists none of them, which is the same finding the app already got for exceptions its controllers throw. One of the new errors is wrong: the route catches everything around the service call and returns a redirect. A call inside a `try` that catches is still read as if the helper's raise reaches the route. Reading these raises costs Ruby some memory: a public Rails app's peak went from 2.71 GB to 2.98 GB.

#### suss in the MCP registry, and an Agent Skill

Using suss from a coding agent meant copying setup from the docs. Now each release lists it where agents look for tools ([#1662](https://github.com/nimbuscloud-ai/suss/pull/1662)):

- The MCP server `@suss/mcp` is in the official MCP registry as `io.github.nimbuscloud-ai/suss`, so a host that reads the registry can install it by name.
- A suss Agent Skill, in `skills/suss/SKILL.md` and inside the Claude Code plugin, tells an agent when to ask suss (before changing something other code depends on, after an edit that crosses a boundary, before opening a pull request) and what to run, through the MCP tools or the CLI.
- suss.sh/setup.md is a prompt you can hand an agent to set suss up in a repository. Each agent's prompt now ends with a CI step and a report of what it set up, and the setup page has a Windsurf tab.

#### Performance

0.41.0 reads most projects as fast as 0.40.1, and a NestJS server and a Rails app about 6 to 8% slower:

| Project | 0.40.1 | 0.41.0 |
|---|---:|---:|
| cal.com (TypeScript) | 101.8 s | 98.8 s |
| dub (TypeScript) | 124.5 s | 120.9 s |
| tooljet (TypeScript, NestJS) | 46.3 s | 50.1 s |
| hoppscotch (TypeScript) | 10.4 s | 10.8 s |
| twenty's server (TypeScript, NestJS) | 352.9 s | 378.9 s |
| mastodon (Ruby) | 26.8 s | 28.7 s |
| dispatch (Python) | 16.4 s | 16.6 s |

CPU time, the faster of two rounds on one quiet machine, so a difference under about 5% is noise. twenty swings more than that between rounds: whichever build ran second was slower each time, and the two builds average 392 s and 408 s.

Timing each merge in between on tooljet put most of its 8% on giving each request its own client ([#1661](https://github.com/nimbuscloud-ai/suss/pull/1661)), which summarizes more clients, and a little more on the TypeScript fixes after it. mastodon's 6% came in small steps over several of the fixes that read more of each function, none large enough to tell apart from noise. Following a helper's raises ([#1670](https://github.com/nimbuscloud-ai/suss/pull/1670)) took no measurable time on either.

### Fixes and improvements

- `ask` with a route written in full, such as `POST /api/links`, matches that route alone, where it also matched `POST /api/partners/links`. `what calls` lists every client `check` pairs with the route, including one that names the path parameter differently, and `ask` with no summaries reads the project first, as `check` does ([#1655](https://github.com/nimbuscloud-ai/suss/pull/1655)).
- `inspect` prints each filter, dependency and middleware's outcomes under its own tests, before the route's. A Rails login redirect used to print under a test the route makes ([#1649](https://github.com/nimbuscloud-ai/suss/pull/1649)).
- Ruby `case`/`when` and `case`/`in` and Python `match` read as one branch per arm, each with its own condition. Methods with a `case` used to be one path suss gave up on: 9 such units on one public Rails app and 50 on another, now none ([#1654](https://github.com/nimbuscloud-ai/suss/pull/1654)).
- The arms of a switch, a `case` or a `match` rejoin after it, as an else-if chain's do, so a response after one has one outcome instead of one per arm. A TypeScript `switch (res.status)` keeps its cases apart ([#1658](https://github.com/nimbuscloud-ai/suss/pull/1658)).
- Ruby: a model method that writes with no receiver, such as `update_column :total_cents, ...` in an `after_save`, records the write. The ActiveRecord pack adds `update_column`, `update_columns`, `update_attribute`, the counter writes, `touch_all` and `toggle!` ([#1652](https://github.com/nimbuscloud-ai/suss/pull/1652)).
- Rails: a route written without `to:` or `action:`, such as `post "/orders/refresh-totals"`, serves `orders#refresh_totals` ([#1652](https://github.com/nimbuscloud-ai/suss/pull/1652)).
- SQLAlchemy and SQLModel: a session made from a `sessionmaker` or `scoped_session` factory is read as a session ([#1652](https://github.com/nimbuscloud-ai/suss/pull/1652)).
- `inspect` no longer draws a call arrow by method name alone, which linked `cookies.delete` to a controller action named `delete` ([#1652](https://github.com/nimbuscloud-ai/suss/pull/1652)).
- Python and Ruby calls record keyword arguments by name, so a keyword fills the parameter of that name ([#1657](https://github.com/nimbuscloud-ai/suss/pull/1657)).
- Python: two `for` loops over the same name in one function no longer lose what each loop body does, which left a flask-restx app with neither namespace mounted. Asking about the same value twice, after more files were read, no longer misses those files. The nightly fuzz found both ([#1653](https://github.com/nimbuscloud-ai/suss/pull/1653)).
- FastAPI and Flask: a `{rest:path}` or `<path:rest>` route matches deeper paths, where it was read as one segment ([#1660](https://github.com/nimbuscloud-ai/suss/pull/1660)).
- TypeScript: a ts-rest router whose handlers are written as shorthand properties, a spread, a computed key or an object passed by name, such as `s.router(contract, { getUser, createUser })`, reads each handler and its contract, where before none of them became a route and every client of those routes went unpaired. A Fastify route with an options object before its handler, `app.get(path, { schema }, handler)`, keeps its handler, and a zod-openapi handler passed by name gets its declared responses ([#1665](https://github.com/nimbuscloud-ai/suss/pull/1665)).
- `check --base HEAD` on a tree with no changes reports no change. It used to report changed boundaries because a type's members came out in a different order when the base was read from the temp folder, because the base read used the working tree's pack config paths, and because it counted untracked files such as the summaries `init` writes. Now only a file one of the run's reads covers counts as changed ([#1668](https://github.com/nimbuscloud-ai/suss/pull/1668)).
- `suss ask "what calls <function>"` for a function that serves a route or a GraphQL field lists the clients across that boundary, the same ones `check` pairs, where it used to say nothing calls it. That covers a bare `Query.<field>`, a resolver's own name and a route handler's function name ([#1669](https://github.com/nimbuscloud-ai/suss/pull/1669)).
- `suss map -o map.html --json` refuses before reading anything and says which flag to change, where it used to write JSON into the HTML file ([#1669](https://github.com/nimbuscloud-ai/suss/pull/1669)).
- `check`'s line about calls suss could not follow counts only units that stopped at a call, the same count `suss map` shows, and the note about two reads claiming one route lists the commands of those reads from `suss.json` instead of their numbered output files ([#1669](https://github.com/nimbuscloud-ai/suss/pull/1669)).
- Python: a field typed by an enum reads as the values its members serialize to, following Python's own rules for `auto()`, mixins such as `StrEnum`, and `Flag`. Before, it read as an empty record and failed against an OpenAPI document that lists the enum's values. `Literal[...]`, `TypedDict` keys a value may leave out, mixed tuples, `NewType`, inline `Annotated[...]` and `list[X] | None` also read as Python means them ([#1674](https://github.com/nimbuscloud-ai/suss/pull/1674)).
- Two routes that differ only in their parameter names, such as `/users/:id` and `/users/{userId}` in two files, now count as one route when `check` looks for two reads claiming the same route ([#1672](https://github.com/nimbuscloud-ai/suss/pull/1672)).
- For contributors: a conformance suite reads one orders app written in TypeScript, Python and Ruby and checks that every language gives the same routes, clients, store access and findings, and that a client reading a field the server does not send is reported the same way in each. It runs on every pull request, and a new language adds its copy of the app ([#1667](https://github.com/nimbuscloud-ai/suss/pull/1667)).
- The MCP server's `suss_status` prints the pack health block, which used to go only to stderr ([#1651](https://github.com/nimbuscloud-ai/suss/pull/1651)).
- TypeScript: in a monorepo nobody has installed yet, a package whose tsconfig extends a workspace config package, such as `"extends": "@acme/tsconfig/library.json"`, reads with that config's options, as it would after an install. Before, TypeScript fell back to its defaults and the ES5 library without saying so, and some components went missing. When a tsconfig still cannot be read in full, the extract says so in its pack health block and `check --json` reports a `tsconfigPartlyRead` warning ([#1666](https://github.com/nimbuscloud-ai/suss/pull/1666)).

## 0.40.1 (2026-11-22)

0.40.1 wins back part of the time 0.40.0 added on TypeScript projects, records the URL each HTTP client actually sends, and stops reporting the operations of a service the code calls as unimplemented.

### Performance

0.40.0 read TypeScript projects 1.2 to 1.35 times slower than 0.39.0. Most of that came from reading every file that may call a function when a question reaches one of its parameters. 0.40.1 stops keeping a copy of those files for every cached answer and every target, reads the files that reach a target off rows the adapter already has, and asks a bare call's export before working out where the call starts ([#1625](https://github.com/nimbuscloud-ai/suss/pull/1625), [#1626](https://github.com/nimbuscloud-ai/suss/pull/1626), [#1642](https://github.com/nimbuscloud-ai/suss/pull/1642)). These three write the same summaries as before.

The gain is largest on the biggest project. twenty's server, read with an 8 GB heap, took 424 s of CPU on 0.40.0 and takes about 354 s on 0.40.1, against 315 s on 0.39.0, and its live heap is 434 MB smaller, so garbage collection no longer runs near the limit. On the other projects 0.40.1 takes about as long as 0.40.0 and is still 10 to 25% slower than 0.39.0:

| Project | 0.39.0 | 0.40.0 | 0.40.1 |
|---|---:|---:|---:|
| cal.com (TypeScript) | 84.8 s | 103.0 s | 98.2 s |
| dub (TypeScript) | 97.8 s | 126.7 s | 123.5 s |
| tooljet (TypeScript) | 38.3 s | 46.4 s | 48.6 s |
| hoppscotch (TypeScript) | 10.5 s | 10.3 s | 10.4 s |
| mastodon (Ruby) | 22.5 s | 26.0 s | 26.6 s |
| dispatch (Python) | 13.7 s | 15.6 s | 16.5 s |

CPU time, the faster of two rounds on one machine with other work running, so a difference under about 5% is noise. Python and Ruby read a little more code than in 0.40.0 because of the fixes below, such as following calls in a block at a file's top level.

### Client URLs match what the library sends

suss records the method, host and path of every outbound request, and pairs it with the route that serves it. Until now each client pack's idea of how the library joins a path to its base URL was tested only against itself, so a wrong idea passed. A new check, `npm run check:client-urls`, builds each call with httpx, aiohttp, Faraday, Net::HTTP and axios themselves, stops before anything is sent, and compares the URL with the one suss records ([#1633](https://github.com/nimbuscloud-ai/suss/pull/1633)). It found these, now fixed:

```python
client = httpx.Client(base_url="https://api.example.com")
client.get("orders")        # httpx sends /orders; 0.40.0 recorded "orders", which paired with nothing

client = httpx.Client(base_url="https://api.example.com/v1")
client.get("")              # httpx sends /v1/; 0.40.0 left the path out
```

```ruby
Net::HTTP.new("api.example.com").get("orders")     # sends "GET orders"; 0.40.0 recorded /orders
conn = Faraday.new(url: "https://api.example.com/v1")
conn.get("//other.example.com/orders")             # stays on api.example.com; 0.40.0 sent it to other.example.com
```

- A relative path under a base with no path gets its leading slash, in httpx and axios ([#1634](https://github.com/nimbuscloud-ai/suss/pull/1634)).
- An empty path goes to the client's base, in httpx, aiohttp, Faraday and axios ([#1635](https://github.com/nimbuscloud-ai/suss/pull/1635)).
- httpx and axios remove `..` and `.` segments, as they do when they send. Net::HTTP sends the path exactly as written, and suss now keeps it that way ([#1643](https://github.com/nimbuscloud-ai/suss/pull/1643)).
- Faraday keeps a path that starts with `//` on the connection's host ([#1644](https://github.com/nimbuscloud-ai/suss/pull/1644)).
- Net::HTTP no longer adds a `/` to a relative target, takes the host from a full URL passed as the path, and no longer reads `https` as the host when a URL is passed where a host belongs ([#1645](https://github.com/nimbuscloud-ai/suss/pull/1645)).

A request that used to pair with nothing because of one of these now pairs with the route it reaches.

### A called service's spec no longer reports every operation as unimplemented

A bare `suss check` reads every OpenAPI document `suss init` finds as a contract the code serves. An app that keeps the spec of a service it calls, next to its own, got one `contractOperationUnimplemented` warning for each of that service's operations. This was reported from the field, where it was 20 of a run's warnings. Now a document none of whose operations the code serves is set aside with one note:

```
info: contractUnpaired
  openapi/ledger.json declares 3 operations, and nothing in the code serves or calls any of them, so suss compared nothing with it. It is the contract either of a service this code calls in a way suss does not read, or of a server suss could not read, so none of its operations is reported as unimplemented.
```

The spec of an API the app does serve is checked as before ([#1630](https://github.com/nimbuscloud-ai/suss/pull/1630)).

### Callers of a fetch wrapper send the method they pass

A TypeScript wrapper around `fetch` that fills in its options gave its callers no request of their own, so each caller reached the wrapper's GET whatever method it passed:

```ts
export function sendWithToken(url: string, options?: RequestInit) {
  options = options || {};
  options.headers = { "X-Token": "token" };
  return fetch(url, options).then((response) => response.json());
}

sendWithToken(`/orders/${id}`, { method: "delete" });
```

```
             0.40.0           0.40.1
cancelOrder  (nothing)        DELETE /orders/{id}
loadCatalog  PUT /catalog     GET /catalog
```

In Ruby, a method that picks its Net::HTTP call by the verb it is passed kept only its first request, and now keeps one per verb ([#1646](https://github.com/nimbuscloud-ai/suss/pull/1646)).

### `ask` agrees with `check`

- `what calls gql:Query.<field>` lists the client operations `check` pairs with that field, and asking by the bare `Query.<field>` points at the field instead of offering the schema file as a second match ([#1628](https://github.com/nimbuscloud-ai/suss/pull/1628)).
- `what reaches <function>` lists the jobs and queue consumers that reach it: an ActiveJob `perform`, a Sidekiq worker, a Celery task or a BullMQ processor ([#1636](https://github.com/nimbuscloud-ai/suss/pull/1636)).

```
$ suss ask "what reaches Accounts.sync_account"
0.40.0  Nothing in these summaries reaches Accounts.sync_account.
0.40.1  1 boundary reaches Accounts.sync_account:
          bus:sidekiq RefreshWorker, by calling Accounts.sync_account
```

### Fixes and improvements

- Ruby: `new(x).tap(&:read!)` follows the call into `read!` on the receiver ([#1631](https://github.com/nimbuscloud-ai/suss/pull/1631)).
- Ruby: `self.class.set(wait: 5.minutes).perform_later(...)` inside a job is an enqueue of that job ([#1632](https://github.com/nimbuscloud-ai/suss/pull/1632)).
- Ruby: calls in a block at a file's top level, such as `%w[eu us].each do ... end`, are followed, and a block handed to another method, such as a Rake `task`, becomes an `unfollowedCall` gap with the reason `handedBlock` ([#1637](https://github.com/nimbuscloud-ai/suss/pull/1637)).
- graphql-ruby: a field wired to a mutation or resolver class is filed under that class's `resolve` method, where its summary's lines are ([#1629](https://github.com/nimbuscloud-ai/suss/pull/1629)).
- Rails: a pack config whose `root` is the application's folder rather than its `app` directory reads the same units as one pointed at `app` ([#1641](https://github.com/nimbuscloud-ai/suss/pull/1641)).
- TypeScript: an export written as a call to a project wrapper, `export const listOrders = withLogging(async (id) => ...)`, is a unit with the calls of the function it wraps ([#1638](https://github.com/nimbuscloud-ai/suss/pull/1638)).
- Next.js: a server action that ends in `redirect` or runs off its end keeps the calls it makes ([#1639](https://github.com/nimbuscloud-ai/suss/pull/1639)).
- FastAPI: a dependency written once as a type alias, `CurrentUser = Annotated[User, Depends(get_current_user)]`, is composed onto every route typed with it, so those routes get the dependency's 401 and 403 ([#1640](https://github.com/nimbuscloud-ai/suss/pull/1640)).

Upgrade with `npm install -D @suss/cli@0.40.1`, or run `npx @suss/cli@0.40.1`.

## 0.40.0 (2026-11-17)

0.40.0 rewrites most of suss's packs as declarations that the TypeScript, Python and Ruby adapters all run, and fixes several dozen readings the rewrite turned up on the way.

### Background

A pack is how suss knows a library: which calls register a route, which calls send a request, which calls read a table or an environment variable. Until recently a pack was code that walked one language's syntax tree, so a pack for a Python HTTP client and a pack for a Ruby one shared nothing, and a fix in one never reached the other. `@suss/recognize` lets a pack declare what to look for instead, and every adapter runs the same declaration against the facts it states about the code.

This release moves the HTTP clients (fetch, axios, requests, httpx, aiohttp, Faraday and Net::HTTP), the test runners (pytest, vitest, Minitest and RSpec), the route tables of Rails, FastAPI, Flask-RESTX and React Router, SQLAlchemy, React, Storybook, Cloudflare Workers, SQS, ActiveRecord and the Node runtime onto declarations. A move by itself changes no output. Where the declaration read the code more accurately than the old pack, the fix went in first as its own change, and those fixes are listed below. Not every pack has moved. Express, Fastify, Hono, NestJS, ts-rest and Apollo still describe their routes in a format only the TypeScript adapter reads. Celery, ActiveJob, Sidekiq, factory_bot and Fabrication still list settings, such as the decorator that marks a task or the method a job runs, that the Python or Ruby adapter reads with code written for that pack. These packs read code the same way they did in 0.39.0.

### Breaking changes

#### Summary ids that contained `#null`

When two summaries in a run share an id, suss adds each one's boundary key after a `#`. A helper that a route calls has no boundary key, so its id came out as `list#null`, `list#null@2` and so on. Those ids are now `list`, `list@2` ([#1502](https://github.com/nimbuscloud-ai/suss/pull/1502)). A script that passes one of them to `suss ask` or `suss inspect` needs the new spelling, and a run directory saved for `check --since` shows those units as changed once. `.sussignore` rules and `inspect --diff` keep working, since neither reads the part of an id after the name.

#### For pack authors

Extracting a project does not change because of these.

**The `subUnits` context has a type, and the TypeScript syntax walks are gone** ([#1577](https://github.com/nimbuscloud-ai/suss/pull/1577)). The React pack was the last thing calling the walks, and it now declares its handlers, effects and components.

- `PatternPack.subUnits` takes `ctx` as a `SubUnitOpsCarrier` from `@suss/extractor` instead of `unknown`. `ctx.calls(parent)` lists the calls the parent runs in TypeScript, Python and Ruby, and `ctx.elements(parent)` lists the JSX elements it renders in TypeScript.
- `@suss/adapter-typescript` no longer exports `TsSubUnitContext`, `TsJsxAttributeLocation`, `TsDiscoveryContext` or `createTsDiscoveryContext`, or the walks they offered: `findJsxAttributes`, `findCallExpressionsByName`, `resolveAttributeValueFunction`, `getCallArgumentFunction`, `getCallArgument`, `readArrayLiteralText`, `exportedFunctions` and `hasJsxReturn`. It also no longer exports `rootIdentifier`, `dottedPathOf`, `callOpsFor`, `factSourceFor`, `statedFactKey`, `exportedValuesOf` or `ExportedValue`.
- `PatternPack.discoverUnits` is gone. A pack that found units with it declares a discovery pattern instead: `namedExport` with `pattern`, `skipFiles` and `bodyEndsIn: "element"` for components, `registeredFunction` for a function handed to a call, or `manifest` for units a deployment file lists.

Declare a callback handed to a call with `callbacks(...)`, and a function handed to a JSX attribute with `renderedProps(...)`. Both come from `@suss/recognize` and compile to a `subUnits` hook.

```ts
// Before: walk the parent's syntax through the TypeScript context.
subUnits: (parent, ctx) => {
  const c = ctx as TsSubUnitContext;
  return c.findCallExpressionsByName(parent.func, "enqueue").flatMap((call) => {
    const job = c.getCallArgumentFunction(call, 0);
    return job === null ? [] : [{ func: job, kind: "handler", name: `${parent.name}.job` }];
  });
},

// After: declare the call and where its callback is.
const JOBS = callbacks({ client: constructedFrom("job-kit") })
  .methods({ enqueue: { callback: { written: "callback", at: 0 } } })
  .unitWhenInPlace({ kind: "handler", name: ["parent", "callee", "countPerCallee"] });

subUnits: subUnitsOf([JOBS]),
```

**The pack fields `@suss/recognize` replaced are gone** ([#1617](https://github.com/nimbuscloud-ai/suss/pull/1617)). A pack written before `@suss/recognize` could still list its client-side routes and its HTTP requests in the old pattern fields, and suss read each pattern as the declaration that says the same thing. Every pack in the repository now writes the declaration itself.

`jsxElementRoute`: a pack for a client-side router declares its route table as a `routeTable` match with one `serves` role, the way React Router's `REACT_ROUTER_ROUTES` does. `JSX_ROUTE_UNREAD` moved from `@suss/extractor` to `@suss/framework-react-router`.

```ts
// Before
match: {
  type: "jsxElementRoute",
  importModule: ["react-router"],
  routeElement: "Route",
  pathAttribute: "path",
  elementAttribute: "element",
  indexAttribute: "index",
  childrenAttribute: "children",
  routeObjectFactories: ["createBrowserRouter"],
  method: "GET",
},

// After
match: {
  type: "routeTable",
  table: {
    roots: { kinds: { createBrowserRouter: 0 }, children: { in: "list", pick: { at: 0 } }, in: "file", elements: true },
    roles: {
      Route: {
        role: "serves",
        methods: ["GET"],
        path: [{ key: "path" }],
        index: { key: "index" },
        handler: { value: [{ key: "element" }] },
        children: [{ in: "elements" }, { in: "list", pick: { key: "children" } }],
      },
    },
    objects: "Route",
    from: ["react-router"],
    absolutePaths: "standAlone",
    elementLists: [],
    loops: [],
  },
  through: "element",
  unread: JSX_ROUTE_UNREAD,
},
```

`PythonPack.clients`: a Python client pack declares the library's requests with `httpRequests` from `@suss/recognize` and lists the compiled chains under `requestRecognizers`, as the requests, httpx and aiohttp packs do. `PyClientCall` and `PyClientResponse` are gone with the field.

```ts
// Before
clients: [{
  type: "clientCall",
  importModule: ["httpclient"],
  verbAttributeNames: { get: "GET", post: "POST" },
  url: { position: 0, keyword: "url" },
  receiverConstructors: ["Session"],
  response: { statusCode: ["status_code"] },
}],

// After
requestRecognizers: requestRecognizersOf([
  httpRequests({
    client: anyOf(
      imported({ from: ["httpclient"], named: ["*", "get", "post"] }),
      constructedFrom({ from: ["httpclient"], named: ["Session"] }),
    ),
  })
    .methods(verbs({ get: "GET", post: "POST" }, { at: 0, keyword: "url" }))
    .response({ statusCode: ["status_code"] }),
]),
```

`RubyPack.clients`: a Ruby client pack writes two request chains, the calls on the constant and the same calls on a value a builder made, as the faraday and net-http packs do. A host taken apart from the path becomes `hostFirst` on a method's URL, a builder's host and port become `reads: "host"` on `.baseUrl`, and a request object becomes `sends: { object, classes, url }` on a method. `RbClientCall`, `RbClientResponse` and `RbHostArguments` are gone with the field.

```ts
// Before
clients: [{
  constantName: "HttpClient",
  verbMethodNames: { get: "GET" },
  url: { position: 0 },
  receiverBuilders: ["build"],
  builderUrlKeyword: "base",
}],

// After
const VERBS = verbs({ get: "GET" }, { at: 0 });

requestRecognizers: requestRecognizersOf([
  httpRequests({ client: imported({ from: ["HttpClient"], named: ["*"] }) }).methods(VERBS),
  httpRequests({ client: constructedFrom({ from: ["HttpClient"], named: ["build"] }) })
    .methods(VERBS)
    .baseUrl({ at: 0, keyword: "base", joins: "resolved" }),
]),
```

`clientCall`: a TypeScript client pack declares the library's requests with `httpRequests`, as the fetch and axios packs do. The methods table replaces `methodFilter`, `returnedBy("create", ...)` replaces `factoryMethods`, `.baseUrl(...)` replaces `basePathOption`, and `.calls(...)` replaces `callable`. `BindingExtraction.options` is gone too, since a method's `options` says where its options object is. `clientCall` stays for a client built from a contract, as ts-rest's `initClient` builds one: it takes `importModule` and `importName`, and a binding of `fromClientMethod` reads the method and path from the contract.

```ts
// Before
discovery: [{
  kind: "client",
  match: { type: "clientCall", importModule: "axios", importName: "axios", methodFilter: ["get"], factoryMethods: ["create"], basePathOption: "baseURL" },
  bindingExtraction: { method: { type: "literal", value: "GET" }, path: { type: "fromArgument", position: 0 }, options: { position: 1 } },
}],

// After
const AXIOS = imported({ from: ["axios"], named: ["default"] });

discovery: [],
requestRecognizers: requestRecognizersOf([
  httpRequests({ client: anyOf(AXIOS, returnedBy("create", AXIOS)) })
    .methods({ get: { sends: "GET", url: { at: 0 }, options: { at: 1 } } })
    .baseUrl({ at: 0, property: ["baseURL"], joins: "appended" }),
]),
```

`PatternPack.redirectOption`: the option a call uses to hand a redirect back goes on the chain's response, and `clientResponseOf` no longer copies it from the pack.

```ts
// Before
return { ...RESPONSE, redirectOption: { name: "maxRedirects", handsBack: [0] } };   // the PatternPack

// After
httpRequests({ client })
  .methods(METHODS)
  .response({ ...clientResponseOf(RESPONSE), redirectOption: { name: "maxRedirects", handsBack: [0] } });
```

**Test runners, storage and the environment.**

- `TestCaseMatch` is gone from `@suss/extractor`. A test runner pack writes a `testCases` match with a `calls` form, as vitest does ([#1612](https://github.com/nimbuscloud-ai/suss/pull/1612)):

  ```ts
  match: {
    type: "testCases",
    files: { matching: ["*"], listed: options.files },
    calls: {
      from: { origin: "imported", importedFrom: ["vitest"] },
      groups: { names: ["describe", "suite"] },
      cases: { names: ["it", "test"] },
      modifiers: { skip: ["skip", "todo"], takingArguments: ["skipIf", "runIf"], perRow: ["each", "for"] },
    },
  }
  ```

- `@suss/adapter-python` no longer exports `StoragePattern`, `PyModelQueries`, `PyModelEntryMethod`, `PyModelEntryFunction`, `RawSqlPattern`, `PyTestMocks`, `PyTestSetUp`, or the router index types (`buildRouterIndex`, `RouterIndex`, `RouterComposition`, `RoutePrefixResolution`, `BoundPythonFile` and the `Mount*` and prefix types). Storage, pytest and router prefixes are declared through `@suss/recognize` now. `@suss/framework-sqlalchemy` no longer exports `sqlalchemyStorage`, `sqlmodelStorage`, `queryCalls`, `sqlalchemyModels` or `sqlmodelModels` ([#1585](https://github.com/nimbuscloud-ai/suss/pull/1585), [#1586](https://github.com/nimbuscloud-ai/suss/pull/1586)).
- `@suss/adapter-ruby` no longer exports `RbSharedInclude` or `RbTestMocks`.
- `libraryEnvReadMarker` in `@suss/extractor` is now `libraryEnvReadMarkers`, one function for every adapter ([#1574](https://github.com/nimbuscloud-ai/suss/pull/1574)).

### `inspect --diff` says when a change makes a branch impossible

A rename can leave a condition looking the same while it stops being able to fire. Here a lookup that returned `null` now returns an empty object, and the route that checks for a missing order only picked up the new name:

```ts
// before
export async function fetchOrder(id: string): Promise<Order | null> {
  const row = await db.order.findUnique({ where: { id } });
  return row ? toOrder(row) : null;
}

// after
export async function loadOrder(id: string): Promise<Order> {
  const row = await db.order.findUnique({ where: { id } });
  return row ? toOrder(row) : ({} as Order);
}

app.get("/orders/:id", async (req, res) => {
  const order = await loadOrder(req.params.id);
  if (!order) {
    return res.status(404).json({ error: "order not found" });
  }
  return res.json(order);
});
```

0.39.0 reported the renamed condition and nothing else. 0.40.0 says the 404 can no longer happen, and why ([#1607](https://github.com/nimbuscloud-ai/suss/pull/1607)):

```
$ suss inspect --diff before.json after.json
1 boundary changed: 2 outcomes. 2 units inside the project also changed.

~ serves GET /orders/{id}  src/orders.ts::get  (2 outcomes)
  outcomes
    ~ was  responds 404 { error }  when  !fetchOrder()
      now  responds 404 { error }  when  !loadOrder()
           can no longer happen: loadOrder() is always an object, which is truthy
    ~ was  responds 200 Order (src/orders.ts)  when  fetchOrder()
      now  responds 200 Order (src/orders.ts)  when  loadOrder()
```

suss only says a branch can no longer happen when every value the condition reads settles, so a condition it cannot work out is reported as a change, the way it was before. A field whose type changed now shows what changed in it, too ([#1603](https://github.com/nimbuscloud-ai/suss/pull/1603)).

### Base URLs joined the way each HTTP library joins them

A client built with a base URL sends its requests under that base, and each library joins the two its own way. suss used to drop the base for httpx and aiohttp, and glued Faraday's base and path together as text:

```python
client = httpx.Client(base_url="https://billing.example.com/v1")

def get_invoice(invoice_id):
    return client.get(f"/invoices/{invoice_id}").json()

async def list_refunds():
    async with aiohttp.ClientSession(base_url="https://billing.example.com/v1/") as session:
        async with session.get("refunds") as response:
            return await response.json()
```

```
0.39.0  GET /invoices/{invoice_id}      (httpx client)
        GET refunds                     (aiohttp client)
0.40.0  GET /v1/invoices/{invoice_id}   (httpx client)
        GET /v1/refunds                 (aiohttp client)
```

httpx appends the path to the base. aiohttp resolves it against the base and refuses a base with a path that does not end in `/`, so suss leaves such a base out ([#1615](https://github.com/nimbuscloud-ai/suss/pull/1615)).

```ruby
@conn = Faraday.new(url: "https://billing.example.com/v1/")
@conn.get("invoices")
@conn.get("/health")
```

```
0.39.0  GET /v1invoices   GET /v1/health
0.40.0  GET /v1/invoices  GET /health
```

Faraday resolves a path the way a browser resolves a link, so a path that starts with `/` replaces the base's path ([#1559](https://github.com/nimbuscloud-ai/suss/pull/1559)). `Net::HTTP.get(host, path)` and `Net::HTTP.new(host)` are read as a host and a path too ([#1560](https://github.com/nimbuscloud-ai/suss/pull/1560)). In all three languages, a request whose URL says nothing about where it goes, such as `requests.get(api_url)`, is now a client with no path, where Python used to keep `{api_url}` as its path and Ruby dropped the call ([#1561](https://github.com/nimbuscloud-ai/suss/pull/1561)). A client's path pairs with the route that serves it, so these are pairs the checker can now make.

### Rails routes drawn the way Rails draws them

```ruby
resources :people, param: :slug, only: [:show] do
  resources :stories, only: [:index]
end
resources :statuses, only: [] do
  resources :cards, shallow: true, only: [:index, :show]
end
```

```
0.39.0  GET /people/{id}
        GET /people/{people_id}/stories
        GET /statuses/{status_id}/cards
        GET /statuses/{status_id}/cards/{id}
0.40.0  GET /people/{slug}
        GET /people/{person_slug}/stories
        GET /statuses/{status_id}/cards
        GET /cards/{id}
```

The routes reader now reads `param:` and `shallow:` ([#1524](https://github.com/nimbuscloud-ai/suss/pull/1524)), and builds a nested resource's parameter from its parent's singular, the way ActiveSupport spells it ([#1523](https://github.com/nimbuscloud-ai/suss/pull/1523)). It also stopped making up actions from paths, reads Ruby 3.1's `action:` shorthand, reads a name or a list however it is written, and walks a gem's routing block wherever the routing call is ([#1473](https://github.com/nimbuscloud-ai/suss/pull/1473)). A `concerning` block is read as the module it makes, so its `included do` and `class_methods do` count ([#1564](https://github.com/nimbuscloud-ai/suss/pull/1564)).

### Performance

0.40.0 is slower than 0.39.0 on most projects, by up to about 1.35 times on a large TypeScript server. These are CPU times (user plus sys), the mean of two or three runs on each version, on one machine with nothing else measuring:

| Project | 0.39.0 | 0.40.0 | Peak memory |
|---|---:|---:|---|
| A large public NestJS server with TypeORM, 8 GB heap | 315 s | 424 s | 8.1 to 8.6 GB |
| The same server, 16 GB heap | 165 s | 192 s | 12.1 to 12.6 GB |
| A public Next.js app with Prisma | 95 s | 122 s | 5.4 to 5.9 GB |
| A public Next.js app | 81 s | 100 s | 5.5 to 6.4 GB |
| A public NestJS server with TypeORM | 38.3 s | 45.5 s | unchanged |
| A public Rails app | 21.5 s | 24.6 s | 2.3 to 2.6 GB |
| A public FastAPI app | 13.4 s | 14.6 s | unchanged |
| A public NestJS server with Prisma | 9.7 s | 10.3 s | unchanged |

The large server's time varies by about 50 s from run to run with an 8 GB heap. Most of the added time comes from changes that read more:

- When a question reaches a function's parameter, suss now reads every caller of that function, so the parameter takes the values its callers pass ([#1487](https://github.com/nimbuscloud-ai/suss/pull/1487)). On the large NestJS server this adds about 1.3 GB of live memory, and that run now comes close to the 8 GB heap the CLI picks by default, so garbage collection takes much of the added time.
- Extraction now works out whether each branch condition can still be true, which is what lets `inspect --diff` say a branch can no longer happen ([#1607](https://github.com/nimbuscloud-ai/suss/pull/1607)).
- The Node runtime's environment, argument and timer reads are declarations now ([#1466](https://github.com/nimbuscloud-ai/suss/pull/1466), [#1500](https://github.com/nimbuscloud-ai/suss/pull/1500)). The timer move searched a file's whole text once per call in it, which cost 8 s on a server with two test files of thousands of calls each. suss now searches once per file and word ([#1623](https://github.com/nimbuscloud-ai/suss/pull/1623)).

The rest is spread over smaller changes, such as following `forwardRef` and `memo` on the Next.js apps ([#1581](https://github.com/nimbuscloud-ai/suss/pull/1581)), and a patch release will work through them. If a large project runs close to the heap limit, setting `NODE_OPTIONS=--max-old-space-size=16384` on a machine with the memory for it roughly halves the CPU time of the large NestJS server, on both versions.

### Fixes and improvements

#### TypeScript and JavaScript

- A call in test code no longer fills a production function's parameter; a test calling its own helper still does ([#1526](https://github.com/nimbuscloud-ai/suss/pull/1526)).
- A destructure is read the way the language reads it ([#1505](https://github.com/nimbuscloud-ai/suss/pull/1505)), and a property key by its value instead of its source text ([#1537](https://github.com/nimbuscloud-ai/suss/pull/1537)).
- A barrel's re-export is followed when suss asks where a name was imported from ([#1514](https://github.com/nimbuscloud-ai/suss/pull/1514)).
- A typed origin matches through the package that declares the type, including types DefinitelyTyped publishes ([#1507](https://github.com/nimbuscloud-ai/suss/pull/1507)), and on a member read as well as a parameter ([#1484](https://github.com/nimbuscloud-ai/suss/pull/1484)).
- A fetch or axios call in a class keeps its own path when no construction of the class gives it one ([#1594](https://github.com/nimbuscloud-ai/suss/pull/1594)), and a request reads a URL, a class's constructions and a default import ([#1608](https://github.com/nimbuscloud-ai/suss/pull/1608)).
- A call reads as a value only when every return of its function does, in all three languages ([#1575](https://github.com/nimbuscloud-ai/suss/pull/1575)).

#### React, Next.js and Storybook

- Next.js reads every server action a `"use server"` module exports, through an export list, a re-export, a wrapper or an anonymous default, and every marked function ([#1471](https://github.com/nimbuscloud-ai/suss/pull/1471)).
- React finds the root an app boots with in every spelling: a root kept in a variable, `hydrateRoot`, React 17's `hydrate`, and `render` imported by name ([#1542](https://github.com/nimbuscloud-ai/suss/pull/1542)).
- A handler named through `useCallback` gets a unit of its own ([#1545](https://github.com/nimbuscloud-ai/suss/pull/1545)).
- A rendered tag is followed to its component through `forwardRef`, `memo` and a factory ([#1581](https://github.com/nimbuscloud-ai/suss/pull/1581)).
- Storybook follows a compound component's part, such as `Card.Root`, to the module that declares it ([#1532](https://github.com/nimbuscloud-ai/suss/pull/1532)), and a component written as a member of a namespace import ([#1530](https://github.com/nimbuscloud-ai/suss/pull/1530)). A story directory skips dependency and hidden folders ([#1525](https://github.com/nimbuscloud-ai/suss/pull/1525)).

#### Node, Cloudflare Workers and SQS

- An assignment to `process.env` is no longer recorded as a read ([#1467](https://github.com/nimbuscloud-ai/suss/pull/1467)), and `process.argv[2]` is read as `argv[2]` beside `argv` ([#1468](https://github.com/nimbuscloud-ai/suss/pull/1468)).
- The environment is read off a parameter that defaults to `process.env` or that a caller hands it ([#1469](https://github.com/nimbuscloud-ai/suss/pull/1469)).
- A Worker that passes its `env` to a helper, or keeps it in a local, keeps those reads ([#1480](https://github.com/nimbuscloud-ai/suss/pull/1480)). A trigger imported into the entrypoint from another file keeps its env reads ([#1478](https://github.com/nimbuscloud-ai/suss/pull/1478)).
- An SQS handler records every key it reads off the parsed body, through the name the body is kept in and in a destructure of it ([#1509](https://github.com/nimbuscloud-ai/suss/pull/1509)), including a handler that types its event in place ([#1513](https://github.com/nimbuscloud-ai/suss/pull/1513)). `suss init` suggests the SQS pack for a handler a queue triggers ([#1512](https://github.com/nimbuscloud-ai/suss/pull/1512)).

#### Python

- FastAPI reads an `api_route` decorator as one route for each method it lists, or GET when it lists none ([#1600](https://github.com/nimbuscloud-ai/suss/pull/1600)).
- SQLAlchemy takes a model's table from its `__tablename__` ([#1587](https://github.com/nimbuscloud-ai/suss/pull/1587)) and reads `text()` queries ([#1567](https://github.com/nimbuscloud-ai/suss/pull/1567)).
- A query a project function returns is no longer a storage read with no table, and a call's keywords count as columns only in a `values` call ([#1584](https://github.com/nimbuscloud-ai/suss/pull/1584)). A chain picks rows only by its own calls and its own model's columns, so a constructor's keywords or a joined table's column no longer show up as its selector ([#1568](https://github.com/nimbuscloud-ai/suss/pull/1568), [#1490](https://github.com/nimbuscloud-ai/suss/pull/1490)).
- `from shop.routes import orders` counts as an import of `shop/routes/orders.py` ([#1576](https://github.com/nimbuscloud-ai/suss/pull/1576)), and a member of a whole-module import, such as `users.router`, reads as what the module binds ([#1590](https://github.com/nimbuscloud-ai/suss/pull/1590)).
- `print(line, file=out)` writes to the stream a caller passes as `out` ([#1578](https://github.com/nimbuscloud-ai/suss/pull/1578)).
- A string literal's value is read instead of a slice of its text ([#1520](https://github.com/nimbuscloud-ai/suss/pull/1520)).

#### Ruby

- ActiveRecord reads `has_many`, callbacks and `scope` only in classes that reach `ActiveRecord::Base`, so a serializer's `has_many` is no longer an association ([#1534](https://github.com/nimbuscloud-ai/suss/pull/1534)).
- A project that reopens a library's module, such as `module ActiveRecord`, keeps the library's constants imported ([#1540](https://github.com/nimbuscloud-ai/suss/pull/1540)). A class reaches its base through every body written for it, and through a base that is the project's own class ([#1619](https://github.com/nimbuscloud-ai/suss/pull/1619)).
- `after_commit :m, on: %i[create update]` runs `m` only for those events ([#1477](https://github.com/nimbuscloud-ai/suss/pull/1477)).
- A helper that responds with a status taken as a keyword or optional parameter settles it, with its default ([#1482](https://github.com/nimbuscloud-ai/suss/pull/1482)).
- Ruby 3.1's `f(a:)` and `{ id: }` read as the name they spell ([#1493](https://github.com/nimbuscloud-ai/suss/pull/1493)). A class declared as `::Name` is looked up from the top level ([#1495](https://github.com/nimbuscloud-ai/suss/pull/1495)), and an endless method's body is read ([#1596](https://github.com/nimbuscloud-ai/suss/pull/1596)).
- `$stdout << line` is a write ([#1579](https://github.com/nimbuscloud-ai/suss/pull/1579)). `ENV["Q"].presence || "q"` read through a helper has its fallback ([#1554](https://github.com/nimbuscloud-ai/suss/pull/1554)).
- BigQuery reads the chain's table before a row call's first argument ([#1474](https://github.com/nimbuscloud-ai/suss/pull/1474)).

#### Across languages

- A file under a `test`, `tests`, `spec` or `e2e` folder at the top of the project counts as test code. The adapters were handing the rule absolute paths, so it never applied ([#1549](https://github.com/nimbuscloud-ai/suss/pull/1549)).
- An environment read through a helper, or in a Ruby parameter default, records the value it falls back to in Python and Ruby, as it already did in TypeScript ([#1553](https://github.com/nimbuscloud-ai/suss/pull/1553)).
- A status written `x || 500` is claimed only when `x` can be absent ([#1491](https://github.com/nimbuscloud-ai/suss/pull/1491)).

Upgrade with `npm install -D @suss/cli@0.40.0`, or run `npx @suss/cli@0.40.0`.

## 0.39.0 (2026-11-10)

0.39.0 reads Prisma and Drizzle queries the way you write them, so a summary says which columns a query picks rows by and which fields it touches, including when the client is generated into the project, handed to a transaction callback, or read before anyone installs the project's dependencies.

### Background

When suss reads a call into a database client, it writes a storage access into the summary: which table, whether it reads or writes, the fields it touches, and the selector, meaning the columns it picks rows by. The checker compares those accesses with the schema and with every other unit that touches the same table. An access suss could not read was left out, so a query it didn't understand looked the same as no query at all.

This release widens what suss reads in both TypeScript ORMs. It also moves the Prisma and Drizzle packs onto `@suss/recognize`, where a pack is a declaration that the TypeScript, Python and Ruby adapters all run, instead of code that walks the TypeScript syntax tree.

### Breaking changes

These affect pack authors only. Extracting a project does not change because of them.

- The AWS Lambda pack no longer exports `awsLambdaDiscovery` or `lambdaEntryPoints`, and `@suss/extractor` no longer exports `DeclaredEntryPoint` or `DeclaredEntryUnit`. A Python or Ruby pack that listed `entryPoints` now declares a `manifest` pattern under `declaredDiscovery`, the way the Lambda packs do:

  ```ts
  declaredDiscovery: [{ kind: "handler", match: { type: "manifest", entries: (file) => [...] } }]
  ```

### Prisma queries, read the way you write them

suss read the top level of a Prisma filter, so a key such as `OR` came out as a column, and a filter on a related model came out as nothing:

```ts
await this.prisma.payout.findMany({
  where: {
    OR: [
      { method: "stablecoin" },
      { status: "pending", partner: { stripeRecipientId: { not: null } } },
    ],
  },
});
```

```
0.38.2  read Payout  selector ["OR"]
0.39.0  read Payout  selector ["method", "status"]
        read Payout  relationPath ["partner"]  fields ["stripeRecipientId"]
```

It also missed a client the project generates into its own source and imports by a bare path through `baseUrl` or `paths`, before anyone runs `prisma generate`. That is how a NestJS app usually wires Prisma, so every query in such an app went unread:

```ts
// tsconfig.json:          "baseUrl": "./"
// prisma/schema.prisma:   generator client { output = "../src/generated/prisma" }
import { PrismaClient } from "src/generated/prisma/client";
export class PrismaService extends PrismaClient {}
```

suss now reads:

- a generated client imported through `baseUrl` or `paths` ([#1447](https://github.com/nimbuscloud-ai/suss/pull/1447));
- the `tx` a `$transaction` callback is handed ([#1443](https://github.com/nimbuscloud-ai/suss/pull/1443));
- `AND`, `OR` and `NOT` as the filters they combine ([#1440](https://github.com/nimbuscloud-ai/suss/pull/1440));
- a relation filter as a read of the related rows ([#1441](https://github.com/nimbuscloud-ai/suss/pull/1441));
- a compound unique key such as `domain_key: { domain, key }` as the columns it picks by ([#1446](https://github.com/nimbuscloud-ai/suss/pull/1446));
- the `where` of a nested operation such as `connectOrCreate` ([#1437](https://github.com/nimbuscloud-ai/suss/pull/1437));
- a nested `create` as a write of the parent's key on the new row ([#1442](https://github.com/nimbuscloud-ai/suss/pull/1442));
- `findUniqueOrThrow` and `findFirstOrThrow` ([#1448](https://github.com/nimbuscloud-ai/suss/pull/1448)).

The checker also counts an `include` or a relation filter as a read of the key the join uses ([#1439](https://github.com/nimbuscloud-ai/suss/pull/1439)).

| Project | 0.38.2 | 0.39.0 |
|---|---:|---:|
| A public NestJS server with Prisma: storage accesses | 0 | 744 |
| A public Next.js app with Prisma: storage accesses | 7,826 | 11,655 |
| The same app: columns that pick rows | 6,894 | 10,032 |
| The same app: accesses that name their fields | 3,740 | 6,623 |

The NestJS server imports its generated client through `baseUrl`, so 0.38.2 read none of its queries. Reading them costs time, and the numbers are under Performance. The Prisma pack is also a `@suss/recognize` declaration now, with the same output ([#1452](https://github.com/nimbuscloud-ai/suss/pull/1452)).

### Drizzle without its dependencies installed

suss found a Drizzle database only by the type `drizzle-orm` declares for it. A first run on a fresh clone has no `node_modules`, so nothing was typed and no builder call was recorded. A database made by `drizzle(...)` from `drizzle-orm` or one of its driver subpaths now counts as well ([#1462](https://github.com/nimbuscloud-ai/suss/pull/1462)).

```ts
import { and, eq, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { users } from "./schema";

export const db = drizzle(postgres(process.env.POSTGRES_URL!));

export async function getUser(id: number) {
  return db.select().from(users).where(and(eq(users.id, id), isNull(users.deletedAt)));
}
```

```
0.38.2  (no storage access without node_modules)
0.39.0  read users  selector ["id", "deletedAt"]
```

On a public Next.js starter that uses Drizzle, read without its dependencies, the builder calls recorded go from 0 to 20. Two more cases read correctly: a select kept in a variable before `.from` ([#1459](https://github.com/nimbuscloud-ai/suss/pull/1459)), and a condition that reads a column off another name for the same table, such as `const u = users` ([#1463](https://github.com/nimbuscloud-ai/suss/pull/1463)).

### Worktrees share one extraction cache

Every git worktree of a repository now uses the main checkout's extraction cache, so the first run in a new worktree reads only the files that differ from what another checkout already stored ([#1376](https://github.com/nimbuscloud-ai/suss/pull/1376)).

```
$ suss extract -p tsconfig.json -f express -o out.json
Wrote 1 summary to out.json in 0.23s
$ git worktree add ../feature HEAD && cd ../feature
$ suss extract -p tsconfig.json -f express -o out.json
Wrote 1 summary to out.json in 0.01s
```

The cache also keeps to a size now, 1 GiB or what `SUSS_CACHE_MAX_MB` says, instead of two entries and eight checkouts, which ten worktrees overran on every run ([#1381](https://github.com/nimbuscloud-ai/suss/pull/1381)). A Python or Ruby run after a file is added or removed replays every record whose dependencies didn't change, where it used to start cold ([#1382](https://github.com/nimbuscloud-ai/suss/pull/1382)).

### Smaller summaries for projects with a generated client

A TypeScript summary writes each named type once, into its `definitions` table. The table followed every type reachable from the first one, so a project that commits a generated client, such as Prisma's, wrote thousands of types the checker never reads. It now keeps a type only when something mentions it within the six levels the checker reads ([#1436](https://github.com/nimbuscloud-ai/suss/pull/1436)).

| Extract against a public app's generated Prisma client | 0.38.2 | 0.39.0 |
|---|---:|---:|
| Types in `definitions` | 9,033 | 48 |
| Summary size | 350 MB | 4.3 MB |
| Time | 24.9 s | 2.1 s |
| Peak memory | 6.7 GB | 1.2 GB |

We compared 164 projects and fixtures before and after. Eight of them have different summaries, and on all eight `suss check --json` gives the same output as before.

### Python repositories name their table

A FastAPI app often reaches its tables through one repository class that every model gets an instance of, with the model passed to the constructor. suss read the table off `self`, so it could not say which table a route reached. It now follows each construction:

```python
@app.get("/tools/{key}")
def get_tool(key: int):
    return Repository(session, Tool).get_one(key)
```

```
$ suss ask "what does GET /tools/{key} reach"
0.38.2  reads postgresql:<unnamed container>  through select(self.model).filter_by(id=key), by calling Repository(session, Tool).get_one
0.39.0  reads postgresql:Tool                 through select(self.model).filter_by(id=key), by calling Repository(session, Tool).get_one
```

On a public FastAPI app with forty repositories, the routes that reach a named table went from 8 to 61 of 196 ([#1375](https://github.com/nimbuscloud-ai/suss/pull/1375)).

### One pack declaration for TypeScript, Python and Ruby

A pack written with `@suss/recognize` now runs in the Python and Ruby adapters as well as TypeScript ([#1385](https://github.com/nimbuscloud-ai/suss/pull/1385), [#1386](https://github.com/nimbuscloud-ai/suss/pull/1386)). The BigQuery pack for Python and the `pg` pack for Ruby are the first to use it ([#1393](https://github.com/nimbuscloud-ai/suss/pull/1393)). A declared pack can also find its units: by a manifest such as a SAM template, by a named export, by a subclass, by a directive such as `"use server"`, or by a function a registration call is handed ([#1454](https://github.com/nimbuscloud-ai/suss/pull/1454)). The AWS Lambda packs now find handlers through one manifest pattern in all three languages ([#1456](https://github.com/nimbuscloud-ai/suss/pull/1456)). For pack authors, [Write a pack](https://github.com/nimbuscloud-ai/suss/blob/main/docs/packs/write-a-pack.md) and [patterns](https://github.com/nimbuscloud-ai/suss/blob/main/docs/packs/patterns.md) cover the new members.

### Performance

Most projects extract in the same time as 0.38.2. Two take longer, each because it reads more. The times are the mean of three runs on each version, on one machine with nothing else running:

| Project | 0.38.2 | 0.39.0 | Peak memory |
|---|---:|---:|---|
| A public Next.js app | 39 s | 51 s | 5.3 to 5.6 GB |
| A public NestJS server with Prisma | 3.7 s | 5.3 s | 0.9 to 1.1 GB |
| A public Next.js app with Prisma | 80 s | 70 s | 5.3 to 5.6 GB |
| A large public NestJS server with TypeORM | 131 s | 134 s | unchanged |
| A public NestJS server with TypeORM | 22.7 s | 23.7 s | unchanged |
| A public Rails app | 14 s | 15 s | unchanged |
| A public FastAPI app | 8.7 s | 8.7 s | unchanged |

The first Next.js app now follows `fn.call`, `fn.apply` and `fn.bind`, and reads 292 functions it used to stop at. That change accounts for 9 of the 12 seconds the app gained ([#1438](https://github.com/nimbuscloud-ai/suss/pull/1438)). The NestJS server with Prisma reads 744 queries it read none of before.

### Fixes and improvements

#### TypeScript

- A handler that returns every response through a function of its own gets its transitions ([#1435](https://github.com/nimbuscloud-ai/suss/pull/1435)).
- The reachable closure follows `fn.call`, `fn.apply` and `fn.bind` ([#1438](https://github.com/nimbuscloud-ai/suss/pull/1438)).
- A timer set inside a callback gets its own unit ([#1392](https://github.com/nimbuscloud-ai/suss/pull/1392)), and so does an effect written `React.useEffect` ([#1394](https://github.com/nimbuscloud-ai/suss/pull/1394)).
- A call written as a concise arrow's body is recorded as an effect ([#1391](https://github.com/nimbuscloud-ai/suss/pull/1391)).
- A route handler keeps its id when another route joins its file ([#1397](https://github.com/nimbuscloud-ai/suss/pull/1397)).
- A claimed callback no longer pairs with the route its parent serves ([#1425](https://github.com/nimbuscloud-ai/suss/pull/1425)), and everything it does is put on the claim ([#1418](https://github.com/nimbuscloud-ai/suss/pull/1418), [#1419](https://github.com/nimbuscloud-ai/suss/pull/1419)).
- A call suss could not follow is noted only on the unit whose body makes it ([#1396](https://github.com/nimbuscloud-ai/suss/pull/1396)).
- A generated module imported through `baseUrl` or `paths` is read as the package it copies ([#1447](https://github.com/nimbuscloud-ai/suss/pull/1447), [#1450](https://github.com/nimbuscloud-ai/suss/pull/1450)).
- The functions inside an object a factory returns are listed as exports ([#1449](https://github.com/nimbuscloud-ai/suss/pull/1449)).
- A name imported under another name is read as the export it is ([#1408](https://github.com/nimbuscloud-ai/suss/pull/1408), [#1458](https://github.com/nimbuscloud-ai/suss/pull/1458)).
- An AppSync resolver in a Lambda is bound over `aws-https`, as the AppSync contract and the Python and Ruby packs bind it ([#1461](https://github.com/nimbuscloud-ai/suss/pull/1461)).
- `--files` reads a named file the way a full run reads it ([#1429](https://github.com/nimbuscloud-ai/suss/pull/1429)).

#### Python and Ruby

- Python follows a name a package brings in with `from x import *` ([#1377](https://github.com/nimbuscloud-ai/suss/pull/1377)).
- A Python Lambda handler bound to a def in its module, `handler = run_nightly`, gets the def's unit ([#1451](https://github.com/nimbuscloud-ai/suss/pull/1451)).
- A raw SQL effect spells its callee and operation the way TypeScript does ([#1388](https://github.com/nimbuscloud-ai/suss/pull/1388)).
- Ruby states a constant only a library defines as imported from the global module ([#1404](https://github.com/nimbuscloud-ai/suss/pull/1404)).

#### Packs

- Mongoose finds a model's collection in a function the run reaches as a library ([#1387](https://github.com/nimbuscloud-ai/suss/pull/1387)).
- react-query reads a `queryFn` written as a method, a hook a project file re-exports, an options object passed by name, and options after an `undefined` argument ([#1411](https://github.com/nimbuscloud-ai/suss/pull/1411), [#1412](https://github.com/nimbuscloud-ai/suss/pull/1412), [#1414](https://github.com/nimbuscloud-ai/suss/pull/1414), [#1415](https://github.com/nimbuscloud-ai/suss/pull/1415)).
- The SQS and EventBridge configured producers read their subject and body the way the SDK sends do, send once per member of a union subject, and compare a `JSON.stringify` body as the object inside ([#1399](https://github.com/nimbuscloud-ai/suss/pull/1399), [#1401](https://github.com/nimbuscloud-ai/suss/pull/1401), [#1403](https://github.com/nimbuscloud-ai/suss/pull/1403)).
- A stub written the way the guide teaches records its send ([#1389](https://github.com/nimbuscloud-ai/suss/pull/1389)).
- A test that calls `describe` and `it` as globals is read as vitest's ([#1379](https://github.com/nimbuscloud-ai/suss/pull/1379)).
- Every SQL access writes its operation before its selector ([#1390](https://github.com/nimbuscloud-ai/suss/pull/1390)).
- A pack hook or a declared recognizer that throws no longer stops the run, and the throw goes on the pack's tally ([#1420](https://github.com/nimbuscloud-ai/suss/pull/1420), [#1426](https://github.com/nimbuscloud-ai/suss/pull/1426), [#1427](https://github.com/nimbuscloud-ai/suss/pull/1427)).

#### ask

- `what reaches <target>` leaves the functions on the way out of its list ([#1378](https://github.com/nimbuscloud-ai/suss/pull/1378)).

#### Supervisor plugin

- When a compare runs out of time, the report says the limit it was given, such as `500ms`, where it could say "did not finish within 0s" ([#1465](https://github.com/nimbuscloud-ai/suss/pull/1465)).

Upgrade with `npm install -g @suss/cli@0.39.0`, or `npx @suss/cli@0.39.0`.

## 0.38.2 (2026-10-31)

0.38.2 reads Ruby and Python projects in 35 to 40% less time, makes the rules engine cheaper in every language, follows Python routes into generic repositories, and stops Ruby files that reopen a module from listing each other as imports.

### Background

suss reads Ruby and Python source with tree-sitter, a parser that runs as WebAssembly. Each time an adapter asked a node for its type, its children or its text, the question went into WebAssembly and the answer came back as a new JavaScript object. Once the source is read, suss works out what values come down to with a rules engine, which matches each rule against the facts it has one part of the rule at a time.

In 0.38.2 the Ruby and Python adapters copy each parse into plain JavaScript objects once and free tree-sitter's copy. The rules engine works out once per rule what each step of that matching needs, where it used to work it out again at every step.

### Faster reads

Both changes write the same summaries as before:

- The Ruby and Python adapters read a JavaScript copy of each parse, so asking a node for its children or its text no longer goes through WebAssembly ([#1370](https://github.com/nimbuscloud-ai/suss/pull/1370)).
- The rules engine numbers each rule's variables and keeps their values in one array. For each set of the rule's parts that have matched, it works out once which values the remaining parts are looked up by. It still picks the next part the same way, so it derives the same facts in the same order ([#1371](https://github.com/nimbuscloud-ai/suss/pull/1371)).

| Project | 0.38.1 | 0.38.2 |
|---|---:|---:|
| mastodon (Ruby) | 23.5 s | 14.0 s |
| A private Rails app | 26.3 s | 15.8 s |
| dispatch (Python) | 12.8 s | 8.3 s |
| A private Cloudflare worker (TypeScript) | 94 s | 86 s |

Peak memory on mastodon falls from 3.1 GB to 2.3 GB, and on the Rails app from 3.2 GB to about 2.5 GB. A TypeScript project that spends less of its time in the rules, such as cal.com, reads in the same time as before.

### Ruby files that reopen a module no longer import each other

Ruby lets any number of files open the same module. suss read the name in `module Admin` as a use of `Admin`, so every file that opened `Admin` was recorded as importing the first file that declared it:

```ruby
# app/controllers/admin/base_controller.rb
module Admin
  class BaseController < ApplicationController
```

```
0.38.1  "moduleImports": ["app/controllers/admin/account_actions_controller.rb", "app/controllers/application_controller.rb", ...]
0.38.2  "moduleImports": ["app/controllers/application_controller.rb", ...]
```

suss builds the module graph from `moduleImports` to work out which files run inside a deployable unit, such as a Lambda handler, so those false edges could pull in files a handler never loads. On mastodon, 52 files listed one of these imports. Upgrading changes `moduleImports` in Ruby summaries once, and only by removing entries ([#1369](https://github.com/nimbuscloud-ai/suss/pull/1369)).

### Python routes that go through a generic repository

A FastAPI app often reaches its tables through one repository class that many models share, made once per model and handed out by properties:

```python
class RepositoryGeneric[Schema, Model]:
    def get_one(self, key): ...

class GroupRepositoryGeneric[Schema, Model](RepositoryGeneric[Schema, Model]):
    ...

class BaseController:
    @property
    def repos(self):
        if not self._repos:
            self._repos = AllRepositories(self.session)
        return self._repos
```

suss read the base `RepositoryGeneric[Schema, Model]` as nothing, so the subclass inherited none of its methods, and it never found what a property's getter stores on the instance. A route's call such as `self.repos.tools.get_one(id)` linked to nothing, and on mealie 22 of 196 routes reached the database at all. In 0.38.2, 87 do. Most of them reach it through a method such as `select(self.model)`, where the table depends on which repository the route went through, and those show the table as `postgresql:<unnamed container>`.

A variable declared as one of SQLAlchemy's own types, such as `query: Select`, is no longer read as the model a query works on. A pagination helper that takes one used to read a table called `Select`. Upgrading adds call links and summaries to Python projects written this way ([#1373](https://github.com/nimbuscloud-ai/suss/pull/1373)).

Upgrade with `npm install -g @suss/cli@0.38.2`, or `npx @suss/cli@0.38.2`.

## 0.38.1 (2026-10-30)

0.38.1 reads TypeScript projects faster where suss asks about the same values many times, and prints an object type's members in one order however suss came to the type.

### Faster TypeScript reads

To work out what a value comes down to, such as the function a route runs or the object a client was built from, suss asks its fact store, and it remembers the answer. Until now it threw every remembered answer away as soon as it read another fact. It reads facts all through a run, so a project that asks about the same values many times kept working out answers that hadn't changed. Two changes cut that, and both write the same summaries as before:

- An answer suss has had to work out a second time now keeps a list of the facts it looked up, and suss keeps the answer until a fact arrives that one of those lookups would find ([#1367](https://github.com/nimbuscloud-ai/suss/pull/1367)).
- The rules engine remembers, for the rest of one evaluation, which rules have the facts to run, where it used to check every rule again each round. Looking for GraphQL clients, suss also stops asking where calls imported from other packages come from ([#1366](https://github.com/nimbuscloud-ai/suss/pull/1366)).

| Project | 0.38.0 | 0.38.1 |
|---|---:|---:|
| A private Cloudflare worker | 113 s | 92 s |
| A private frontend of about 1.4 million lines | 132 s | 127 s |

A project that asks about each value only a few times, such as cal.com, reads in the same time as before.

### Object types print their members by name

TypeScript lists the members of an object type it builds, such as `Omit<A & B, "x">` or a mapped type, in the order it happened to create them. A summary could then print the same type two ways, depending on what suss had read before it, so a run with a warm cache and a run without one could disagree. Object members now print by name, as union members already did:

```tsx
export function Profile(props: { id: number; completedOnboarding?: boolean }) {
```

```
0.38.0  "shape":{"type":"ref","name":"{ id: number; completedOnboarding?: boolean | undefined; }"}
0.38.1  "shape":{"type":"ref","name":"{ completedOnboarding?: boolean | undefined; id: number; }"}
```

The first run after upgrading changes the text of those types once. A diff between summaries written by 0.38.0 and by 0.38.1 shows their members reordered, and the short hash in a type definition's name changes with them ([#1365](https://github.com/nimbuscloud-ai/suss/pull/1365)).

## 0.38.0 (2026-10-27)

0.38.0 reads a large TypeScript project in less than half the time and memory 0.37.1 needed, and writes summary files about a tenth the size, which moves the summary format to version 7.

### Breaking changes

**A summaries file writes a repeated value once.** An object or array that appears more than once, and prints to 32 characters or more, is written in full the first time and as a reference after that. Before:

```
{"schemaVersion":6,"kind":"client","transitions":[{"id":"Orders.list:return:none:a57768c","effects":[{"type":"invocation","callee":"fetchOrders","args":[]}]}]},
{"schemaVersion":6,"kind":"client","transitions":[{"id":"Orders.refresh:return:none:a57768c","effects":[{"type":"invocation","callee":"fetchOrders","args":[]}]}]}
```

After:

```
{"schemaVersion":7,"kind":"client","transitions":[{"id":"Orders.list:return:none:a57768c","effects":[{"$def":1,"$value":{"type":"invocation","callee":"fetchOrders","args":[]}}]}]},
{"schemaVersion":7,"kind":"client","transitions":[{"id":"Orders.refresh:return:none:a57768c","effects":[{"$ref":1}]}]}
```

`suss check`, `inspect`, `ask`, `map` and the MCP server read both versions. So do `parseSummaries` and `readSummaryFile` from `@suss/behavioral-ir`, and what they return doesn't change. A tool that parses a summaries file with plain `JSON.parse` has to put the values back itself: replace `{"$def":n,"$value":v}` with `v`, and `{"$ref":n}` with a copy of the `v` of the `$def` with the same `n`, reading the lines in order. [Summary format](/reference/summary-format#values-written-once) describes it ([#1361](https://github.com/nimbuscloud-ai/suss/pull/1361)).

### Faster TypeScript reads in less memory

A large TypeScript project took minutes to read and needed more heap than the 8 GB `suss check` gives each read, so a bare `check` over a monorepo with a big frontend ran out of memory. Several changes cut both, and each writes the same summaries as before:

- When suss asks its fact store a question it asked before, and no new facts have arrived since, it reuses the earlier result ([#1352](https://github.com/nimbuscloud-ai/suss/pull/1352)).
- A body several units read is walked once ([#1356](https://github.com/nimbuscloud-ai/suss/pull/1356)), and each effect's key is worked out once per summary ([#1357](https://github.com/nimbuscloud-ai/suss/pull/1357)).
- suss checked whether an overloaded call's argument was untyped only after printing every overload's return type. It now checks first ([#1353](https://github.com/nimbuscloud-ai/suss/pull/1353)). Two narrower questions are asked only when they can matter ([#1354](https://github.com/nimbuscloud-ai/suss/pull/1354), [#1355](https://github.com/nimbuscloud-ai/suss/pull/1355)).
- The fact store kept a map for every column of every fact, and an array for every value in a column's index, though most facts have a node id of their own. It now keeps a fact's key at the first column no other fact shares, and a lone tuple without an array around it. On the private frontend below that took the live heap from 8.3 GB to 7.0 GB, and the saving reaches Python and Ruby reads too ([#1360](https://github.com/nimbuscloud-ai/suss/pull/1360)).

| Project | 0.37.1 | 0.38.0 |
|---|---:|---:|
| A private frontend of about 1.4 million lines | 282 s, and more heap than the default 8 GB | 132 s in the default 8 GB |
| mastodon (Ruby), peak memory | 3.9 GB | 3.0 GB |
| dispatch (Python), peak memory | 2.3 GB | 1.5 GB |
| cal.com `apps/web` | 38 s, 5.2 GB | 40 s, 5.1 GB |

cal.com is about 2 seconds slower, because writing a file with each repeated value once takes longer than writing it plain.

### Summary files about a tenth the size

A GraphQL client summary has a copy of its component's transitions, so a component with 68 operations wrote the same 34 transitions 68 times. With the format change above, the private frontend's summaries went from 653 MB to 52 MB, and reading them back from 7.8 s to 5.2 s. Every summary reads back the same as before ([#1361](https://github.com/nimbuscloud-ai/suss/pull/1361)).

### Tests no longer stand in for a wrapper's callers

suss reads a project's own REST or GraphQL wrapper once for each caller, to work out the request each one sends. A test calling the wrapper passes stand-in values, which describe no request the app makes. A Cloudflare worker whose tests called its fetch handler about a thousand times took more than four hours to read. suss now leaves out a test file's calls to a production wrapper, and that worker reads in about two minutes ([#1358](https://github.com/nimbuscloud-ai/suss/pull/1358), [#1359](https://github.com/nimbuscloud-ai/suss/pull/1359)).

### Fixes

- A number written with underscores, such as `ENV.fetch("MAX_FOLLOWS_THRESHOLD", 7_500)`, read as `null` in Ruby and Python, and mastodon's summaries then failed validation in `suss check`. Ruby, Python and TypeScript now read underscores, base prefixes, and Ruby's leading-zero octal ([#1362](https://github.com/nimbuscloud-ai/suss/pull/1362)).

## 0.37.1 (2026-10-26)

0.37.1 reads large TypeScript projects in well under half the time 0.37.0 took, and lets `suss map` list every finding and write its data as JSON.

### Faster TypeScript reads

A large TypeScript project could take many minutes and many gigabytes to read. Four changes cut that down, and each one writes the same summaries as before:

- suss printed a type's text every time the code mentioned the type, and printing is slow because the compiler works out how to name each symbol in it. It now prints each type once at each place ([#1344](https://github.com/nimbuscloud-ai/suss/pull/1344)).
- To check whether an environment read has a default, suss wrapped every node of the function in a ts-morph object that lives for the rest of the run. It now wraps only the identifiers spelled like the variable ([#1345](https://github.com/nimbuscloud-ai/suss/pull/1345)).
- Most of the adapter's other walks did the same, wrapping every identifier, token and type annotation they passed. They now read the compiler's nodes, wrap only the kinds they act on, and skip type syntax ([#1348](https://github.com/nimbuscloud-ai/suss/pull/1348)).
- Node gives a process a 16 MB young generation, the part of the heap where new objects start, and suss spent almost half of a large read collecting it. Each read now starts with 256 MB, or a sixteenth of the heap when the heap is smaller. A size you set in `NODE_OPTIONS` or on the node command line is kept ([#1350](https://github.com/nimbuscloud-ai/suss/pull/1350)).

| Project | 0.37.0 | 0.37.1 |
|---|---:|---:|
| cal.com `packages/features` | 232 s, 9.9 GB | 46 s, 4.5 GB |
| A private frontend of about 1.4 million lines | 706 s | 282 s |

### Every finding in the map

`suss map` showed a finding only inside the route or field it was on, so you had to open routes one at a time, and a finding on no route at all showed only as a count. Browse now has a Findings tab with one line per finding, errors first and grouped by kind, with the route it is on and the lines on each side. You can filter by severity, by kind, and by whether the finding is on a route. Past 200 findings of one kind, the tab gives the rest as a count ([#1347](https://github.com/nimbuscloud-ai/suss/pull/1347)).

### The map as JSON

`suss map --json` writes the data the page is drawn from to `.suss/map.json`: every route and field with its outcomes, what it reads and writes, its callers and its findings, plus the tables, env vars and cards. The format has a `version`, which goes up when a field changes meaning or goes away. The examples on suss.sh have a copy beside each page ([#1346](https://github.com/nimbuscloud-ai/suss/pull/1346)).

### Fixes

- A function whose types lead through a long chain of named types, such as Prisma's, could fail to read with "Maximum call stack size exceeded" on some runs and not others, and its summary then described none of its body. suss now expands each named type after the one that mentions it ([#1349](https://github.com/nimbuscloud-ai/suss/pull/1349)).
- A bare `suss check` or `suss map` with no `suss.json` gives each pack the options `suss init` works out for it, such as the database `activerecord` reads from `config/database.yml`. On a private Rails app the map went from 0 tables to 78 ([#1343](https://github.com/nimbuscloud-ai/suss/pull/1343)).
- The map examples on suss.sh are rebuilt with this release ([#1342](https://github.com/nimbuscloud-ai/suss/pull/1342)).

### Known issues

- The private frontend above needs about 18 GB of heap, and suss gives a read 8 GB unless you set more, so the read stops with "JavaScript heap out of memory". Give it more with `--read-memory` on `check` and `map`, or `NODE_OPTIONS=--max-old-space-size=20000` on `extract`.

## 0.37.0 (2026-10-26)

0.37.0 follows a request into the background jobs it enqueues, reads the deliveries a CloudFormation template declares, and turns a missing environment variable into one finding per read, with a rule you can paste that keeps working when the code moves.

### Breaking changes

**A `.sussignore` rule for a missing environment variable needs rewriting.** suss used to report one `boundaryFieldUnknown` per deployment and per path through the code that read the variable, and the rule it printed pointed at one path:

```yaml
- kind: boundaryFieldUnknown
  consumer: { transitionId: "chargeCard:return:da39a3e" }
```

Now there is one finding per place the code reads the variable, listing the deployments that run that code without declaring it, and the rule gives the variable and those deployments:

```yaml
- kind: boundaryFieldUnknown
  boundary: "runtime-config STRIPE_API_KEY"
  consumer: { field: "STRIPE_API_KEY" }
  deployments: ["Checkout"]
```

A rule keyed on `transitionId` no longer matches, so the finding comes back. Delete it, run `suss check`, and paste the rule printed under the finding. A deployment the rule leaves out, including one added later, is still reported ([#1325](https://github.com/nimbuscloud-ai/suss/pull/1325), [#1338](https://github.com/nimbuscloud-ai/suss/pull/1338), [#1339](https://github.com/nimbuscloud-ai/suss/pull/1339)).

**OpenAPI summaries are labelled by the spec's path.** `openapi:openapi.yaml` is now `openapi:api/openapi.yaml`, as the CloudFormation and serverless readers already label their documents. A `.sussignore` rule that gives only the file name still matches. A `check --since` against summaries from 0.36.0 sees each OpenAPI operation as renamed once ([#1340](https://github.com/nimbuscloud-ai/suss/pull/1340)).

### Changes to the summary format

- `config-read` effects record `default`, the value a read falls back to when the variable is unset, when it settles to one ([#1332](https://github.com/nimbuscloud-ai/suss/pull/1332)).
- OpenAPI operations and GraphQL schema fields record the line they are declared on, where every one used to be line 0 ([#1340](https://github.com/nimbuscloud-ai/suss/pull/1340)).
- Template summaries point at their resource's line instead of line 1, and EventBridge rules record `metadata.messageBus.eventPattern`. A template delivery is a summary marked `metadata.messageBus.wiring` ([#1331](https://github.com/nimbuscloud-ai/suss/pull/1331)).
- `.sussignore` rules take `deployments` ([#1339](https://github.com/nimbuscloud-ai/suss/pull/1339)).

### Background jobs

A Rails request that enqueues a job used to stop at the enqueue, and the job's own reads and writes belonged to nobody:

```ruby
ReportExportJob.perform_later(export.id)
```

The new `activejob`, `sidekiq`, `celery` and `bullmq` packs make each job's handler a consumer and each enqueue a send to it. `suss ask "what does ExportsController#create reach"` now goes on into `ReportExportJob#perform` and the tables it touches, and `.delay()` in Celery and `queue.add()` in BullMQ do the same. A job is never reported as an orphan from either end, since a scheduler config or another service can enqueue it, and Celery's `send_task` usually sends to a worker in another service. `suss init` suggests the packs from your Gemfile, requirements or package.json ([#1327](https://github.com/nimbuscloud-ai/suss/pull/1327), [#1328](https://github.com/nimbuscloud-ai/suss/pull/1328), [#1329](https://github.com/nimbuscloud-ai/suss/pull/1329), [#1326](https://github.com/nimbuscloud-ai/suss/pull/1326)).

### Deliveries a CloudFormation template declares

suss reported dead-letter queues as unused and queue consumers as orphans, because nothing in code sends to them:

```yaml
OrdersQueue:
  Type: AWS::SQS::Queue
  Properties:
    RedrivePolicy:
      deadLetterTargetArn: !GetAtt OrdersDlq.Arn
```

The CloudFormation reader now reads a queue's redrive, a dead-letter config, Lambda destinations, SNS subscriptions to SQS, S3 notifications, pipes, schedules and alarm actions as deliveries. An EventBridge send pairs with a rule when the rule's pattern lets it through, so a send from a source the pattern does not list is an orphan. A rule that also filters on `detail` matches only possibly, and nothing is compared across it ([#1331](https://github.com/nimbuscloud-ai/suss/pull/1331)).

AppSync fields declared in a nested stack now pair with the Lambda behind them, through the parameters the parent stack passes, in TypeScript, Python and Ruby ([#1336](https://github.com/nimbuscloud-ai/suss/pull/1336)).

### One environment variable finding per read

A flag read in a shared `utils.ts` was reported missing from every function that imported the file, though only one of them called it. A function is now charged only with the reads its own calls reach. On one public SAM app with 25 handlers, the false errors went from 24 to 0. Reads behind a call suss cannot follow are listed under `unchecked.runtimeConfig` instead of being reported ([#1322](https://github.com/nimbuscloud-ai/suss/pull/1322), [#1323](https://github.com/nimbuscloud-ai/suss/pull/1323)).

Each finding now covers one read, lists the deployments that lack the variable, and the rule it prints is the one above. A fallback after a call that keeps a missing value missing, such as `ENV["X"].presence || "dev"`, counts as a default ([#1325](https://github.com/nimbuscloud-ai/suss/pull/1325), [#1330](https://github.com/nimbuscloud-ai/suss/pull/1330)).

### suss map

The page is easier to read:

- Each outcome of a route takes one line: its status, when it happens, and where.
- A route or field a spec declares links to the line in the spec, and one nothing serves says why suss didn't find what serves it.
- Every GraphQL type name links, enums, unions and scalars included.
- The env list shows each variable's default, and groups the variables a config file such as `config/database.yml` reads when the app boots. Those reads never showed in 0.36.0.
- A project with thousands of findings keeps a small page: each entry lists ten findings of a kind and counts the rest ([#1335](https://github.com/nimbuscloud-ai/suss/pull/1335), [#1340](https://github.com/nimbuscloud-ai/suss/pull/1340)).

### Large repositories without a suss.json

A bare `suss map` or `suss check` on a large monorepo used to print one line and then nothing for half an hour. With no `suss.json`, it now runs the reads `suss init` would write, one per workspace package, each in its own process with a time and memory limit, several at once, and prints each one as it starts and ends:

```
23 reads, 3 at a time, each stopped after 20m 0s:
  [10/23] suss extract --lang typescript --dir apps/web ...: 3791 summaries in 2m 40s
  [23/23] suss extract --lang typescript --dir packages/features ...: failed after 20m 0s
```

A read that fails is left out, the rest are checked, and the report says which failed. `--jobs`, `--read-timeout` and `--read-memory` change the limits ([#1333](https://github.com/nimbuscloud-ai/suss/pull/1333)). A package shared between services is read through the services that import it, and `suss init` finds the packages beside it ([#1334](https://github.com/nimbuscloud-ai/suss/pull/1334)).

### Fixes and improvements

- TypeScript follows `new` into the constructor it runs, and reads a parameter default at a call that leaves the argument out ([#1322](https://github.com/nimbuscloud-ai/suss/pull/1322)).
- A graphql-ruby field's outcomes say the type each path resolves to ([#1324](https://github.com/nimbuscloud-ai/suss/pull/1324)).
- A warm `extract` misses the cache after `prisma generate` rewrites the client or an install changes a library a pack reads ([#1337](https://github.com/nimbuscloud-ai/suss/pull/1337)).
- `suss map` is in the quickstart and adoption guides ([#1321](https://github.com/nimbuscloud-ai/suss/pull/1321)).

## 0.34.1 (2026-10-20)

0.34.1 makes a first run on someone else's code report a sixth as many findings, and lets suss read back summary files of any size.

### Changes a run shows

- A summaries file is written one summary per line. It is still one JSON array, so a program that parses it sees the same value, but a script that greps the indented text or diffs files by line sees a different layout. 0.34.1 reads files that earlier releases wrote, and asks you to extract again when one is too large to read whole. ([#1273](https://github.com/nimbuscloud-ai/suss/pull/1273))
- A default `suss check` counts `lowConfidence` notes on its `Not shown:` line instead of in the finding count, so a run with only those notes prints "No findings". `--all`, `--json` and a `--fail-on` that reaches info work as before. ([#1263](https://github.com/nimbuscloud-ai/suss/pull/1263))
- `suss init` prints one section per project it finds, and every command runs from the folder you ran `init` in. Each extract writes its own file, named after its project. ([#1242](https://github.com/nimbuscloud-ai/suss/pull/1242))
- `suss contract` exits 1 when it cannot read a single boundary from a document, where it used to exit 0. ([#1246](https://github.com/nimbuscloud-ai/suss/pull/1246))

### A first run on 30 public apps

The first-run harness in `tools/first-run` runs `suss init` on 30 public apps that keep a server and its client in one repository, then runs every command `init` prints and `suss check --dir` over what they wrote. Each app is pinned to one commit and its dependencies are not installed. On the same commits:

| | 0.34.0 | 0.34.1 |
|---|---:|---:|
| Apps where an extract wrote summaries | 27 | 29 |
| Apps where `check` paired a client with its server or spec | 15 | 19 |
| Findings | 3,266 | 515 |
| Errors among them | 105 | 226 |
| `lowConfidence` notes, which 0.34.1 leaves out of the count | 165 | 520 |

Findings fell on every app where 0.34.0 reported more than a handful, such as dispatch from 1,087 to 86 and twenty from 1,013 to 59. Errors went up because more boundaries pair: on chatwoot, 0.34.0 paired one route with the app's Swagger document and 0.34.1 pairs 151, and 59 of chatwoot's 109 errors are one Rails filter that sends a 403 the document does not declare. ([#1240](https://github.com/nimbuscloud-ai/suss/pull/1240))

### Summary files past 512 MB read back

A large project could write a summaries file that `check --dir` and `inspect --diff` then could not read, stopping with "Cannot create a string longer than 0x1fffffe8 characters". suss now writes one summary per line and reads the file a line at a time. directus `api/` went from 671 MB to 180 MB and reads back in 2.4 seconds with `check --dir`, where 0.34.0 could not read it. cal.com `packages/trpc` went from 533 MB to 179 MB, and `inspect --diff` of it against itself peaks at 1.9 GB instead of 5.3 GB. A file an earlier release wrote still reads when it fits in one string. ([#1273](https://github.com/nimbuscloud-ai/suss/pull/1273))

### Calls to another company's API stay off your routes

A client call to someone else's host, such as `fetch("https://api.github.com/users/" + login)`, used to pair with any route of your app that had the same path, and drew findings about statuses your app sends and that host never does. That call now stays unpaired. A call to your app's own public name pairs when `suss.json` lists that name under `hosts`. A call goes to the route that spells out more of what the call spells, and a Rails route also serves the optional `.:format`. ([#1270](https://github.com/nimbuscloud-ai/suss/pull/1270))

### Rails filters and JSON bodies

A `before_action` that returns early no longer claims a 200 for every route behind it, and `render json:` bodies are read, so each response lists the keys it renders. Filters written as blocks, `rescue_from` handlers a `raise` reaches, the 404 for a missing record, inherited filter statuses, and a filter that responds through a method the including controller supplies are read too. ([#1244](https://github.com/nimbuscloud-ai/suss/pull/1244), [#1253](https://github.com/nimbuscloud-ai/suss/pull/1253), [#1257](https://github.com/nimbuscloud-ai/suss/pull/1257), [#1261](https://github.com/nimbuscloud-ai/suss/pull/1261), [#1265](https://github.com/nimbuscloud-ai/suss/pull/1265), [#1271](https://github.com/nimbuscloud-ai/suss/pull/1271))

### init sets up every project in a repository

At the root of a Python API with a TypeScript client beside it, `init` prints a section for each project, with commands that run from where you ran it. 0.34.0 printed a TypeScript extract that the root refused because it reads as Python. `init` also prints a contract command only when that contract's reader finds something in the file. ([#1242](https://github.com/nimbuscloud-ai/suss/pull/1242), [#1247](https://github.com/nimbuscloud-ai/suss/pull/1247), [#1258](https://github.com/nimbuscloud-ai/suss/pull/1258), [#1260](https://github.com/nimbuscloud-ai/suss/pull/1260), [#1263](https://github.com/nimbuscloud-ai/suss/pull/1263))

### OpenAPI documents split across files

`suss contract --from openapi` resolves every `$ref` against the file it is written in, so a document that keeps its paths in other files reads. 0.34.0 read such a document as empty. ([#1246](https://github.com/nimbuscloud-ai/suss/pull/1246))

### Performance

Each number is the median of three alternating cold runs of 0.34.0 and 0.34.1 on the same corpora, with the same summary counts from both:

| Corpus | 0.34.0 | 0.34.1 | Change |
|---|---:|---:|---:|
| twenty-server, with the packs `suss init` picks | 78.0s | 77.5s | within run-to-run spread |
| twenty-server, with the benchmark packs | 36.6s | 37.6s | +2.8% |
| twenty-front | 84.1s | 79.5s | -5.4% |
| directus `api/` | 73.6s | 72.5s | -1.6% |
| saleor-dashboard | 39.3s | 40.0s | within run-to-run spread |
| saleor-storefront | 6.2s | 6.1s | within run-to-run spread |

twenty-server with the benchmark packs is about one second slower, a little more than the 1.7% the runs vary by. On twenty-front the rules engine went from 14.2 s to 7.0 s, which accounts for the gain there.

### Fixes

- A finding is left out when the checker read one side only in part, and a filter suss read in full counts as the handler's own code. ([#1245](https://github.com/nimbuscloud-ai/suss/pull/1245), [#1248](https://github.com/nimbuscloud-ai/suss/pull/1248), [#1251](https://github.com/nimbuscloud-ai/suss/pull/1251), [#1264](https://github.com/nimbuscloud-ai/suss/pull/1264))
- Test code no longer pairs with the app, a value that only test code writes no longer decides one production code reads, and a spec whose parameter names differ from the route's still pairs. ([#1245](https://github.com/nimbuscloud-ai/suss/pull/1245), [#1256](https://github.com/nimbuscloud-ai/suss/pull/1256), [#1270](https://github.com/nimbuscloud-ai/suss/pull/1270))
- False findings from shared middleware, built Workers, duplicate specs and stories, duplicate document notes and a guessed overload. ([#1262](https://github.com/nimbuscloud-ai/suss/pull/1262), [#1269](https://github.com/nimbuscloud-ai/suss/pull/1269))
- Findings on one pair that say the same thing merge into one, and "several situations under one status" fires only when the bodies differ. ([#1270](https://github.com/nimbuscloud-ai/suss/pull/1270), [#1271](https://github.com/nimbuscloud-ai/suss/pull/1271))
- A client that hands its response to a helper of its own gets the helper's status tests, and a status test with no return in either arm keeps both arms. ([#1266](https://github.com/nimbuscloud-ai/suss/pull/1266), [#1272](https://github.com/nimbuscloud-ai/suss/pull/1272))
- A URL suss cannot pin down no longer pairs with routes it cannot reach, and route paths are written so the other side can meet them. ([#1243](https://github.com/nimbuscloud-ai/suss/pull/1243), [#1267](https://github.com/nimbuscloud-ai/suss/pull/1267))
- Statuses FastAPI, NestJS and Nest exception classes send, the database a Prisma schema says, and the redirect `head` hands back in requests and aiohttp. ([#1244](https://github.com/nimbuscloud-ai/suss/pull/1244), [#1249](https://github.com/nimbuscloud-ai/suss/pull/1249), [#1256](https://github.com/nimbuscloud-ai/suss/pull/1256), [#1260](https://github.com/nimbuscloud-ai/suss/pull/1260))
- Next.js routes a route file re-exports or wraps, Storybook stories through path aliases, and props read in render props and hook callbacks. ([#1259](https://github.com/nimbuscloud-ai/suss/pull/1259), [#1265](https://github.com/nimbuscloud-ai/suss/pull/1265), [#1269](https://github.com/nimbuscloud-ai/suss/pull/1269))
- One unit that cannot be read no longer ends a TypeScript extract, `extract --dir` reads only the directory it was given, and a chain of callbacks stays inside the path budget. ([#1241](https://github.com/nimbuscloud-ai/suss/pull/1241), [#1250](https://github.com/nimbuscloud-ai/suss/pull/1250), [#1252](https://github.com/nimbuscloud-ai/suss/pull/1252))
- Resolution questions about a call's receiver and an argument's parameter no longer walk the whole project, and the Ruby and Python adapters keep fewer syntax nodes in memory. ([#1254](https://github.com/nimbuscloud-ai/suss/pull/1254), [#1255](https://github.com/nimbuscloud-ai/suss/pull/1255), [#1268](https://github.com/nimbuscloud-ai/suss/pull/1268))
- The extraction cache hits again for three or more packages under one tsconfig, and `inspect --diff` no longer reports a PATCH route's twin PUT or a renamed exception the controller still rescues. ([#1260](https://github.com/nimbuscloud-ai/suss/pull/1260), [#1261](https://github.com/nimbuscloud-ai/suss/pull/1261), [#1265](https://github.com/nimbuscloud-ai/suss/pull/1265))

## 0.34.0 (2026-09-28)

0.34.0 lets a coding agent's edits be checked as it makes them, and lets an intent document say where a value has to come from.

### Breaking changes

A check that pairs nothing fails. A bare `suss check`, `check --dir` and `check --since` over summaries that pair nothing exit 1 with a `nothingPaired` finding under `run`, where they used to print "no findings" and exit 0. A two-file `check` with an empty file does the same, and its `--json` output on that failure is `{ findings, run }` instead of a bare array. Pass `--allow-empty` where an empty run is expected. ([#1208](https://github.com/nimbuscloud-ai/suss/pull/1208))

`check` counts what paired. The report opens with `Compared 2 of 3 boundaries`, and "every compared boundary agreed" appears only when every boundary paired. `unmatched.providers` and `unmatched.consumers` now include a summary that paired somewhere else but not at its own boundary, so a job that gates on `--fail-on-unpaired` sees more entries than before. ([#1230](https://github.com/nimbuscloud-ai/suss/pull/1230), [#1234](https://github.com/nimbuscloud-ai/suss/pull/1234))

Flags a command cannot use are refused. `init` and `inspect` refuse a flag they do not take, `check --dir X file.json` is refused where it used to ignore the file, and `extract --out-dir` refuses `--gaps`, `--timing`, `--datalog-profile`, `--no-cache`, `--explain` and `--fail-on-pack-error`. `init --write` writes `suss.json` and each pack's config file without prompting, and without the flag it only prints. ([#1208](https://github.com/nimbuscloud-ai/suss/pull/1208), [#1234](https://github.com/nimbuscloud-ai/suss/pull/1234))

A NestJS `@Post()` handler returns 201, `@HttpCode(n)` sets the status, and every route under `app.setGlobalPrefix("api")` has the prefix in its path. A spec written without the prefix stops pairing with the code, and one written with it starts. ([#1231](https://github.com/nimbuscloud-ai/suss/pull/1231), [#1235](https://github.com/nimbuscloud-ai/suss/pull/1235))

Every Python and Ruby summary used to say `confidence: low`, a setting left over from when those adapters read only decorators. They now carry the score the adapter works out, the way TypeScript summaries do, so most say high. ([#1231](https://github.com/nimbuscloud-ai/suss/pull/1231))

`unlinkedScenario` is a warning, where it was info. A project that runs `suss check --intent` with `--fail-on warning` and has PRD scenarios with neither a link nor a covering test will start failing. Give each one a link or a covering test, or accept it with a `.sussignore` rule that gives the scenario's title under the new `scenario` field. ([#1217](https://github.com/nimbuscloud-ai/suss/pull/1217))

Smaller changes a run shows:

- The first run after upgrading is cold, because the cache format changed. `suss-mcp` writes `.suss/live/` into the project. ([#1226](https://github.com/nimbuscloud-ai/suss/pull/1226))
- A relative pack config path in `suss.json` resolves from the directory `suss.json` is in, not the working directory. ([#1195](https://github.com/nimbuscloud-ai/suss/pull/1195))
- `suss` and `suss-mcp` restart themselves with a larger heap, up to 8 GB, when `NODE_OPTIONS` sets no size. A start takes about 50 ms longer, and a large project's peak memory is higher because V8 collects less often. ([#1222](https://github.com/nimbuscloud-ai/suss/pull/1222))
- A Python or Ruby environment read no longer says `deploymentTarget: "lambda"` or `instanceName: "<unknown>"`, so `inspect --diff` across the upgrade shows a binding change on every read. Findings are the same. ([#1213](https://github.com/nimbuscloud-ai/suss/pull/1213))
- A Drizzle `db.query.<key>` whose key does not resolve to a table records the access with no table, instead of using the key as the table name. ([#1181](https://github.com/nimbuscloud-ai/suss/pull/1181))
- An EventBridge send whose detail type can be one of up to 16 strings becomes one send per string. ([#1156](https://github.com/nimbuscloud-ai/suss/pull/1156))

For library callers:

- `readCallFacts`, `functionOf`, `CallFacts` and `FunctionKey` moved from `@suss/cli` to `@suss/checker`. ([#1213](https://github.com/nimbuscloud-ai/suss/pull/1213))
- In `@suss/resolution`, `answersByKey`, `singleAnswers` and `placeholderValues` are gone. Read answers through `answersFor`, `writtenAnswersFor`, `resolvedFunctions` or `settledFunction`. The relation `holdsDefault` is now `declaresDefault`, and `writtenValueUnder` takes a fourth `ask` argument. ([#1212](https://github.com/nimbuscloud-ai/suss/pull/1212), [#1190](https://github.com/nimbuscloud-ai/suss/pull/1190))
- A `transparentWrappers` entry is `{ module, name, argument }` instead of `{ callee, argument }`. ([#1186](https://github.com/nimbuscloud-ai/suss/pull/1186))
- `@suss/values` keeps a set of up to 16 strings as a set, where it used to widen past 4, so summaries with enum-like values change. ([#1156](https://github.com/nimbuscloud-ai/suss/pull/1156))
- Several unions gained members, which breaks an exhaustive `Record` over them at compile time: a `test` unit kind, an `exit` output, a `stream-write` interaction, four intent finding kinds, and the `unreadValue` and `unfollowedCall` unchecked reasons. Every new field is optional, so a 0.33.1 summary parses on 0.34.0. A 0.33.1 reader rejects a 0.34.0 file that contains one of the new kinds. ([#1217](https://github.com/nimbuscloud-ai/suss/pull/1217), [#1224](https://github.com/nimbuscloud-ai/suss/pull/1224), [#1229](https://github.com/nimbuscloud-ai/suss/pull/1229), [#1238](https://github.com/nimbuscloud-ai/suss/pull/1238))

### A Claude Code plugin checks each edit an agent makes

The supervisor plugin runs suss inside the agent's session. After each edit it re-reads the files that changed and tells the agent what the edit did, before the next edit. When an edit adds a 409 to an Express handler whose client does not handle it, the agent is told `unhandledProviderCase at POST /orders` with both locations, and the next edit's report says the finding is resolved. When the agent stops, the plugin lists every outcome the session changed on both sides of the boundary.

Before it starts, the agent writes down what it means to change (`adds`, `removes`, `changes`, `exits:`), and when it stops, `suss intent check` compares that list against what the session changed. `extract --out-dir` writes the summaries for a partial run, and `check --since <dir>` reports only the findings that are new since a snapshot. [Supervise an agent](/guides/supervise-an-agent) has the setup. ([#1201](https://github.com/nimbuscloud-ai/suss/pull/1201), [#1203](https://github.com/nimbuscloud-ai/suss/pull/1203), [#1206](https://github.com/nimbuscloud-ai/suss/pull/1206), [#1209](https://github.com/nimbuscloud-ai/suss/pull/1209))

The MCP server keeps the program in memory between edits and serves the plugin's hooks over a local socket, and the hooks fall back to the CLI when no server is running. A partial TypeScript run reuses what it worked out for every function the edit did not touch, and Python and Ruby reuse the cache file by file. A leaf edit on a NestJS service went from 14.4 seconds through the CLI to 7.6 through the live server, on a Rails app from 5.0 to 3.0, and on a FastAPI app from 8.1 to 6.5. ([#1215](https://github.com/nimbuscloud-ai/suss/pull/1215), [#1218](https://github.com/nimbuscloud-ai/suss/pull/1218), [#1226](https://github.com/nimbuscloud-ai/suss/pull/1226), [#1233](https://github.com/nimbuscloud-ai/suss/pull/1233))

### An intent can say where a value comes from

suss records where each column a query picks rows by, and each column it writes, got its value, and an intent document can say where it has to come from:

```yaml
results:
  - reads: postgresql:orders
    by: [tenant_id]
    from: { tenant_id: input.auth.tenantId }
```

When the code takes the tenant from somewhere else, such as the request body, `suss check --intent` reports `valueFromElsewhere` with both sources. A conversion such as `Number(x)`, `int(x)` or `x.to_i` does not break the chain, and a value that goes through a helper suss cannot see into is listed as unchecked. This works in TypeScript, Python and Ruby, including SQLAlchemy filters and raw SQL placeholders. ([#1229](https://github.com/nimbuscloud-ai/suss/pull/1229))

### A PRD scenario can name the test that covers it

A scenario lists the test that covers it under `coveredBy`, and suss reads tests from vitest, pytest, RSpec and Minitest:

```yaml
coveredBy: packages/checker/src/since/changesSince.test.ts > findingsSince > splits the findings into new and gone, by identity
coveredBy: tests/test_orders.py::TestCancel::test_second_time
coveredBy: spec/models/order_spec.rb > Order > #cancel > changes nothing the second time
```

`suss extract -f vitest --intent intent/` (or `-f pytest`, `-f rspec`, `-f minitest`) reads only the tests the PRDs list, and `suss check --intent intent/` reports a listed test that is gone or renamed (`missingCoveringTest`), one marked to be skipped (`coveringTestSkipped`), and one whose calls never reach what the scenario is about, or reach it only through a mock (`testMissesSubject`). A test whose calls suss could not follow is listed as unchecked instead of reported as missing its subject. A test runs through its fixtures, `let` and `subject` blocks, setup methods and shared examples, and new `factory-bot` and `fabrication` packs say which class a factory builds. On mastodon, 164 of 204 listed RSpec examples count as covering their model and 10 are unchecked. A scenario can also say an effect happens on every path with `always`. ([#1211](https://github.com/nimbuscloud-ai/suss/pull/1211), [#1217](https://github.com/nimbuscloud-ai/suss/pull/1217), [#1238](https://github.com/nimbuscloud-ai/suss/pull/1238))

The activerecord pack reads `scope :x, -> { ... }` as a class method on the model, so a call to a scope reaches the scope's body and its table reads, including a scope a concern defines. ([#1238](https://github.com/nimbuscloud-ai/suss/pull/1238))

### What a command prints and how it exits

Writes to stdout and stderr are recorded as effects, `process.exit`, `sys.exit` and `exit` end a path with their code, and the flags a command reads from its parser are its inputs, in all three languages. An intent can say `exits: 1`, and `check --intent` compares it. ([#1224](https://github.com/nimbuscloud-ai/suss/pull/1224))

### Repositories and clients a framework injects

A new `typeorm` pack reads repositories and data sources NestJS injects into a constructor, and the Prisma pack finds a `PrismaService` that extends the client. On twenty-server, 517 of 578 repository calls now record their table, and on ghostfolio, 136 of 140 calls through an injected Prisma client do. The Prisma pack also finds a client before `prisma generate` has run, one built in another file and imported, and one from Prisma 7's new generator. On immich, none of the 303 NestJS handlers paired with its OpenAPI spec in 0.33.1, and 287 pair now. ([#1225](https://github.com/nimbuscloud-ai/suss/pull/1225), [#1231](https://github.com/nimbuscloud-ai/suss/pull/1231), [#1235](https://github.com/nimbuscloud-ai/suss/pull/1235))

### Modules inside one app

`suss.json` can list an app's modules, and each module's exports get their own keys, so `inspect --diff` shows when a change adds a call across a module line. suss reports the crossing and enforces nothing. ([#1219](https://github.com/nimbuscloud-ai/suss/pull/1219))

### A test app that a function builds and drops

suss skips a mount or a route on an app that never leaves the function that built it, in all three languages, so a test helper that builds a second app no longer adds its routes to the router. ([#1227](https://github.com/nimbuscloud-ai/suss/pull/1227), [#1228](https://github.com/nimbuscloud-ai/suss/pull/1228))

### Performance

Each number is the median of three alternating cold runs of 0.33.1 and 0.34.0 on the same checkout:

| Corpus | 0.33.1 | 0.34.0 | Change |
|---|---:|---:|---:|
| twenty-server, with the packs `suss init` picks | 190.5s | 105.6s | −45% |
| twenty-server, with the benchmark packs | 49.7s | 47.7s | −4% |
| twenty-front | 146.7s | 120.9s | −18% |
| directus `api/` | 111.5s | 92.5s | −17% |
| saleor-dashboard | 58.5s | 52.3s | −11% |
| saleor-storefront | 8.2s | 7.5s | −9% |
| mastodon (Ruby) | 35.0s | 23.0s | −34% |
| dispatch (Python) | 11.8s | 14.7s | +25% |

dispatch is slower because 0.34.0 reads 52% more of it: Python imports now resolve under the source directory `pyproject.toml` declares, so 1,064 functions get a summary where 701 did. Peak memory went from 1.5 GB to 1.9 GB on dispatch and from 3.0 GB to 3.7 GB on mastodon, partly from the extra code and partly because the CLI now starts with a larger heap and collects less often. ([#1199](https://github.com/nimbuscloud-ai/suss/pull/1199), [#1202](https://github.com/nimbuscloud-ai/suss/pull/1202), [#1216](https://github.com/nimbuscloud-ai/suss/pull/1216), [#1236](https://github.com/nimbuscloud-ai/suss/pull/1236))

### Fixes

- A warm cache run gives the same output as a cold one, and a file edited while a run reads it is read again next time. ([#1197](https://github.com/nimbuscloud-ai/suss/pull/1197), [#1226](https://github.com/nimbuscloud-ai/suss/pull/1226))
- A class method and an instance method with the same name are told apart. ([#1200](https://github.com/nimbuscloud-ai/suss/pull/1200))
- A write through a name, such as `client.timeout = 5`, reaches later reads of that property. ([#1194](https://github.com/nimbuscloud-ai/suss/pull/1194))
- An unannotated parameter gets the type its callers declare. ([#1161](https://github.com/nimbuscloud-ai/suss/pull/1161))
- Python imports resolve under the source directory `pyproject.toml` declares. ([#1159](https://github.com/nimbuscloud-ai/suss/pull/1159))
- Ruby looks up an included module the way Ruby does, and reads `concerns` directories. ([#1160](https://github.com/nimbuscloud-ai/suss/pull/1160))
- A client typed as an intersection, a union or an alias is recognized. ([#1182](https://github.com/nimbuscloud-ai/suss/pull/1182))
- A why question on a large Ruby project finishes in seconds instead of running for hours. ([#1183](https://github.com/nimbuscloud-ai/suss/pull/1183))
- A queue consumer is scoped to the files its handler entry imports. ([#1155](https://github.com/nimbuscloud-ai/suss/pull/1155))
- An environment read used only behind a presence test counts as defaulted. ([#1157](https://github.com/nimbuscloud-ai/suss/pull/1157))
- Contract bodies are compared when a source that gives only a range comes first. ([#1179](https://github.com/nimbuscloud-ai/suss/pull/1179))
- Types are written the same way whatever order the checker read them in. ([#1221](https://github.com/nimbuscloud-ai/suss/pull/1221))
- `--json` usage errors print `{"error"}` on stdout for `check`, `inspect --diff`, `inspect --flow` and `intent outcomes`. ([#1234](https://github.com/nimbuscloud-ai/suss/pull/1234))

## 0.33.1 (2026-09-23)

0.33.1 takes back the time 0.33.0 added to a TypeScript service that reads its environment through helpers.

### Fixes

- The node pack works out once per run which helpers read an environment variable named by a parameter, and which parameters are handed `process.env`. It used to ask at every call to a project function, reading the called function's file each time, and asked again at every `parse(text)` call whether `text` was the environment, reading every file that imports the call's file. twenty-server took 53 seconds with 0.33.0 and 44 with 0.32.0, and takes 41 now, the median of three alternating runs; the variables it reports are the same. ([#1153](https://github.com/nimbuscloud-ai/suss/pull/1153))

## 0.33.0 (2026-09-20)

0.33.0 reads a large project in a fraction of the time 0.32.0 took, follows the work a file does when it loads, and reads the SQL a service writes by hand.

### Breaking changes

An intent document with an unknown key no longer loads. The document, its transitions and its scenarios are checked strictly now, the way the boundary block already was, so a document that said `scenario:` instead of `scenarios:` stops the run and says which key it did not recognise instead of checking nothing and passing. ([#1108](https://github.com/nimbuscloud-ai/suss/pull/1108), [#1109](https://github.com/nimbuscloud-ai/suss/pull/1109))

A transition lists each effect once, with a `count` saying how many sites produced it, where it used to repeat the effect once per site. ([#1141](https://github.com/nimbuscloud-ai/suss/pull/1141))

`deploymentTarget` and `instanceName` on a runtime-config binding are left off unless a run configured one; every read the node pack emitted used to say `lambda`. A summary written by 0.32.0 still validates. ([#1129](https://github.com/nimbuscloud-ai/suss/pull/1129))

A Terraform value nobody settled is spelled `{var.image}` in the `image`, `runtime` and `entryPoint` fields, the way every other field already wrote it. ([#1127](https://github.com/nimbuscloud-ai/suss/pull/1127))

### Reading a project takes a fraction of the time

Zulip's `zerver/` directory, 1,676 Python files, took 624 seconds to read with 0.32.0 and takes 14 with 0.33.0. Mastodon's `app/` directory, 1,254 Ruby files, went from 8.9 seconds to 5.1. In TypeScript, directus's `api/` went from 372 seconds to 90, twenty-front from 231 to 115, and saleor-dashboard from 57 to 46, each the median of three alternating runs of the published 0.32.0 CLI against this release. twenty-server went the other way, from 44 seconds to 53, because the node pack's new environment questions pull more files into the reachable closure on that corpus than the engine work saved; that is the next thing on the performance list.

The rule engine keeps a relation's facts in a trie over their parts, so checking whether a fact is already known is one map lookup per column instead of building and hashing a string. The Python and Ruby adapters ask the rules once per file instead of once per call site. Reading where a value was written goes through the engine's index instead of scanning every row. And the TypeScript adapter checks whether a module key is a path before asking ts-morph for it, since a bare package name made ts-morph compare path segments against every source file and find nothing. ([#1137](https://github.com/nimbuscloud-ai/suss/pull/1137), [#1143](https://github.com/nimbuscloud-ai/suss/pull/1143), [#1144](https://github.com/nimbuscloud-ai/suss/pull/1144), [#1145](https://github.com/nimbuscloud-ai/suss/pull/1145), [#1147](https://github.com/nimbuscloud-ai/suss/pull/1147))

### A job with no handler is read from the top of its file

A script a scheduler or a container runs does its work at module scope, calling the functions it defines, and none of those calls used to be followed. Module scope is now a root of the reachable closure in all three languages, so `suss ask "what does jobs/sync.py reach"` lists the table reads and writes those calls make, and the file's `module-init` summary lists the calls. ([#1130](https://github.com/nimbuscloud-ai/suss/pull/1130), [#1132](https://github.com/nimbuscloud-ai/suss/pull/1132), [#1138](https://github.com/nimbuscloud-ai/suss/pull/1138))

### SQL a service writes itself is read as table access

New packs read node-postgres and BigQuery in TypeScript (`-f pg`, `-f bigquery`), the BigQuery client and the Airflow BigQuery hook in Python (`-f bigquery-python`), and the pg gem and google-cloud-bigquery in Ruby (`-f pg-ruby`, `-f bigquery-ruby`). A table kept in a module constant is followed to the string, and a BigQuery `project.dataset.table` name lands as a scope and a container, so it pairs with a Terraform BigQuery table. ([#1113](https://github.com/nimbuscloud-ai/suss/pull/1113), [#1115](https://github.com/nimbuscloud-ai/suss/pull/1115), [#1119](https://github.com/nimbuscloud-ai/suss/pull/1119))

ActiveRecord's own ways of running a statement are read too: `connection.execute`, `exec_query`, `select_values`, `find_by_sql` and `count_by_sql`. ([#1125](https://github.com/nimbuscloud-ai/suss/pull/1125))

The SQL reader covers a parameter with a cast, a select that locks its rows, a `WITH` clause in front of an insert or a delete, a derived table in `FROM`, `INSERT ... SELECT`, `UPDATE ... FROM`, set operations, and what `RETURNING` and `ON CONFLICT` touch. ([#1124](https://github.com/nimbuscloud-ai/suss/pull/1124), [#1134](https://github.com/nimbuscloud-ai/suss/pull/1134))

### Terraform declares what it deploys

An `aws_lambda_function`, an `aws_ecs_task_definition` container, a Cloud Run service or job and a Cloud Functions function each become the runtime-config boundary the CloudFormation reader already wrote for a Lambda. The reader expands a `dynamic "env"` block over a map, follows a `module` block into the local directory it points at, and takes `--code-scope api/web=services/api` so a container has code to pair against. Fourteen more resources are read, among them RDS, Kinesis, Firehose, CloudWatch, BigQuery, Cloud SQL, Spanner, Firestore, Bigtable and Pub/Sub, and a store whose engine is a variable with no default is reported with no engine instead of dropped. ([#1114](https://github.com/nimbuscloud-ai/suss/pull/1114), [#1116](https://github.com/nimbuscloud-ai/suss/pull/1116), [#1127](https://github.com/nimbuscloud-ai/suss/pull/1127), [#1136](https://github.com/nimbuscloud-ai/suss/pull/1136))

### Environment variables read through a schema or a factory are reported by name

A service that hands `process.env` to a zod, valibot, envalid, znv or t3 env schema used to be reported as one read of the environment object and no names. The node pack now reads the schema's keys, says which have a default, and finds the parse through its callers when the environment arrives as a parameter from another file. A helper a factory returned is followed in all three languages, so `requireEnv("TABLE_NAME")` where `requireEnv = makeReader(process.env)` is a read of `TABLE_NAME`. `__dirname`, `import.meta.url` and `process.cwd()` are no longer environment reads. ([#1094](https://github.com/nimbuscloud-ai/suss/pull/1094), [#1095](https://github.com/nimbuscloud-ai/suss/pull/1095), [#1129](https://github.com/nimbuscloud-ai/suss/pull/1129), [#1135](https://github.com/nimbuscloud-ai/suss/pull/1135))

### An intent document says what a boundary receives

A `receives` block on every boundary kind declares the fields a boundary is handed, and `suss check --intent` compares it against what the unit reads. For a REST route the block is written as `headers`, `query`, `params` and `body`, and each REST pack says where its handlers read those. `@suss/intent-ir` publishes a JSON Schema for intent documents, and `suss intent outcomes --from intent/` lists the outcome ids a PRD scenario can link to. ([#1108](https://github.com/nimbuscloud-ai/suss/pull/1108), [#1109](https://github.com/nimbuscloud-ai/suss/pull/1109), [#1111](https://github.com/nimbuscloud-ai/suss/pull/1111), [#1118](https://github.com/nimbuscloud-ai/suss/pull/1118))

### The CLI reads suss.json when given nothing

`suss extract` with no `-f` reads the packs from `suss.json`, or picks the ones `suss init` would when there is no file, and `suss inspect` and `suss check` given nothing read the current project first. ([#1090](https://github.com/nimbuscloud-ai/suss/pull/1090))

### Ruby follows dataloader sources and model callbacks

A GraphQL field that loads through `dataloader.with(Sources::CampaignSource, Campaign)` reaches the source's `fetch`, and a write through a model reaches the callbacks its class registers for that event, including one registered on `ApplicationRecord`. ([#1128](https://github.com/nimbuscloud-ai/suss/pull/1128))

### Fixes

- A Prisma client generated into the project's own directory is read, and a pack whose library is installed but whose gate selected no file says so in the pack health report. ([#1106](https://github.com/nimbuscloud-ai/suss/pull/1106))
- An axios instance's `baseURL` is put in front of every path it sends. ([#1093](https://github.com/nimbuscloud-ai/suss/pull/1093))
- A client path through `encodeURIComponent(id)` reads as `/messages/{id}` instead of `/messages/undefined`. ([#1092](https://github.com/nimbuscloud-ai/suss/pull/1092))
- A shorthand property in an object argument is read by a pack's property pick. ([#1123](https://github.com/nimbuscloud-ai/suss/pull/1123))
- `--files` with a tsconfig gives the same summaries a full walk gives those files, and `--files a b` keeps both. ([#1126](https://github.com/nimbuscloud-ai/suss/pull/1126))
- `suss inspect` says which variable a config read takes, and `inspect --diff` no longer folds two variables read through one chain into one line. ([#1089](https://github.com/nimbuscloud-ai/suss/pull/1089))
- The node pack asks the resolution rules whether a value is the environment instead of reading the syntax itself. ([#1142](https://github.com/nimbuscloud-ai/suss/pull/1142))
- A finding no longer says "makes POST POST /v1/charges", and the retired-option warning stops naming a release that never refused them. ([#1105](https://github.com/nimbuscloud-ai/suss/pull/1105))
- The petstore example has a manifest and calls its spec `openapi.json`, so `suss init` finds both. ([#1091](https://github.com/nimbuscloud-ai/suss/pull/1091))
- The docs are at [suss.sh](https://suss.sh/), and every page has been rewritten with its output blocks run through the built CLI. ([#1096](https://github.com/nimbuscloud-ai/suss/pull/1096) through [#1104](https://github.com/nimbuscloud-ai/suss/pull/1104), [#1110](https://github.com/nimbuscloud-ai/suss/pull/1110), [#1112](https://github.com/nimbuscloud-ai/suss/pull/1112), [#1117](https://github.com/nimbuscloud-ai/suss/pull/1117), [#1120](https://github.com/nimbuscloud-ai/suss/pull/1120))

## 0.32.0 (2026-09-17)

0.32.0 reads an environment variable through a project's own settings helper, in all three languages, through one rule instead of three walks.

### An env var read through a helper is reported at the call that passes its name

A helper like `def env(key, default=None): return os.environ.get(key, default)` used to hide every variable behind it in Python and Ruby, and TypeScript found them through a walk of its own in the node pack.

Each adapter now states one fact at the read site, and one rule in `@suss/resolution` works out which calls supply the name, through any number of helpers. `suss ask "what does settings.py reach"` lists `DATABASE_URL` and `AWS_REGION` where it used to say the file crosses no boundary.

The TypeScript walk is gone with it, and a cold extract of this repository takes 26.4s where it took 33.7s, finding the same reads. A helper that is a value rather than a function definition, `functools.partial` or a lambda in a constant, is not followed yet. ([#1086](https://github.com/nimbuscloud-ai/suss/pull/1086))

### Fixes

- A bare call inside a Ruby module constant is looked up on that module. ([#1087](https://github.com/nimbuscloud-ai/suss/pull/1087))

## 0.31.0 (2026-09-14)

0.31.0 follows a value to the place it was actually written: the construction of a class, the caller of a wrapper, the module that defines a GraphQL fragment.

### A class handed part of its request when it is built is read once per construction

A class that takes a path prefix in its constructor, `constructor(private base: string)`, calls `client.get(this.base)` in one method and interpolates the same prefix into a longer path in another. Both used to come out with an empty path: `GET ?` and `GET {base}/{id}`. The prefix is written as two different literals, one per construction, and a value with two writes and nothing to choose between them comes down to nothing.

Each adapter now asks where the surrounding class was built, reads the path again under each construction, and reports one client call per path it finds. A file that builds `new Resource("/users")` and `new Resource("/orders")` gives `GET /users`, `GET /orders`, `GET /users/{id}` and `GET /orders/{id}`, and each of those pairs with the route that serves it where before none did.

The same class in Python, with `self.base` set in `__init__`, goes from one summary to three. In Ruby, with `@base` read in a method that calls `Faraday.get`, it goes from nothing at all to one route per construction. The request method is read the same way when a pack takes it from an argument, so a Ruby class handed `Net::HTTP::Get.new` by one construction and `Net::HTTP::Post.new` by another reports a GET and a POST.

A class the run never builds is unchanged, two constructions that ask for the same thing stay one call, and a class built by a factory function rather than by its own name has no construction this question can find. ([#1069](https://github.com/nimbuscloud-ai/suss/pull/1069), [#1070](https://github.com/nimbuscloud-ai/suss/pull/1070), [#1071](https://github.com/nimbuscloud-ai/suss/pull/1071), [#1075](https://github.com/nimbuscloud-ai/suss/pull/1075), [#1076](https://github.com/nimbuscloud-ai/suss/pull/1076))

### A request through a generated HTTP client is read as one request per service method

A client generated from an OpenAPI schema, and a hand-written one in the same style, builds its request out of a config object. `UsersService.readUsers()` calls `client.get({ url: "/api/v1/users/" })`, `client.get` is an arrow on an object literal that adds `method: "GET"` and calls the project's own `request`, and only `request` reaches axios. suss reported one summary for `request` with no path and the verb its pack defaults to, which was wrong for every call that was not a GET, and nothing at all for the service methods where the paths are written.

Each hop is now a question about a value. The resolution facts say which calls filled the wrapper's parameter and what each wrote there, the request object at the library call is evaluated again with the parameter bound to that, and it repeats outward while a hole is left.

On a three-file client in that shape suss now reports `readUsers` as `GET /api/v1/users/`, `createUser` as `POST /api/v1/users/` and `deleteUser` as `DELETE /api/v1/users/{user_id}`, with the verb read off the caller's own object rather than the pack's default. The callers come from the same rules the GraphQL hook expansion uses, so a wrapper reached through an alias or a barrel is followed, three deep. A method on an object literal is now found from its callers, and a receiver written as `options?.client ?? client` resolves through the fallback. A client whose path is built by a helper that loops, or one whose parameter is destructured in the signature, still comes back with its path open. ([#1047](https://github.com/nimbuscloud-ai/suss/pull/1047))

### A component that calls the project's own GraphQL hook is read as the operation it sends

Production frontends rarely call `useQuery` directly. They write one `useAppQuery` that picks the client or adds telemetry and have every component call that, so the document argument inside the hook is the hook's parameter. suss reported one summary, `useAppQuery.query`, with a gap saying the argument did not resolve, and nothing at all for the several hundred components that name an operation.

Such a hook is now read as one operation per caller, with the caller's document and at the caller's location, so `operationScopes` applies per component file and the caller's `const { data, error } = useAppQuery(Doc)` reads the way it reads off `useQuery`. The callers come from the resolution facts, which follow an alias and a re-export barrel, and a hook in front of another hook is followed to the component at the top, three deep.

The hook's own summary goes away once every caller has one. Where a caller cannot be followed it stays, and `metadata.graphql.unresolvedDocument.reason` says how many were read and how many were not. The same applies to `client.query({ query: doc })` written behind a project function. Which client the hook's other arguments pick is not read. ([#1039](https://github.com/nimbuscloud-ai/suss/pull/1039))

### A GraphQL operation that spreads a fragment by name gets the definition from the file that writes it

A project generated with graphql-codegen's client preset keeps `fragment UserCard on User { ... }` in the component that renders the card and spreads `...UserCard` from a query in another file, importing nothing: codegen finds the fragment among the project's documents and puts it in the document it emits. suss read the template as written, so the operation's document came back with `...UserCard` and nothing behind it. The spread was then taken off the summary, because the project did define the fragment somewhere, and the operation passed as checked with the fields selected through the fragment never walked. On a project written this way that is most of the operations.

A document built by the project's own generated tag now takes each spread's definition from an index of every fragment the project defines, in a TypeScript document or a `.graphql` file, following a fragment that spreads another, so a field the schema does not declare is reported wherever it was selected.

A document built by a library's tag (`@apollo/client`, `graphql-tag`) is still read as written, since that text is what ships, and a spread it does not define stays in `metadata.graphql.unresolvedFragments`. A name the project defines twice with different bodies is taken from neither and comes back in `metadata.graphql.ambiguousFragments`, with the finding saying which it was. ([#1038](https://github.com/nimbuscloud-ai/suss/pull/1038))

### A shared field list is spliced into the operation that interpolates it

A frontend that wants the same selection in several operations writes ``const RESULT_FIELDS = `id title publishedAt author { id name }` `` and puts `${RESULT_FIELDS}` inside the selection set of a `gql` template. The string is neither a document nor a fragment, and every rung of the document reader wanted a document, so the interpolation was dropped, no document was stored, and `metadata.graphql.unresolvedDocument` said the expression inside a selection set did not resolve to a GraphQL document. On a frontend that shares field lists this way that was the largest remaining reason an operation went unread.

Such an interpolation is now spliced as the text it is, whether it is written in place, declared in the same module, or imported from another module or through a barrel. A constant built out of other constants is assembled the same way, and a document interpolated inside one still splices as a document. Whether the result is GraphQL the schema accepts is left to the parse that already runs on the assembled document, so a field the schema does not declare is reported wherever it was selected. A name the reader cannot settle on a single write, and a pair of constants whose text interpolates each other, leave the operation unread with the reason they gave before. ([#1040](https://github.com/nimbuscloud-ai/suss/pull/1040))

## 0.30.0 (2026-09-11)

0.30.0 stops a route's summary multiplying out by its middleware, and teaches the Ruby adapter what a database call actually is.

### A route lists what its middleware responds with, once, instead of multiplying its own outcomes

A Rails action behind ten `before_action` filters, or an Express route behind a chain of `app.use`, used to get every one of its outcomes paired off against every pass-through of every filter, with each filter's effects copied onto each pair. On Discourse that made `PublishedPagesController#check_slug`, a four-line action with two outcomes, a summary of 254 transitions and 9,994 storage effects, 3.4 MB for one action, and the run's whole output was 2.55 GB.

Composition now keeps the unit's own transitions and lists each wrapper's responses beside them, tagged with which wrapper produced them under `wrappers.from`. A pass-through contributes nothing, because the unit's outcomes already say what happens once the request gets through, and `metadata.wrappers.applied` gives the chain in the order it runs.

What a filter does on the way in stays in the filter's own summary, and the CLI follows the chain the way it follows a call: `inspect` shows a filter's table reads once under `Reaches:` with the filter as the hop, `inspect --diff` compares them there, and `why` prints the hop as "registered around".

`check_slug` comes out at 23 transitions and 256 effects, and its `inspect` block at 320 lines where it was 10,840. Across Discourse the summary file goes from 2.55 GB to 211 MB, transitions from 108,444 to 26,416 and storage effects from 166,584 to 20,129, with the distinct storage accesses across the whole run unchanged at 315. Anything that reads one summary on its own now has to follow `wrappers.applied` for the effects along the whole request, the same as for a callee.

The Ruby adapter also builds the filter chain the way Rails does: a `before_action` declared again in a subclass moves that filter to the end of the chain with its new options rather than running it twice, and a `skip_before_action` followed by a new declaration puts the filter back. ([#1035](https://github.com/nimbuscloud-ai/suss/pull/1035))

### A Ruby storage effect is recorded only for a method ActiveRecord defines, with what it was given

`Tag.new(name: x)`, `ApplicationRecord.transaction do`, and a project's own `SiteSetting.login_required?` were each reported as a database read, because every call on a chain that started at a model constant counted. The effect said nothing about what was read either: no selector and no fields. Discourse's most common storage line was a project method, `Notification.read`.

A call is database work now when the activerecord pack lists its method as a read or a write, the class behind its receiver reaches `ActiveRecord::Base`, and the project does not declare that method itself. A constructor, a transaction and a project method say nothing here, and the reach walk follows them instead. The same rule covers a receiver written as a constant and one the rules settle, so a read through `@account` is recorded the way a write already was.

The effect says what the chain was given to pick rows by, `id` for `find(params[:id])` and the keyword keys of every `where` and `find_by` along it, and which columns a write sets or a `pluck` or `select` asks for. A chain counts once, at the outermost call the library defines, so `Status.find(id)&.proper` keeps its `find`.

On Mastodon 266 distinct storage lines go away and 124 arrive. `Api::V1::StatusesController#create` used to say `Status read find` and `Status read proper`, and now says `Status read find | id` twice, from `set_thread` and `set_quoted_status`. On dispatch (Python) a call to a project function annotated `-> Session` is no longer a read against no table. A Rails `scope :name, -> { ... }` reports nothing now, since a scope is not a `def` and the walk cannot follow it yet. ([#1033](https://github.com/nimbuscloud-ai/suss/pull/1033))

### A Ruby method a mixin declares is found from the class that includes it

`include Account::Associations` said nothing to the facts the resolution rules join on, so a method a concern declares was never found from the model, and the statements inside `included do` and `with_options do` were lost with it.

A mixed-in module is now part of the class's ancestry, beside its superclass, and the statements of those blocks are read as statements of the class around them. `has_many :statuses` becomes a fact, one shared rule makes `@account.statuses` settle on `Status`, and `find` on it composes the way `Account.where(x).first` already does. Chains like `@account.statuses.destroy_all`, whose receiver can now be settled, are recorded as writes.

The sqlalchemy and sqlmodel packs say the same for a field given `relationship(...)` or `Relationship(...)`, with the target read from `list[Item]`, `Optional[Item]`, `Mapped[list["Item"]]` or the first argument. ([#1031](https://github.com/nimbuscloud-ai/suss/pull/1031), [#1032](https://github.com/nimbuscloud-ai/suss/pull/1032))

### Fixes

- A Ruby `define_method` loop over a method that gives back a literal list is read, so Discourse's `Discourse.filters.each { |filter| define_method(filter) { ... } }` no longer stops every lookup on `ListController`. Its gaps that mention `define_method` go from 72 to 29. ([#1029](https://github.com/nimbuscloud-ai/suss/pull/1029))
- The calls whose block runs as part of a Ruby class body, `included`, `prepended`, `class_methods`, `concerning` and `with_options`, come from the rails pack rather than a table in the adapter, and a `def` inside `class_methods do` is a class method. The adapter also reads `config/initializers/inflections.rb` in full, so a project that registers `inflect.irregular "person", "people"` gets `has_many :people` pointed at `Person`. ([#1034](https://github.com/nimbuscloud-ai/suss/pull/1034))

### For contributors

**Wrapper composition adds responses and never multiplies.** `composeWrappers` in `@suss/extractor` keeps a unit's own transitions and puts each covering wrapper's non-delegate transitions beside them with `wrappers.from`; the splice, the pass-through product, the error-handler product and the `MAX_PATHS` budget are gone. Pairing a `WrapperReference` with its summary moved to `@suss/behavioral-ir` as `wrapperIndex`, `wrapperFor` and `wrapperChain`, so the extractor and the CLI share one. `readCallFacts` in the CLI states a `wraps(unit, wrapper, name)` fact per chain link, `calls` has a fourth record kind `wraps`, and the reach rules follow it; `directCallers` leaves it out, since a wrapped unit does not call its wrapper.

**`RbStoragePattern` states what the library defines and what each call means.** `reads` is required beside `writes`, and a method in neither is not database work, whatever it is called on. `byPrimaryKey` gives the finder methods and the column a positional argument picks by, `columnArguments` the read methods whose symbol arguments are columns, and `associations` the class-body calls that declare an association, split by singular and plural spelling. The Python side gained `PyModelQueries.relationships`, and `declaresAssociation(cls, n, t)` is the shared fact both adapters supply and one rule in `@suss/resolution` reads.

**A Ruby class body's dynamic declarations are facts, and its body blocks come from the pack.** The value-fact walk states `definesMethodFrom(classKey, exprKey)` and `nameTurnsOn(exprKey, element, index, overKey)` for each `define_method` and the loops around it, and `defineMethod.ts` reads no source: it evaluates each name with the shared evaluator and adds `declaresName(classKey, name)`. `RubyPack.bodyBlocks` replaces the adapter's own table, each entry saying whether the call is module-only and whether a `def` in it is a class method. `RubyPack.inflections` is what the project taught its inflector, and `include` and `prepend` emit `extends(class, module)`.

## 0.29.0 (2026-09-10)

0.29.0 follows a Ruby call through the places a Rails app actually puts one: an instance variable, a no-argument method, the value a finder gave back.

### A Ruby write through an instance variable or a local is recorded against the model

A Rails controller sets `@account = Account.find(params[:id])` in a `before_action` and the action writes through it, `@account.update!(suspended_at: Time.now)` or `@account.save`, and none of that reached the summary: the storage recognizer found the model by the constant a chain starts at, and there is no constant here. Mastodon had 168 such write calls saying nothing.

A call whose method a pack counts as a write now asks the same rules the reach walk asks about its receiver, and records a write against the class they settle on, so long as that class reaches a base the pack lists. Across 0.29.0 as a whole, Mastodon goes from 39 writes to 163 and Discourse from 54,698 to 57,657; this change on its own leaves reads, summaries and gaps unchanged.

Only a write is recorded, because a read on an instance is as likely an attribute read or a project method the walk follows. A call whose method the project writes itself is left out, since the walk steps into that body and the body reports its own effects. A block parameter is still not bound in the facts, so `orders.each { |o| o.save }` says nothing. ([#1025](https://github.com/nimbuscloud-ai/suss/pull/1025))

### A Ruby or Python call on what a database finder gave back is followed

`@account = Account.find(params[:id])` in a `before_action` and `@account.suspend!` in the action said nothing, because `find` runs inside ActiveRecord, which suss does not read, so the value had nothing behind it.

A pack now says which of its library's methods give back one of the class. The activerecord pack lists the finders and the relation methods ActiveRecord defines, and a call on a class that reaches `ActiveRecord::Base` settles on that class, so `@account.suspend!` reaches `Account#suspend!` and a chain such as `Account.where(x).first` composes. The sqlalchemy and sqlmodel packs say the same for `session.get(User, id)`, `session.query(User)` and `select(User)`, where the class is an argument rather than the receiver, and a model under `DeclarativeBase`, `SQLModel` or a `declarative_base()` base is recognised. TypeScript already read the return type from the library's typings.

On Mastodon summaries go from 1807 to 1822 and on Discourse from 3381 to 3530; on dispatch (Python) gaps go from 135 to 127. dispatch runs about 13% slower, since the rules now walk the longer query chains. ([#1021](https://github.com/nimbuscloud-ai/suss/pull/1021), [#1023](https://github.com/nimbuscloud-ai/suss/pull/1023))

### Fixes

- A Ruby call written with no arguments is read as a method call when the rules settle its receiver on a class or a function the run defines, and as a property read otherwise. `Filter.new(scope).results` now reaches `Filter#results`. Mastodon summaries go from 1822 to 2157 and Discourse from 3530 to 4699, and the gaps rise with them because each newly reached body reports its own stops. Discourse takes about 145s where it took 120s. ([#1024](https://github.com/nimbuscloud-ai/suss/pull/1024))
- A Ruby method a `define_method` loop writes is looked up by name instead of stopping the lookup with a gap, which used to hit every admin settings controller in Mastodon through one `Form::AdminSettings.new`. Mastodon gaps go from 125 to 117. ([#1020](https://github.com/nimbuscloud-ai/suss/pull/1020))

## 0.28.0 (2026-09-10)

0.28.0 gives all three adapters one shared answer to "what does this name come down to", and Ruby gets instance variables with it.

### A Python or Ruby call through a reassigned local is followed

`query = Entity.new` followed by `query = query.filter(2)` and `render json: query.all`, or the same in Python, left a gap saying the value could not be settled, and so did a name written through parentheses, an alias chain (`a = Entity.new; b = a; c = b; c.run`) and a builder method that returns `self`. Each adapter had its own reading of what a reassigned name comes down to, and only the TypeScript one followed these.

The three adapters now record every write to a name as a fact and one shared policy decides: a write that narrows the name (`x = x.filter()`) is set aside, a name whose writes run once each in order comes down to the last one, and a name two branches write differently is reported with both sources. Where a call still stops, the summary says which of these it met: the value came from a dependency, from a caller's argument, from more than one place, or from nothing the run declares.

On the dispatch corpus (Python) gaps go from 491 to 135 and three more units are bound. On Mastodon 122 more calls are followed, summaries go from 1745 to 1801 and gaps from 914 to 121; on Discourse summaries go from 3003 to 3355 and gaps from 3562 to 1030. Most of the vanished Ruby gaps are calls on a value a Rails method built, `params.require` or `user.orders` say, which used to be reported as unsettled and are now classed as declared nowhere in the run, the same class the TypeScript adapter already leaves out. Mastodon runs about a second slower (7.4s to 8.4s) and Discourse about thirty seconds slower (102s to 133s), because every reassigned name now goes to the rules. ([#1009](https://github.com/nimbuscloud-ai/suss/pull/1009), [#1010](https://github.com/nimbuscloud-ai/suss/pull/1010), [#1011](https://github.com/nimbuscloud-ai/suss/pull/1011))

### A Ruby call on an instance variable another method set is followed

A Rails controller writes `@suggestions = AccountSuggestions.new(current_account)` in a `before_action` and calls `@suggestions.remove(params[:id])` in the action, and nothing tied the two methods together, so every call on an instance variable stopped with no declaration.

An instance variable is now read as a property of its class, written wherever the class body writes it and read wherever it is read, and a write in a base controller reaches a read in a subclass through the ancestry. `@scope = @scope.where(a: 1)` narrows the name and is set aside the way it is for a local; two methods that build the variable from different classes leave a gap saying it has more than one source.

On Mastodon 7 more calls are followed and on Discourse 21, and eight links that were wrong go away: `@announcement.update` used to be matched by name to the enclosing controller's own `update` action, and now settles on the model, where `update` is ActiveRecord's. Most instance variables in a Rails app are still unfollowed, because `@account = Account.find(params[:id])` assigns what a finder gave back and no pack yet says a finder returns one of the class it was called on. ([#1016](https://github.com/nimbuscloud-ai/suss/pull/1016))

### Fixes

- A Ruby constant that two files open again is bound. `module Jobs` opened in hundreds of files, or a class reopened in a concern, bound to nothing because two definitions used to settle nothing; every reference to such a constant now binds to the first body and the lookup by name reaches the rest. A bare assignment such as `User = Data.define(...)` in a script beside `class User` is still a guess and stays unbound.

### For contributors

**A call's callee comes from the rules, and the rules say why it is nothing.** `calleeOutcomes(db, keys, program)` in `@suss/resolution` asks the resolution program what each callee key comes to and returns a `CalleeOutcome`: one function, one object, several sources, a parameter a caller supplies, a value from outside the run, a value the rules could not settle, or nothing declared. The Python and Ruby adapters both read their callee from it, and the Ruby adapter asks about the receiver instead and lets `ancestry.ts` pick the method, because the shared `contains` rule has no method resolution order. A gap is recorded only for the outcomes that name something the reader failed at. ([#1012](https://github.com/nimbuscloud-ai/suss/pull/1012))

**Whether a name's writes run in order is decided by one shared walk.** `writesRunInOrder(scope, name, writes, rules)` and `startsAtName(node, name, rules)` in `@suss/resolution` take a `NameReads` description of the grammar and each adapter passes its own. Python and Ruby used to carry a copy of that walk each. `nameTypes` is a set because Ruby spells a name two ways, bare and `@name`. ([#1015](https://github.com/nimbuscloud-ai/suss/pull/1015))

**A Ruby instance variable is a `holdsProperty` on the class.** `facts/values.ts` collects every write to `@name` across a class body and emits `holdsProperty(classKey, "@name", value)` for the value the writes settle on, or one fact per disagreeing write; every read emits `readsProperty(readKey, classKey, "@name")`. Nothing orders two methods, so `valueLeftByWrites(writes, false)` decides. A write in a singleton method is collected with the rest, which over-approximates: `def self.x` writes a class-level variable, a different object. ([#1016](https://github.com/nimbuscloud-ai/suss/pull/1016))

## 0.27.0 (2026-09-10)

0.27.0 is a sweep across Rails routing, Express and Hono middleware, and Python parameter annotations, driven by what a run over production applications kept missing.

### A Rails app gets its routes read, however they are written

The rails pack read `resources`, `namespace`, `scope` and the bare verbs, and stopped everywhere else, so an app that keeps its routes in `config/routes/*.rb` had almost every action unbound. On Mastodon, 37 of 583 actions had a method and path before this release.

Six changes landed across the release and each moved that number:

- The pack reads `draw(:name)` under the scope it was written in, `constraints` blocks, `with_options` defaults, `concern` and `concerns`, `match ... via:`, and `module:` on a resource. A singular `resource :settings` routes to `SettingsController`. Mastodon goes to 559 of 583. ([#979](https://github.com/nimbuscloud-ai/suss/pull/979))
- A route written inside `member` or `collection` with its own target is placed under the resource, so `get "logs/:id" => "backup_logs#show"` inside `resources :backups` comes out at `/backups/logs/:id` rather than `/logs/:id`. On Discourse, 474 of 1251 actions had a method and path; 654 do now. ([#990](https://github.com/nimbuscloud-ai/suss/pull/990))
- A routes block looped over a literal word list is walked once per element with the parameter bound, so `%w[users u].each do |root_path| ... end` declares both routes. On Discourse, 751 of 1251. ([#991](https://github.com/nimbuscloud-ai/suss/pull/991))
- A Rails engine the project keeps in its own tree is mounted. A project says where its engines are with `engineRoots` in the pack's config, and the pack reads each engine's `isolate_namespace` and routes file and serves them under the mount path. On Discourse, with `{ "engineRoots": ["plugins/*"], "routesFiles": ["plugins/*/plugin.rb"] }`, 1138 of 1251. ([#992](https://github.com/nimbuscloud-ai/suss/pull/992))
- A controller under a registered acronym is found: a project that writes `inflect.acronym "ActivityPub"` keeps `ActivityPub::InboxesController` at `activitypub/inboxes_controller.rb`, and the pack now applies the project's own acronyms the way ActiveSupport does. A controller extending `ActionController::Base` or `ActionController::API` directly is a controller too. On Mastodon, 582 of 603. ([#993](https://github.com/nimbuscloud-ai/suss/pull/993))
- A routed public method a project ancestor defines, with nothing nearer overriding it, is reported as the subclass's action, located in the ancestor's file. On Mastodon, 608 of 629. ([#994](https://github.com/nimbuscloud-ai/suss/pull/994))
- A call the pack does not know, whose block has a routing call at its top level, is walked under the enclosing scope, so Devise's `devise_scope :user do ... end` binds the routes inside it and the file gets one gap saying the wrapper was read as though it changed nothing. On Mastodon, 615 of 629. ([#995](https://github.com/nimbuscloud-ai/suss/pull/995))

### An Express or Hono route lists its own middleware, and every one of them is read

`router.post("/", asyncHandler(login), respond)` runs `login` first and `respond` only when `login` calls `next()`, and the adapter read the last function alone, so the route's summary was `respond`'s body and the login logic, its 400s and everything it called, was missing with no gap saying so.

Every function listed before the handler is now read as a middleware of that route, the way `app.use(fn)` already is, and the handler is spliced in where each one hands control on. A middleware listed as an array is read in order, one a project factory returns is followed into the factory, and one a dependency's factory returns, `passport.authenticate("jwt")` say, contributes nothing, as it does at the app level. One with no name of its own goes by its factory and the route, `asyncHandler@POST /login`.

On directus's API, where 235 of 269 routes end in the shared `respond` handler, 25 routes pointed at a middleware before and 258 do now, and 244 routes gained transitions or effects. `POST /auth/login` now includes the login itself, the throw the driver leaves for the error handler and the call into the authentication service. A factory that returns what another factory returned, `validateBatch(scope)` giving back `asyncHandler(fn)`, is still one hop too many, and each route that lists one says so in a gap instead of leaving it out. ([#999](https://github.com/nimbuscloud-ai/suss/pull/999))

### A Python or Ruby storage effect is against the model, under the same label as TypeScript

A SQLAlchemy call came out as `reads postgresql:sqlalchemy/select` or `writes postgresql:sqlalchemy.orm/session`, which is the constructor or the variable the chain started on with the library module in front of it, and a Rails call came out as `reads postgresql:ActiveRecord::Base/Order`.

The Python adapter now takes the model from the call: `select(Item)`, `select(Item.id)`, `session.get(Item, 1)` and `session.query(Item)` say it in the first argument, `select_from(Item)` says it later in the chain, and `session.add(item)` takes it from what the function declares `item` to be, through an `Annotated` alias such as `current_user: CurrentUser` and through a project function annotated `-> User | None`. On the FastAPI template, every session call but `commit` now says whether it is against `User` or `Item`; `session.commit()` works on no table and comes out with the container unnamed.

Both adapters now write the same `default` scope every TypeScript pack writes, so the label is `postgresql:Item` in all three languages. `check` pairs a storage access with a schema on the scope as well as the table, so before this a Python or Ruby access could never pair with one. ([#982](https://github.com/nimbuscloud-ai/suss/pull/982))

### Fixes

- A FastAPI parameter annotated with a name from another module gets its role. `item_in: ItemCreate` and `session: SessionDep` both came out as query parameters, because the Python adapter read an annotation inside one file only. It now asks the import facts where the name comes from, through a re-export in an `__init__.py`. ([#1005](https://github.com/nimbuscloud-ai/suss/pull/1005))
- A Python function that calls a method on something a dependency built has no gap for it. `logger = logging.getLogger(__name__)` followed by `logger.info(...)` left an "unsettled value" gap on every function that logs. On the FastAPI template the run goes from seven gaps to one. ([#1006](https://github.com/nimbuscloud-ai/suss/pull/1006))
- A router mounted or a route declared under a condition is read. Both the Python and Ruby readers walked only the top-level statements of a body, so the FastAPI template's `if settings.ENVIRONMENT == "local":` mount came out with no path. All three languages agree now. ([#1004](https://github.com/nimbuscloud-ai/suss/pull/1004))
- Two middleware written out at `app.use` in one file are told apart. Both go by `use`, and composition paired each reference with the first summary of that name, so a 401 check followed by a 403 check read as 401, 401, 200. A reference to a wrapper with no name of its own now includes the line it starts on. ([#1003](https://github.com/nimbuscloud-ai/suss/pull/1003))
- An Express route registered with `search`, `head` or `options` is read. The express pack routed six verbs; directus has 22 routes on the others. ([#1002](https://github.com/nimbuscloud-ai/suss/pull/1002))
- A `--files` run composes a route's listed middleware the way a full run does, and `inspect --diff` keys a block by boundary as well as by function, so three routes served by one `respond` no longer collapse into one block. ([#1000](https://github.com/nimbuscloud-ai/suss/pull/1000))
- An Nx monorepo is read with its path aliases, at the root or in one app. The base file is read when the command points at the directory that keeps it, and a tsconfig with no files of its own takes its file list from the union of its references. ([#997](https://github.com/nimbuscloud-ai/suss/pull/997))
- A `fetch` written through `globalThis`, `window`, `self` or `global` is read the same as the bare spelling. A `fetch` method on some other object is still left alone. ([#998](https://github.com/nimbuscloud-ai/suss/pull/998))
- A Prisma call through a project's own client subclass is read. A NestJS app writing `class PrismaService extends PrismaClient` had no storage effect on any call through the service; the pack now follows the type's base classes. ([#996](https://github.com/nimbuscloud-ai/suss/pull/996))
- An axios request written as one config object is read: `axios({ url, method })`, `api({ url })` on an instance built by `axios.create`, and `axios.request(config)`. The object is evaluated, so a spread from a name the evaluator can follow contributes its fields. ([#983](https://github.com/nimbuscloud-ai/suss/pull/983))
- A FastAPI project on SQLModel gets its database calls read. A new `sqlmodel` pack says the same things about the `sqlmodel` module, with `-f sqlmodel=suss.sqlmodel.json` saying which database is behind the engine. On the template, 84 storage effects come out where there were none. ([#981](https://github.com/nimbuscloud-ai/suss/pull/981))
- `suss init` finds a Python or Ruby service beside the frontend. It took its list of projects from the npm workspace file, and a `pyproject.toml` or a `Gemfile` is listed in none. ([#980](https://github.com/nimbuscloud-ai/suss/pull/980))
- `suss init` reads a Rails app whose frontend packages are npm workspaces. A root that declares workspaces was taken to be a container and not a project itself. The rails pack is also suggested for an app that depends on `railties` rather than `rails`. ([#987](https://github.com/nimbuscloud-ai/suss/pull/987))
- `suss inspect` prints a Python or Ruby storage read. The tree took its reads from a field only the TypeScript adapter wrote, and now prints the effect from the summary itself, so a unit that reads a table shows `+ reads postgresql:User` in every language. ([#978](https://github.com/nimbuscloud-ai/suss/pull/978))

### For contributors

**A Ruby unit is deduplicated by what it is reported as.** `alreadyDiscovered` keyed a unit on its file and range alone, so two controllers inheriting one `show` would have collapsed to a single unit. The key now includes the export path, so one method body can be reported once per controller that routes it, while a filter two controllers share still appears once.

**A Ruby ancestry walk says when it reached the library.** `superclassChain` used to return nothing at all both when a chain ended at one of `ancestryRootClassNames` and when it ended at a class the run could not read. The chain now ends in a `root` entry with the library class's name, and `underscoreConstantPath` and `resolveConstantFile` take the project's inflector acronyms.

**The Ruby value evaluator takes bindings for the enclosing block's parameters.** `stringValueOf(node, db, bindings)` and `evaluatedValue(node, db, bindings)` accept a map from a parameter name to the string to read it as. A reader that replays a block per element supplies `x` and gets the interpolated string back spelled, without a second reading of Ruby strings in the pack.

## 0.26.0 (2026-09-09)

0.26.0 pairs a GraphQL schema against the resolvers behind it, and teaches the graphql-ruby pack what a dataloader call reads.

### A graphql-ruby resolver that reads through the dataloader gets a storage read

A field that resolves with `dataloader.with(Sources::ActiveRecordBelongsTo, ::User).load(object.user_id)`, or with one of the `dataload` shortcuts, used to have no storage effect and a gap saying the call went through a value the run could not settle. The model is one of the call's arguments, so the field now records a read against `User` and the gap is gone.

It takes `@suss/framework-activerecord` in the same run to say which constants are models, as `-f activerecord=suss.activerecord.json` with a config giving `storageSystem`; the graphql-ruby pack alone does not record the read. `dataload_association` is still not read, because the model behind an association is declared on another class. ([#976](https://github.com/nimbuscloud-ai/suss/pull/976))

### A GraphQL schema is compared against the resolvers behind it

A schema read with `suss contract` and the code that implements it both provide `gql:Mutation.articleApprove`, and `check` used to report those as "claimed by more than one file": 210 of them on one repository, with nothing compared.

A document describes a boundary rather than serving it, the same way an OpenAPI document does, and the two are paired now. The schema reader also writes out the record behind each named type, so the two sides have structure to compare: a field's return type used to be the name `ArticleApprovePayload`, and a name has nothing to compare against the record a resolver declares.

### Fixes

- `suss init` prints commands that run. A directory of GraphQL documents is suggested only when a file under it has a query, a mutation or a subscription; Storybook stories are suggested once, at the directory they share; a project with more than one schema file gets one output file per schema; and a document is told apart from a schema by parsing it. ([#970](https://github.com/nimbuscloud-ai/suss/pull/970))
- A Ruby model spelled `::Order` or `Shop::Order` is recognized. The storage recognizer matched a bare name against every binding in the run, which never matched a compound path, and a leading `::` was read as part of the name.

### For contributors

**The corpus runs what `suss init` prints.** A target used to come with a pack list written in this repository, a third copy of what a project needs and not the path anybody takes. A target now says which directory to point `init` at; the run writes the config files `init` said to write, runs the commands it printed, and fails when one of them fails. Every defect the last sweep found sat between what `init` printed and what running it did. `init` suggests packs the hand-written lists left out, so every target reads more: saleor-dashboard went from 5903 summaries to 8739, twenty-server from 4505 to 6747. ([#974](https://github.com/nimbuscloud-ai/suss/pull/974))

## 0.25.0 (2026-09-08)

0.25.0 is three small fixes a sweep over two codebases turned up. ([#971](https://github.com/nimbuscloud-ai/suss/pull/971))

### A pack config kept outside the project says so

A relative path in a pack config is read against the config file, so a config written somewhere else resolves to a directory that is not there. Every class lookup through it came back empty and the run reported hundreds of gaps naming a base class the project defines. The run now says which value points where, before it starts:

```
suss.graphql-ruby.json says root is app/graphql, and there is nothing at
/elsewhere/app/graphql. A relative path is read against the config file, so a
config kept outside the project points at nothing.
```

### Fixes

- `export const Thing` beside `export default Thing` is not a pack fault. Every run of a React codebase printed `double-match react 1 unit matched twice, second dropped`. The dedup key is the function's own file and span, so a collision inside one file only ever means one function reached twice, which ordinary code does. Nothing was lost when the second claim dropped, and the check is gone.
- `suss ask` with no question exits 0. Printing the questions is what `suss --help` says to do, and it exited 1 for it. A question suss cannot answer still does.

## 0.24.4 (2026-09-08)

0.24.4 fixes two ways `init` and the GraphQL reader lost a file.

### Fixes

- `suss init` says which contract files it found, all of them. It kept one suggestion per reader, so the first `.graphql` file the walk reached won and the rest were dropped; on one project a fragment file was named as the schema and `schema.graphql` at the root was never mentioned, and two SAM templates in one repository lost the same way. A GraphQL file that declares types is read as a schema, and one with only operations goes to `--from graphql-documents`, which takes the directory. ([#968](https://github.com/nimbuscloud-ai/suss/pull/968))
- A fragment written in a `.graphql` file counts as registered. graphql-codegen scans `.ts`, `.tsx` and `.graphql` alike for documents, and the reader looked in the TypeScript alone, so a project keeping a fragment in a file of its own got an error saying its query throws. ([#966](https://github.com/nimbuscloud-ai/suss/pull/966))

## 0.24.3 (2026-09-08)

0.24.3 stops `check` reporting a query that works as one that throws.

### Fixes

- A GraphQL query that spreads a fragment the codegen preset registers is left alone. The client preset registers a fragment by writing it in a document of its own and inlines it by name, so nothing interpolates it; `check` read the query on its own, saw a spread with no definition, and reported that the query throws when it runs. On one React codebase that was 20 errors, every one of them wrong. A fragment written on its own in a `gql(...)` call now counts as registered, and a query that spreads a fragment nothing defines is still an error. ([#964](https://github.com/nimbuscloud-ai/suss/pull/964))

## 0.24.2 (2026-09-07)

0.24.2 fixes a Ruby service object that reported nothing, and a `setTimeout` that threw away a whole run.

### Fixes

- A Ruby service object's calls come back, however it keeps its connection. A class that builds its connection once in `def self.conn` and calls it from every request method used to report nothing, because the reader followed a name assigned in the same method and no further. It now reads what a method of that name in the same file comes back with, `@conn ||= Faraday.new(...)` included, and takes a base URL written as the first argument as well as under `url:`. On one Rails application with four vendor services, the calls it finds went from 4 to 12. ([#960](https://github.com/nimbuscloud-ai/suss/pull/960))
- A run with a `setTimeout` in it is readable again. Two packs give the function handed to `setTimeout` a unit of its own and the summary schema did not allow that kind, so `check` and `inspect` refused the whole file `extract` had written, and one such callback anywhere in a repository threw away the run. `check` also printed the reason it skipped a file up to the first newline, which is exactly where the reason starts. ([#958](https://github.com/nimbuscloud-ai/suss/pull/958))

## 0.24.0 (2026-09-07)

0.24.0 gives Python and Ruby a calling side, so `suss check` can compare what a service asks for against what the other side sends.

### A Python function that calls out over HTTP is a client of the route it calls

A FastAPI or Flask project used to report its own routes and its database calls, and nothing it reached, so `suss check` had no consumer side in Python at all. `@suss/client-requests` reads the calls requests gives a project, and a function that makes one comes back bound to the method and path it states:

```
GET /orders/{order_id}  (requests client | line 8)
```

That pairs with whatever serves the route in the same run: a route in the same project, a handler from another repository read into the same folder, or an OpenAPI document read with `suss contract`. The seven verb functions, `requests.request("PATCH", url)` and a `Session` all read the same way, and the URL goes through the same value evaluator a route's path does, so an f-string and a name defined elsewhere both resolve to the path they build. ([#933](https://github.com/nimbuscloud-ai/suss/pull/933))

### A Python caller says which statuses it handles, and `check` compares them

A function that calls another service and tests the response used to come back with one path and no conditions, so nothing could be compared against what the other side sends:

```python
def fetch_order(order_id: str):
    response = requests.get(f"{ORDERS_BASE}/orders/{order_id}")
    if response.status_code == 404:
        return None
    return response.json()
```

`suss check` now reports `Consumer expects status 404 but provider never produces it` when the route on the other side does not send one. The requests and httpx packs say which members of the response mean the status, the success flag and the body, and the caller's own body is walked the way a route's is. To pair the two sides the checker has to know which member a condition read and what it compared against, so Python conditions now record both, in a route as much as in a client. ([#939](https://github.com/nimbuscloud-ai/suss/pull/939))

### A Ruby condition says what it tests, and a Ruby caller says which statuses it handles

Every condition on a Ruby summary used to be the text it was written as, so nothing could read the status a guard names. A comparison, `nil?`, a member read and a negation each come out as themselves now, and a member read says the name it starts from and the members read off it. That is what the Faraday and Net::HTTP packs needed:

```ruby
response = conn.get("/orders/#{id}")
return nil if response.status == 404
```

Against a Rails action that never sends a 404, `suss check` now says `Consumer expects status 404 but provider never produces it`. Net::HTTP hands the status back as a string, and `response.code.to_i == 404` is read as a test on `code`. ([#941](https://github.com/nimbuscloud-ai/suss/pull/941))

### `check` warns when a queue that redelivers reaches a consumer that posts

An SQS queue that is not FIFO can deliver one message more than once, and a handler draining it that calls another service to create something makes that call again on the second delivery. That is the charge-twice bug:

```
[WARNING] repeatUnsafeConsumer
  SQS queue "OrdersQueue" can deliver one message more than once, and handler
  makes POST /v1/charges through stripe.charges.create while handling it. A
  second delivery makes that call again.
```

PUT, PATCH and DELETE land on the same resource twice, so they are left alone, and so is a FIFO queue. A call that sends an idempotency key is safe and still reported: a summary does not record the headers a call sends, and the finding says that it cannot tell. The consumer's call is found whether the pack recorded it as an effect, as the TypeScript clients do, or as a unit bound to the route it calls, as the Python and Ruby clients do. ([#949](https://github.com/nimbuscloud-ai/suss/pull/949))

### `inspect --diff` reports what changed at each boundary

The diff used to list the units that moved, a block each. A reviewer reading that learned a file gained a function, which the pull request's own diff shows better. The report now opens with the boundaries: what each route, consumer or Lambda responds with, and what a request reaches or stopped reaching through the calls it makes.

```
1 boundary changed: 1 outcome, 1 effect. 2 units inside the project also changed.

~ serves GET /orders/{id}  src/app.ts::show  (1 outcome, 1 effect)
  outcomes
    + responds 404 { error }  when  order == null
  effects
    + reads mongodb:orders  through loadOrder -> readOrder
```

An outcome that reached several routes from one filter, middleware or error handler is said once, above the blocks, with how far it reaches and which routes it missed:

```
From require_login  app/controllers/application_controller.rb
  + responds 401  when  session[:user_id].nil?
    at 14 of the 15 boundaries it runs on
    not at GET /health, which it also runs on
```

A route the filter covers that already responded the same way is not one of the exceptions, since nothing about it moved. A route on the second line is one where the filter runs and the outcome is still missing, and that is the line a reviewer checks.

A unit further down the call chain gets no block of its own, since the boundaries that reach it already show what its change did. Under the boundaries, the files with units that moved. A unit with a couple of lines to its name has them written out, one with more gets a count of the outcomes and the effects that moved, and one with a block of its own above is only named. A chain longer than three calls prints its first and last with `(2 intermediate units collapsed)` between them; `--chain full` prints every call and `--chain 0` prints none. Two more flags cap what the report costs: `--changed-files` takes the paths a change touched, one per line, so those files come last, and `--budget` stops the report at a number of characters and counts what it left out. The action passes both. ([#943](https://github.com/nimbuscloud-ai/suss/pull/943), [#944](https://github.com/nimbuscloud-ai/suss/pull/944))

### Fixes

- `suss init` suggests every pack, including the ones that shipped last week. The list it suggested from was a table somebody edited by hand, so the Python and Ruby client packs that arrived in 0.23.0 were never mentioned. Each pack now says which libraries it reads, and `init` matches your dependencies against that. ([#952](https://github.com/nimbuscloud-ai/suss/pull/952))
- `@suss/client-faraday` reads a request method on the Faraday module itself and on a connection `Faraday.new` built, so a Ruby service object comes back bound to the route it reaches. A connection built with `url: "https://api.example.com/v1"` serves its calls under `/v1`. Run it as `-f faraday` beside the rails pack. ([#934](https://github.com/nimbuscloud-ai/suss/pull/934))
- `-f httpx` and `-f aiohttp` cover the other two libraries a Python service calls out with, including a client or a session opened as a context manager. The Python binder now binds what `with X() as name` opens, and every name the adapter resolves goes through that binder. ([#935](https://github.com/nimbuscloud-ai/suss/pull/935))
- `-f net-http` covers Ruby's own HTTP client, in both the ways it is written: a module call such as `Net::HTTP.get(URI(...))`, and the longer form where a project builds a request object and sends it. `URI(...)` and `URI.parse(...)` belong to Ruby, so they sit in the value tables next to `File.join`. ([#936](https://github.com/nimbuscloud-ai/suss/pull/936))

### For contributors

**A pack says what it is, beside its own patterns.** `declares` on a pack gives its kind, the package it ships in, the libraries a project depends on for it to read anything, the sentence about what it reads, and any per-project config it needs. `suss init` reads that instead of a table in the CLI, and the pack tables on the [pack catalog](/packs/catalog) are generated from it by `npm run docs:packs`. Adding a pack used to mean three edits in three places, two of which failed quietly; `check:packs` now requires the declaration and `check:pack-tables` fails when the page has drifted from it. ([#952](https://github.com/nimbuscloud-ai/suss/pull/952))

**A package page reads like a package page.** What npm and jsdelivr render is the README, and several of ours had grown into design documents with no link back to the project. A README now says what the package does, how to install it, and what it produces, and the reference prose lives in `DESIGN.md` beside it, in the repository and out of the published tarball. `check:readmes` keeps every published package to that. ([#953](https://github.com/nimbuscloud-ai/suss/pull/953))

## 0.23.0 (2026-09-06)

0.23.0 makes a route report what the code around it responds with, in Ruby and in Python.

### A Rails action reports what its before_action filters respond with

A controller that writes `before_action :require_login` used to report only what the action's own body does, so a route behind a login check looked like it always returned 200.

Each filter method now gets a summary of its own, saying what it responds with and where it hands the request on, and every action it covers reports the two together: 401 under the filter's own test, and the action's outcomes under the negation of it. `only:`, `except:` and `skip_before_action` decide which actions a filter reaches, a filter written on `ApplicationController` reaches every controller that inherits it, and a `rescue_from ... with:` handler is reported on the paths that raise. Looking up a superclass by name follows Rails' autoloading now, so a base class in `app/controllers` is found; before this, only a file sitting directly under `app` was. ([#930](https://github.com/nimbuscloud-ai/suss/pull/930))

### A Python route reports what its dependencies, middleware and error handlers respond with

A FastAPI dependency that raises 401, an `@app.middleware("http")` that returns 429 and an `@app.exception_handler` that turns an error into a 500 used to be invisible from the route, and so did a flask-restx service's `@app.before_request` hook and `@api.errorhandler`.

Each now gets a summary of its own, `inspect` says which of them wrap the route, and the route's own transitions include theirs, each marked with where it came from. A dependency is read from the app or router construction, the decorator's `dependencies=[...]`, a parameter default and an `Annotated[...]` parameter alike, and a router's dependencies reach a route written on it from another file. A route whose whole body is one `return {"status": "ok"}` used to be reported without a response; it now reports the library's default status with that body. ([#923](https://github.com/nimbuscloud-ai/suss/pull/923))

## 0.22.4 (2026-09-06)

0.22.4 puts the behavior diff on a pull request, and pairs a handler with the OpenAPI document for its route.

### A GitHub Action posts the behavior diff on a pull request

Point a workflow at `nimbuscloud-ai/suss/.github/actions/inspect-diff@main` and it reads both sides of the pull request, runs `inspect --diff` over them, and posts one comment that it edits again on every push. The comment says which units changed behavior and how they changed, whether or not the pull request edited the lines they are on. It keeps both summary files as an artifact of the run.

The [action README](https://github.com/nimbuscloud-ai/suss/tree/main/.github/actions/inspect-diff) has a workflow to copy. Runs share suss's per-file cache, so reading the head costs about what the pull request touched, and if the workflow also runs when something lands on `main`, it reads each of those commits as it goes and a later pull request compares against what it already read. ([#916](https://github.com/nimbuscloud-ai/suss/pull/916))

### A handler is compared against the OpenAPI document for its route

A service with its own OpenAPI file and no client in the run used to come back from `suss check` as `Nothing was compared.`, with a note that the route was claimed by two files. The handler and the document are now paired on the route, so a status the code produces and the document does not declare is an error, and a response the document declares that no path produces is a warning. ([#915](https://github.com/nimbuscloud-ai/suss/pull/915))

### Fixes

- `inspect --diff` reports every caller of a route, and a narrowed branch as one line. Several clients of one route used to collapse to one entry, so a change to any of the others printed as no change; each client now pairs by its own name under the route, as `client:GET /pet/{petId}::getPetById`. A transition that kept its output and changed its guard prints as one `~` line with the guard before and the guard after. ([#914](https://github.com/nimbuscloud-ai/suss/pull/914), [#918](https://github.com/nimbuscloud-ai/suss/pull/918))
- Middleware and hooks the project builds itself reach the routes they wrap. A Hono middleware returned by a project factory such as `requireCaller({ header: "x-caller" })` used to be skipped, and a zod-openapi `defaultHook` given to the app constructor was never read, so every route's 401 or 400 was missing. A route's declared contract is compared against what the handler and its wrappers produce together, and a status spread into a route object's `responses` from a shared object is read as declared. ([#904](https://github.com/nimbuscloud-ai/suss/pull/904), [#906](https://github.com/nimbuscloud-ai/suss/pull/906), [#908](https://github.com/nimbuscloud-ai/suss/pull/908), [#909](https://github.com/nimbuscloud-ai/suss/pull/909))
- A Prisma implicit many-to-many has a boundary for its join table. `connect`, `disconnect` and `set` through such a relation used to go unrecorded, since the join table is not in the schema. ([#905](https://github.com/nimbuscloud-ai/suss/pull/905))

## 0.22.3 (2026-09-06)

0.22.3 gives a Rails action and a Python route one transition per branch, with the status each branch responds with.

### A Rails action reports what it responds with, on each branch

`render ..., status:`, `head` and `redirect_to` each set the status Rails sends, and an action that responds differently down two branches gets one transition per branch with the test that leads to it.

The routes file is read for `scope`, `namespace`, `controller:`, `path:`, nested and singular resources, and a bare verb inside a resource block. A helper an action calls by its bare name is followed into its own summary, and the methods Rails gives every controller are left off the effect list, so what remains is what the action reaches in the project. ([#881](https://github.com/nimbuscloud-ai/suss/pull/881), [#894](https://github.com/nimbuscloud-ai/suss/pull/894), [#895](https://github.com/nimbuscloud-ai/suss/pull/895))

### A Python route that raises reports the status it raises with

FastAPI's `HTTPException` and Flask's `abort` end a path with their status, so a route with a guard reports 404 under the guard and 200 under its negation. A SQLAlchemy session the handler takes as a parameter, builds with `Session()`, or gets from a helper is recognized, and a 2.0 `update(...).values(...)` is classified as a write. ([#884](https://github.com/nimbuscloud-ai/suss/pull/884), [#896](https://github.com/nimbuscloud-ai/suss/pull/896))

### For contributors

**A pack declares the calls that respond, and the adapter walks them.** `responseStatusCalls` on a Ruby `controllerActions` pattern or a Python route pattern says which calls end the request and where each takes its status. The adapter hands every one to the shared path engine as a terminal and builds one branch per path, the same walk the TypeScript adapter has always done, so a status reading and the effects that reach a branch come out per branch. `ambiguousReading` is gone from the Ruby adapter with nothing left to produce it. ([#895](https://github.com/nimbuscloud-ai/suss/pull/895), [#896](https://github.com/nimbuscloud-ai/suss/pull/896))

## 0.10.0 (2026-08-20)

0.10.0 spells a store, a bus and a metric the way OpenTelemetry's semantic conventions do, so a summary and a span say one boundary the same way.

### A store and a bus go by the name OpenTelemetry uses

A summary now says `postgresql` where it said `postgres`, `aws.dynamodb` where it said `dynamodb`, `aws_sqs` where it said `sqs`, and `aws.sns` where it said `sns`, which are the values a trace gives `db.system.name` and `messaging.system`. Summaries written before this read back with the new names, so nothing published has to be regenerated, and the format is at schema version 5.

Two things to update by hand: a suppression that says which bus (`bus:sqs order.placed` becomes `bus:aws_sqs order.placed`), and a `storageSystem` in pack config for `@suss/framework-sqlalchemy`, `@suss/framework-activerecord`, `@suss/framework-prisma` or `@suss/framework-drizzle`, where `postgres` becomes `postgresql`. ([#453](https://github.com/nimbuscloud-ai/suss/pull/453))

### A metric's measurement words are OpenTelemetry's

A summary now says `histogram` where it said `spread`, and `gauge`, `delta`, `cumulative` where it said `point`, `interval`, `sinceStart`. Those are the metrics data model's point kinds and aggregation temporalities, and Cloud Monitoring's own metric kinds spell the last three the same way. Summaries written before this read back with the new words, and the format is at schema version 6. Nothing needs updating by hand: no suppression rule or pack config spells these words. ([#472](https://github.com/nimbuscloud-ai/suss/pull/472))

### For contributors

**Each protocol says which of its words are OpenTelemetry's.** A boundary protocol module declares `semconv`, the attribute each identity field goes under, and `semconvAttributes(binding)` reads a binding as the attributes a span would state. A field is in that projection only when our value is the value a span gets, so `storage.accessPath`, a `"default"` scope and a `"*"` REST method stay out of it. Protocols nobody crosses at run time, `function-call` and `metric` among them, declare an empty mapping, and the compiler makes a new protocol answer the question. [Boundary semantics](/theory/boundary-semantics#where-the-words-come-from) has the table.

## 0.5.0 (2026-08-14)

0.5.0 follows a Python or Ruby handler into the database work behind it, and reports what each route's body does.

### Both languages classify database calls

`@suss/framework-sqlalchemy` and `@suss/framework-activerecord` compose onto whichever route pack a run already uses. Python matches a query by what the method behind the call says it returns, which reads through a project's own base class; Ruby matches by what the receiver's class inherits, which reads through `ApplicationRecord`.

A chain like `Model.query().filter_by(id=x).first()` is one read, saying which model, which rows (`selector`) and which columns (`fields`). A handler that hands off to a service function reports the call, and the service function's own summary reports the work, so `suss ask "what does GET /orders reach"` follows the call and `why does` says which function the work is in. ([#284](https://github.com/nimbuscloud-ai/suss/pull/284), [#287](https://github.com/nimbuscloud-ai/suss/pull/287), [#289](https://github.com/nimbuscloud-ai/suss/pull/289), [#292](https://github.com/nimbuscloud-ai/suss/pull/292))

### A Python route mounted through a shared framework package reports its path

The chain many production Flask services use, an entry file handing a loader object to a library function, the loader returning a written-out list of namespaces, a loop mounting whatever comes back, is followed the whole way. That took a class becoming a value containing its methods, an argument reaching the parameter it is passed to, and imports written inside functions being read. On two measured services every route now has its full path where none did.

### Fixes

- A Python route reports what its body does. Each return is a branch with its status and the conditions that reach it, and the calls a body makes are invocation effects with the conditions that gate each one. A route that declares no response keeps a transition anyway, so the work has somewhere to be recorded. ([#283](https://github.com/nimbuscloud-ai/suss/pull/283))
- Gap messages point at the thing. A mounted list declined over one unmatched entry says which entry, what it resolved to, and that the rest matched. A body the path engine declines keeps its route, path and method, and says what was declined, the budget cap included. ([#294](https://github.com/nimbuscloud-ai/suss/pull/294))
- A handler with a run of guards reports one transition where it reported many. Two paths that differ only over a branch they both pass through become one, in the engine, for every language. The two handlers that used to lose everything to the path budget no longer come near it.

### For contributors

**Every adapter runs the same fact contract.** `@suss/resolution` ships six executable cases stating how a fact has to be keyed, each adapter supplies its own source per case, and none declares a known gap. The kit caught three bugs on its first Ruby run that had already been fixed in Python and never carried across, and one mistake in itself.

**The rule profiler is the tool for slow extractions.** A CPU profile bottoms out at `unify` and `lookup` and cannot say which rule asked for the work; `profileEvaluationAsync` charges time and tuples to each rule. It found a join that derived 30k demand tuples to produce 224 rows, and an index that built a string out of every node id on every lookup. The measured extract went from 25.2s to 4.2s across three changes, and three plausible optimisations were measured slower and written down so nobody redoes them.

**Containment with inheritance is its own relation.** Deriving into `holdsProperty` turns a stated fact into a derived one, and the on-demand rewrite gates it behind demand nothing generates. `contains` reads `holdsProperty` and adds what a base class declares.

**A version bump no longer breaks the workspace.** `preparePublish` left sibling `devDependencies` pinned at the old version, so npm fetched them from the registry instead of linking the workspace. They are `*` now.

**A new package has a checklist.** The coverage list, the packages table, the doc counts, a LICENSE force-added past the gitignore rule, and a trusted publisher on npm before the release workflow can push it, bootstrapped with a prerelease under a non-latest tag.
