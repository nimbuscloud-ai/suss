---
title: REST findings
description: Status, response body, contract and route findings for HTTP servers and clients.
---

# REST findings

### `unhandledProviderCase`

**Severity:** warning, or info for several situations under one status.

The provider produces a status, or a body case within a status, and the consumer doesn't have a branch that tells it apart. The consumer goes on as it does for a success, or ignores the answer.

```
[WARNING] unhandledProviderCase
  Provider produces status 404 but no consumer branch handles it
  provider: src/api.ts::get (src/api.ts:13)
  consumer: src/orderPanel.ts::loadOrder (src/orderPanel.ts:1)
  boundary: express (http) GET /orders/:id
```

You can't name an input and a wrong result here. The fall-through may be exactly what the author intended, and over the pinned corpus this kind was wrong far more often than right.

The narrower case, a path that will misread a response, is `misreadProviderResponse` below, and that one is an error.

**Legitimate when:** the consumer doesn't care, such as when a `try`/`catch` deals with whatever goes wrong.

**A bug when:** the consumer ignores the status. Add a branch, such as `if (res.status === 404) return null`.

#### Handled statuses

After a status test with no `else`, the rest of the function handles the other statuses when it throws, or when a success was tested and the rest doesn't use the body.

```ts
if (res.status === 200) {
  return res.json();
}
return null; // handles the 404
```

It can use the body too, once the tests took every success the provider sends.

After `if (res.status === 404) return null`, the rest is for a success, so a 422 is still reported when it returns.

A consumer can also handle a failure by what the body says instead of by its status:

- `if (res.error) showError(res.error)` handles a 404 that sends `{ error }` when the 2xx bodies don't have an `error`.
- The `else` of `if (data.exists) { ... } else { showError() }` handles a 400 whose body has no `exists`, or sends it as `false`, when a 2xx body has one. That `else` has to do something: without an `else`, the 400 is still reported.

A provider response declared as a range, such as an OpenAPI `4XX`, is one declared response that may arrive with any status in it.

It counts as covered when the consumer covers any member, whether that's a branch on 404, a `!res.ok` guard, or a catch on a throwing client.

When the consumer doesn't cover any member of a range, the finding is reported once, saying `Provider produces statuses in the 4XX range but no consumer branch handles any of them`.

#### A path value of the wrong type

Some frameworks send a status themselves when a value in the path doesn't fit the type the route declares:

```rust
async fn show(Path(id): Path<u64>) -> Json<Order>   // axum sends 400 for /orders/abc
```

FastAPI sends 422 for `id: int`, and NestJS sends 400 for `@Param("id", ParseIntPipe)`. A client usually fills the path with an id it got from the service, and then that status never comes back. suss can't tell yet which values a client puts there, so the finding is low confidence and says so.

It stays at high confidence when a query value or a body can cause the same status. When suss couldn't read one of the route's inputs, such as a `Depends(...)` on a package it has no source for, the finding stays low and the reason says that too.

#### One status in several situations

When the provider returns one status under several conditions and the consumer has a single branch for it, the finding says `Provider returns status 200 in 3 different situations, and the consumer treats them all the same`, at info.

It appears only when suss read every one of those bodies and they differ in a field or a literal, because that difference is the only thing a client could tell them apart by.

Bodies that match, or one suss couldn't read, don't give the client anything to tell apart, and there's no finding.

A client whose branches for that status also test a prop, state or a literal still treats the situations the same, because none of those come from the response. When the extra test is of another call's result, such as `useRef(null).current`, suss can't tell whether that value came from the response, and the finding is marked [low confidence](/reference/findings/#confidence) with that reason.

#### A field only some responses send

When two responses with the same status differ in a field, such as a `next` that the last page leaves out, the finding says `has body field next that other transitions lack, but the consumer has no branch that tests for this field`.

A client doesn't need an `if` to handle that. These all work with and without `next`, and none of them gets the finding:

```ts
return page.next?.cursor ?? null;
return page.next ? page.next.cursor : null;
if (page.next !== undefined) { return page.next.cursor; }
```

`page.get("next", {}).get("cursor")` in Python and `page.dig("next", "cursor")` in Ruby are the same. A client that reads `page.next.cursor` without a test, or before it, still gets the finding.

#### Partly read consumer

The finding stays a warning, marked [low confidence](/reference/findings/#confidence), when part of what it rests on went unread:

- Some of what the consumer does didn't match a pack terminal, or its read threw. The consumer may handle the status there.
- An error handler adds the status, and the run couldn't tell whether it catches what the route throws.
- A middleware sends the status, and suss couldn't read whether it's registered before the route.
- The consumer may test the situation in a condition suss couldn't read.

### `misreadProviderResponse`

**Severity:** error, or a warning when the consumer has a default for the field.

The path runs on a response the provider sends, reads a field that response's body doesn't include, and doesn't test anything that tells that response apart from one that does include it. Whatever the path does with the value runs on undefined.

```
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "customerName", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: src/api.ts::get (src/api.ts:13)
  consumer: src/orderPanel.ts::loadOrder (src/orderPanel.ts:1)
  boundary: express (http) GET /orders/:id
```

`unhandledProviderCase` is about coverage. This kind is about behavior: whether the code reads something the other side never supplies, the same test the storage and GraphQL read checks make.

**Legitimate when:** the provider sends the field through a path suss couldn't read, a wrapper or a spread it flattened away. Suppress.

**A bug when:** a rename or a copy-paste left the consumer reading a field this endpoint never sends. Fix the read, or fix the provider.

#### A default that's always used

A client with a default keeps working after the provider renames the field, and shows the default every time:

```ts
const { items = [] } = await res.json();   // the route sends { results }
```

```
[WARNING] misreadProviderResponse
  The consumer's fall-through path reads "items" with a default to fall back on, but no response the provider sends includes it, so the default is always used.
```

suss reports it when the path runs on a 2xx, it read the body of every response the route sends, and none of them includes the field. For `body.items ?? body.results ?? []`, none may include either field.

A failure path stays quiet. One error reader with `body.message ?? "failed"` usually serves many routes, and some of them don't send a message.

#### A struct the consumer hands on

Most Go clients decode the body into a struct and return it, so the code that reads the fields is somewhere else:

```go
type Order struct {
	Title string `json:"title"`
	Total string `json:"total"` // the route sends { title, amount }
}

var order Order
if err := json.NewDecoder(res.Body).Decode(&order); err != nil {
	return nil, err
}
return &order, nil
```

suss reports `total` when no response of the operation has it, at low confidence, because it can't see whether anybody reads the field. Storing the struct and passing it to a function count the same way. When the path also reads `order.Total` itself, the finding is high confidence.

A field that another response has isn't reported. One struct often has the fields of both the result and the error body, and the caller knows which of the two it got.

#### A field the consumer tests first

A client that reads a field only after a test for it works with a body that doesn't have the field, and suss doesn't report it:

```ts
let message = "Failed.";
if (typeof body.error === "string") {
  message = body.error;
} else if (body.error) {
  message = body.error.message;
}
```

Any way to ask whether the field is there counts, such as `"error" in body`, or `if (!body.error) return` before the read. In Go that's a comparison with the field's zero value, such as `reply.Error != ""` or `reply.Extra == nil`. suss still checks `body.error.message` against the responses that do send an `error`.

suss still reports a field the consumer throws without. With `if (!body.user) throw new Error("No user.")` before the read, every call fails after the provider renames `user`. When the consumer throws with the field as well, as in `throw new Error(body.error.message)` for a 400, it does without it. Returning an error in Go counts as throwing.

A comparison with a value, such as `body.code === "LIMIT"`, doesn't ask whether the field is there. After a provider renames `code` it's false every time, and suss reports the read.

#### Exceptions

It's narrow on purpose.

- A field any of the consumer's guards test is never reported. `if (res.error)` is how the consumer tells the failure body apart, so it expects `error` to be undefined on the 200.
- A field the consumer has something else to use for is never an error alone. That covers `body.message ?? "failed"`, and a read inside a condition's test, such as `body.items ? body.items.length : 0`. For `body.message ?? body.error` there's a finding when the body has neither, and it says `reads "message" or "error"`.
- A field that no response includes, read off a failure, isn't an error when a function of the project runs in front of the route and suss couldn't read all it sends, as with a Next.js `proxy.ts` built by a library. That function may send the field, and suss leaves a [`lowConfidence`](/reference/findings/meta-and-runs#lowconfidence) note.
- A body with spreads or an opaque shape isn't checked, and a status the provider returns across several transitions fires only when every one of them lacks the field.
- A field no variant of a union body (such as an OpenAPI `oneOf`) has is reported at high confidence. A field only some variants have is covered when the branch's guards leave only variants that have it, such as after `body.kind === "link"`. Otherwise it's reported at low confidence, since the branch may read it before the guard.
- Reading a field off a body or nested object the provider allows to be null is reported at low confidence. A guard that rules the null out, such as `if (body.courier)` or `body.courier !== null`, clears it, and so does reading with `?.` every time. `body.courier !== undefined` doesn't, since a null gets past it.
- The branch has to run on the response: a status guard, a range such as `!res.ok`, or the fall-through over the 2xx class. A guard is read the way round it's written, in `?` and `&&` too. The `else` of `res.status === 200` and the code after `if (res.ok) return` never run on a 200. A branch guarded on a body field never runs on a response whose body can't satisfy the guard.
- A response declared as a range is one response that may arrive with any status in it. A branch on 404 is judged against the `4XX` body, and the finding mentions the range.

#### Reads

A read counts whatever name the consumer gave the body on the way. Each of these reads `customerName` off the body:

::: code-group

```ts [TypeScript]
const order = await res.json();
order.customerName;

const { customerName } = await res.json();

res.json().then((order) => order.customerName);

// axios's data
const { data } = await axios.get(`/orders/${id}`);
data.customerName;

// the value a project helper returns from res.json()
const body = await readBody(res);
body.customerName;
```

```py [Python]
# directly
resp.json()["customer_name"]
resp.json().get("customer_name")

# through a name
body = resp.json()
body["customer_name"]
body.get("customer_name")
```

```rb [Ruby]
JSON.parse(response.body)["customer_name"]
JSON.parse(response.body).fetch("customer_name")
JSON.parse(response.body).dig("customer_name")
```

:::

A method called on a field, such as `order.lines.map(...)`, reads only `lines`.

### `deadConsumerBranch`

**Severity:** warning.

The consumer has a branch for a status the provider never produces. It usually comes from a consumer copy-pasted off another endpoint.

```
[WARNING] deadConsumerBranch
  Consumer expects status 410 but provider never produces it
  provider: src/api.ts::get (src/api.ts:5)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: express (http) GET /orders/:id
```

The branch never runs and doesn't cause a misread. There's no wrong result to name. Whether to delete the branch or fix the provider is a judgement.

**Fix:** delete the branch, or add the missing status to the provider's contract.

#### Exceptions

A status inside a range the provider declares (404 against an OpenAPI `4XX`) counts as produced, and a provider with a `default` response produces any status. Neither makes a branch dead.

suss never reports a branch for a 5xx as dead, because any server can fail. A client that handles a 500 or a 503 is right to do it, even when no path of the provider sends one.

suss leaves out a status that the consumer only tests in a function it shares with other callers:

```ts
async function handle(response: Response) {
  if (response.status === 422) {
    return null;
  }
  return response.json();
}

const loadOrder = async (id: string) => handle(await fetch(`/orders/${id}`));
const saveOrder = async (id: string) =>
  handle(await fetch(`/orders/${id}`, { method: "PUT" }));
```

`handle` tests the 422 for `saveOrder`, so `loadOrder` doesn't get a finding when its route never sends one. suss can't list every caller of a function, so it leaves the status out even when it knows of one caller. A status that the consumer tests in its own body is still reported.

A provider suss read only in part may send a status its summary doesn't show. A branch on one of those statuses is still reported, marked [low confidence](/reference/findings/#confidence) with the reason:

- A route behind a wrapper suss couldn't read, such as one a library factory built, can send a redirect or a failure from it.
- A route that throws something without an error handler to catch it gets a status from the framework.

### `providerContractViolation`

**Severity:** error, and warning for a declared status the handler never produces.

The provider produces a status or a body its declared contract doesn't include. A caller built to the contract meets something the contract never told it about and takes a path written for something else.

```
[ERROR] providerContractViolation
  Handler produces status 422 which the openapi document does not declare
  provider: src/api.ts::post (src/api.ts:13)
  consumer: openapi:openapi.yaml::POST /orders (openapi:openapi.yaml:7)
  boundary: express (http) POST /orders
```

The other direction is a warning, because a document routinely declares the 401 the middleware sends or the 404 the router sends:

```
[WARNING] providerContractViolation
  The openapi document declares response 410, and the handler has no path that produces it
```

A body that doesn't match lists every place it differs:

```
[ERROR] providerContractViolation
  Handler returns a body on status 200 that does not match the declared schema: items[].courier: the code may return null, and the declared schema says an object
```

**Fix:** add the status to the contract, or take it out of the handler. For a declared status the handler never produces, suppress it when something in front of the handler sends it.

#### Contract side

Where the contract is written in the handler's own code, as with ts-rest or hono-openapi, the provider and consumer fields point at one summary. The checker skips the comparison when the contract source is derived from the implementation.

Where the contract is a separate document read with `suss contract`, the document is the consumer side.

A declared 5XX isn't reported at all. A status that several paths send, such as two filters that each refuse with 403, is reported once, and the description lists the code that sends it.

#### Partly read handler

A finding about one keeps its severity and is marked [low confidence](/reference/findings/#confidence):

| What suss couldn't read | Findings marked low |
|---|---|
| The whole handler, part of what it returns, or one of its statuses | Every declared status it's said never to produce |
| A filter in front of it | A declared redirect or failure it's said never to produce |
| Whether an error handler catches what it throws | A declared 4xx it's said never to produce |
| What a middleware sets, when a path depends on it | A status or a body on that path |
| A value compared with an enum, such as a string the handler builds | The body, since the value may be one the enum allows |
| A key of the body, such as a model's key that an alias generator the project wrote decides | The body at that key, and a required key the body seems to leave out when the name of any key in it didn't settle |

Every `unhandledCase` gap on the provider is reported here. An `unreadOutcome` gap isn't. It comes out as `lowConfidence` at info, because the pack has no pattern for what the handler returns.

#### Two functions serving one route

When two functions serve one operation's route, such as two API versions a header picks between, an operation named after one of them is compared with that one. A generator writes such a name as `OrdersController_2024_06_11_getOrder`.

Otherwise each function is compared, and only a finding every one of them shows is reported.

### `consumerContractViolation`

**Severity:** warning, and info for a read of a field the contract declares optional.

The consumer's expected statuses or body reads disagree with the contract. It handles a status the contract doesn't declare, fails to handle one the contract requires, or reads a body field the contract doesn't promise.

```
[WARNING] consumerContractViolation
  Contract declares response 404 but consumer does not handle it
  provider: openapi:openapi.yaml::GET /orders/{id} (openapi:openapi.yaml:12)
  consumer: src/client.ts::loadOrder (src/client.ts:1)
  boundary: openapi (http) GET /orders/{id}
```

You can't state a wrong result against a contract alone: a branch for an undeclared status never runs, and a missing branch may be the intended fall-through.

**Legitimate when:** the consumer doesn't care, because a wrapper throws on the status and something above catches, or because the declared response never arrives on this caller's path.

**A bug when:** the consumer falls through to a path written for a different answer. Handle the status, or take it out of the contract if the provider doesn't serve it.

A contract's range and `default` entries widen what's declared. A branch on 404 agrees with a declared `4XX`, and every status counts as declared against a contract with a `default`. A declared range is reported once when the consumer doesn't handle any member of it.

suss leaves out an undeclared status that the consumer only tests in a function it shares with other callers, as it does for [`deadConsumerBranch`](#deadconsumerbranch). Such a test still counts when the contract declares the status, because the function handles it for this consumer too.

A consumer suss read only in part is still told it leaves a declared status unhandled, marked [low confidence](/reference/findings/#confidence).

### `contractDisagreement`

**Severity:** warning.

Two or more contract sources describe the same boundary and declare different things. `sources` lists every contributor.

```
[WARNING] contractDisagreement
  Sources disagree on status 500 at GET /pets/{id}: declared by [GetPet], not declared by [GET /pets/{id}]
    also from: openapi:public.yaml::GET /pets/{id}
  boundary: apigateway (http) GET /pets/{id}
```

At most one of them is right, and the repository doesn't say which.

**Legitimate when:** the sources describe different deployments of the same route, where one serves a status the other can't.

**A bug when:** they describe one deployment. One of them is stale and the run can't tell which. Someone who knows which document is maintained has to decide.

### `contractOperationUnimplemented`

**Severity:** warning.

A contract source declares an operation that isn't implemented by any extracted provider.

```
[WARNING] contractOperationUnimplemented
  The openapi contract declares POST /orders/{id}/refunds and there is no extracted provider that implements it.
  boundary: openapi (http) POST /orders/{id}/refunds
```

**Legitimate when:** the document describes this code and also operations another service serves, such as one spec for two services behind a gateway, or the handler is registered through a framework or a route table suss doesn't read. Suppress the operations the other service serves.

**A bug when:** the operation was removed from the code and the contract still declares it. Take it out of the contract.

#### Documents

Each document is judged separately. The finding fires only for a document the code serves at least one operation of, because a served operation is the evidence that the document describes this code.

When the code doesn't serve any operation of a document, its operations aren't reported.

The document may be the contract of a service this code calls, or of a server suss couldn't read. When the code doesn't call it either, the run gets one [`contractUnpaired`](/reference/findings/meta-and-runs#contractunpaired) note about it.

The code may serve some operations of a document while another server in the project wasn't read, such as JavaScript the tsconfig leaves out. The missing operations may be served there. They go in one `contractUnpaired` note together, and this finding isn't reported for them.

A file counts as a server only when it uses a library that a pack reads routes from, or has a handler in it. A script or a page that wasn't read doesn't change anything. A server in another package counts only when several packages serve the document.

The same goes for an app or a router that the code hands to a function suss couldn't follow, for a package that adds routes, and for a line in a routes file that loads more of them. When any of those is under a path, only the operations under that path go in the note.

If the app uses a package that suss doesn't know, the operation is reported at low confidence, and the reason says which package it is.

#### Route matching

An operation meets a route of the same shape however each side spells the parameter. `/orders/{order_id}` is served by `/orders/:pk`.

The exception is a route that describes a different resource. When the parameter names disagree, and the code serves the document's other methods for that path only at a longer path below the route, the operation is reported. `/relations/:collection/:field` does that for a document's `/relations/{id}`.

### `restMethodOnUnknownPath`

**Severity:** error.

A client calls a path its own service doesn't serve. Someone renamed or removed the route and left the client calling the old one. Every call gets a 404, or a 405 when the service serves the path under another method.

`fixtures/missing-route-nextjs` is a Next.js app whose order route was renamed from `summary` to `totals`, with the order panel still calling the old name:

```ts
// app/api/orders/[id]/totals/route.ts
export async function GET(_request: Request, context: { params: { id: string } }) {
  return NextResponse.json({ id: context.params.id, total: 42 });
}

// lib/panel.ts
export async function loadSummary(id: string) {
  const res = await fetch(`/api/orders/${id}/summary`);
  return (await res.json()).total;
}
```

<!-- suss:example fixture=missing-route-nextjs -->

```bash
suss extract -p tsconfig.json -f nextjs -f fetch -o .suss/code.json
suss check --dir .suss
```

<!-- suss:excerpt -->

```
[ERROR] restMethodOnUnknownPath
  loadSummary calls GET /api/orders/{id}/summary, and shop, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.
  consumer: lib/panel.ts::loadSummary (lib/panel.ts:4)
  service: shop, 1 route read
  boundary: fetch (http) GET /api/orders/{id}/summary
  to silence this one, add to the rules in .sussignore.yml:
    - kind: restMethodOnUnknownPath
      boundary: "GET /api/orders/{id}/summary"
      consumer: { summary: "lib/panel.ts::loadSummary" }
      reason: TODO say why you accept this
```

**Legitimate when:** something suss doesn't read serves the path: a reverse proxy or a load balancer rule in front of the app, a route a plugin adds, or a file the build copies in. Suppress the call with the rule it prints.

**A bug when:** the route was renamed or removed and the client wasn't updated, or the client has a typo in its path. Point the client at the route that serves it now, which is usually among the routes nearby.

In the JSON, `provider` repeats the consumer, since there is no route to point at.

`target` gives the service, how many routes suss read for it, and the routes nearby. Those are the ones at the same path with another method, and the ones whose path differs from the call's in one written segment, which is usually where the route moved.

#### Conditions

A call that doesn't pair with anything is reported only when suss read enough to say the route isn't there. All four of these have to be true:

1. suss knows which service the call goes to.
2. It read the whole call.
3. It read the service's whole route table.
4. The service doesn't have a route that can take the call, whatever its parameters are. A call to `/workspaces/{id}/{kind}` may reach `/workspaces/{id}/invites`.

A GET route also takes a HEAD call in Express, Next.js, Flask and Rails, and the first three respond to OPTIONS at a route's path. FastAPI sends a 405 for both, so suss reports them there.

A call that meets everything but the first goes under `unchecked.routes` in the JSON, with the reason, and the text report lists it.

So does a call that no route takes when the run left out a server of that service, such as JavaScript the tsconfig doesn't include. The route may be in there. When only a base URL says where the call goes, a server that wasn't read in any package counts.

That keeps "suss checked and didn't find anything" apart from "suss couldn't tell which service the call goes to". The usual case is a relative call from a frontend package that doesn't serve any routes itself and reaches the API through a proxy.

#### Target service

- A relative URL goes to the workspace whose code makes the call.
- A base URL the deployment sets, such as `${process.env.API_URL}/orders` with `API_URL` in a `wrangler.toml`, goes to the one service that serves routes under the path the base gives. The exception is a deployment that sets it to a public host, which may be another company's API.
- A service with a route below a base the deployment sets, described under [the route table](#fully-read-route-tables) below, may serve under any path. It counts as serving under the call's path.
- A call to a host the code writes out isn't reported. It may be another company's API, or a service in this run that isn't tied to a workspace.
- A Python run doesn't give its routes a workspace, so a relative call from a frontend package goes under `unchecked.routes`. A client whose base URL a deployment sets, such as a Worker's `wrangler.toml` or a Lambda's `serverless.yml`, reaches them.

#### Fully read calls

The method is known, and every segment of the path is text or a whole-segment parameter. These calls aren't reported:

- a path with a piece suss couldn't read in full, such as `{slug}.json`,
- a base URL that isn't set anywhere,
- a default taken over an environment variable suss couldn't read, as `${process.env.API_URL ?? ""}/orders`, including when that default reaches the call through a name, an import, a field or the value a client is built with.

A call on a client built on a base suss couldn't read isn't reported either:

::: code-group

```ts [TypeScript]
axios.create({ baseURL: process.env.API_URL })
```

```py [Python]
httpx.Client(base_url=os.environ["API_URL"])
```

```rb [Ruby]
Faraday.new(url: ENV["API_URL"])
```

:::

A write to a library's default base anywhere in the run, as `axios.defaults.baseURL = process.env.API_URL`, does the same for every relative call on a client of that library that doesn't set a base. Such a client has `urlPartUnread` on its http metadata.

A variable the deployment sets can also be in the middle of a path, as in `` fetch(`/api/${process.env.AREA}/orders`) ``. `AREA` may be `sales` or `sales/eu`. When a route takes the call only if the value contains a slash, suss reports the call at low confidence. The reason says which route, with its file and line:

```
the deployment sets `AREA`, and the value may contain a slash; GET /api/sales/eu/orders at src/handlers.ts:3 may serve the call then
```

When no route takes the call, whatever the value is, it's reported at high confidence.

#### Fully read route tables

No route's path starts with a base the deployment sets, and no route that suss couldn't read in full may take the call.

A route written `` app.get(`${process.env.ROOT}/health`, h) `` is `GET {ROOT}/health`. A call to `/shop/health` reaches it when the deployment sets `ROOT` to `/shop`. The run doesn't say what `ROOT` is. A service with such a route isn't checked.

A route whose path suss couldn't read may be the one a call reaches. suss lists that call as not compared, under the route, and goes on reporting the calls the route can't take. It uses what it did read: the route's method, the prefix its router is mounted at, and the end of the path when only the prefix is unknown.

These lines are from `fixtures/unread-route-express`, where the deployment sets both of the `settings`:

```ts
admin.get(settings.reports, listReports);
app.use("/admin", admin);
app.use(settings.base, orders);
```

`listReports` may take a GET below `/admin`, and a route written `/orders` on the `orders` router may take a GET that ends in `/orders`. Nothing else is left out:

<!-- suss:example fixture=unread-route-express -->

```bash
suss extract -p tsconfig.json -f express -f fetch -o .suss/code.json
suss check --dir .suss
```

<!-- suss:excerpt -->

```
3 REST calls were not compared, because a route suss couldn't read may take them:
  GET /admin/{path*} (get at src/server.ts:13): suss couldn't read the path this route is registered with
    GET /admin/reports/today, from shop::src/calls.ts::loadReports
    GET /admin/users/all, from shop::src/calls.ts::loadUsers
  GET /{path*}/orders (get at src/orders.ts:7): the mount at src/server.ts:10 has a prefix suss couldn't read, so that prefix is missing from this route's path
    GET /api/orders, from shop::src/calls.ts::loadOrders
```

The JSON has the same groups under [`unchecked.unreadRoutes`](/reference/cli/check#unchecked).

A route such as `` app.get(`/v${settings.version}/orders`, h) `` keeps its path, `GET /v{version}/orders`. The version may be `1` or `1/beta`, so a call to `/v1/beta/orders` is listed under the route too, and a call to `/orders` is still reported.

#### What else serves requests

There's no catch-all route. The framework pack that read each route states what else in the framework serves requests, and the call doesn't fall under any of them. A service whose pack doesn't state any of this, such as one Hono serves, isn't checked.

Most `next.config` files pass their object through a library's function, as `export default withSentryConfig(config)` does. suss reads the object behind it and adds the paths that function is known to serve, such as Sentry's `tunnelRoute`. When the pack doesn't list the function, a call to a missing route is reported at low confidence with the function's name in the reason. The [Next.js pack](https://github.com/nimbuscloud-ai/suss/blob/main/packages/framework/nextjs/README.md#config-wrappers) lists the ones it knows.

A rewrite or a redirect may not apply to every request at its path. It can have conditions on the host, a header, a cookie or the query (`has` and `missing`). When only such a rule covers the call, the call is reported at low confidence. The reason says which rule may serve it, with its file and line:

```
the redirect `/:path*` at next.config.js:162 may serve this call: it asks for more than the path, such as a host or a header
```

The function in a Next.js `proxy.ts` or `middleware.ts` counts by what it does with a request:

- A function that refuses some requests and hands the others on never serves a missing route, so the call is reported.
- A function that rewrites requests or sends a success may serve the call, so the call isn't reported.
- When the function redirects some requests, or suss couldn't read all of it, the call is reported at low confidence.

Each pack states these:

| Pack | What else it reads as serving requests |
|---|---|
| Next.js | Pages and metadata files, the files under `public`, the rewrites and redirects `next.config` exports, and the paths `middleware.ts` or `proxy.ts` runs for when its function may serve a request, in TypeScript or JavaScript. |
| Express | `express.static`, the proxy libraries it lists, and the packages it lists that serve a path. |
| Fastify | `@fastify/static`, `@fastify/http-proxy`, and the plugins it lists that serve a path, such as `@fastify/swagger-ui`. |
| Rails | The files under `public`. An engine `mount` covers the path it puts the engine under. |
| FastAPI | The docs pages and the OpenAPI document the app serves, each `mount` under its path, a route added by `add_api_route` or `add_route`, middleware added by `add_middleware`, and an error handler added for the not-found error. |
| flask-restx | Flask's static folder, Flask's own routes and the blueprints the app registers, and the Swagger UI and `swagger.json` flask-restx serves. |

What a pack can't read covers part of the route table too. A call to that part is listed as not compared, under what suss couldn't read:

| Pack | What it can't read | What that covers |
|---|---|---|
| Next.js | A `next.config` whose object isn't in the project, that spreads an object or a list of rules suss can't follow, or that builds its rules in a loop | every path |
| Next.js | A `next.config` that sets `basePath`, `i18n`, `pageExtensions` or `exportPathMap` | every path |
| Next.js | A rewrite or a redirect whose `source` suss can't read, or reads in part, such as `` `/:locale(${locales.join("|")})/docs` `` | the part it read, or every path |
| Next.js | A route file suss didn't read a route from, such as a `pages/api` file whose default export is re-exported from a package | its own path, for every method |
| Next.js | A `.js` route file beside the others that the TypeScript program leaves out | its own path, for every method |
| Express | A mount of anything the pack can't follow | the mount's prefix |
| Express | A mount whose prefix doesn't read, such as `app.use(settings.basePath, orders)` | the end of each path on the router, or every path when suss can't read which router is mounted, or can't tell whether the value is a path |
| Express | A mount whose prefix reads only as a default the deployment may replace, such as `app.use(process.env.BASE_PATH ?? "", orders)` | every path |
| Express | A mount that starts with a package's value when suss can't find the package's types, such as `app.use(cors(), orders)` before `npm install`. suss takes the value to be middleware, and gives the router's routes low confidence. | every path |
| Fastify | A plugin of the project that suss can't follow, such as one from a folder whose name is in an environment variable, and a plugin of a package that registers routes, such as `@fastify/autoload` | the prefix of the `register` call |
| Rails | Any other declaration in `config/routes.rb` the pack doesn't read, and a line that may load more routes, such as `Dir[...].each { \|file\| instance_eval(File.read(file)) }` | the path of the `scope` around it |
| Rails | A route, or a `scope`, whose path doesn't read, such as `scope ENV.fetch("BASE_PATH") do`, and a file added to `config.paths["config/routes.rb"]` | every path |
| Rails | A route whose controller suss doesn't recognize, such as one built on `ActionController::Metal` | its own path |
| FastAPI, flask-restx | A decorated route on a router or a namespace whose prefix suss can't put together | the part of its path suss read |
| FastAPI, flask-restx | A route added by a call, such as `add_api_route`, on a router, a blueprint or a namespace whose prefix suss can't put together | every path |
| FastAPI, flask-restx | Middleware the library doesn't ship | every path |
| FastAPI, flask-restx | An `include_router` or `add_namespace` of something the route table doesn't read | its prefix |
| FastAPI, flask-restx | Middleware, a `before_request` hook or an error handler registered on the app by a decorator, when it responds with anything but an error status | every path |
