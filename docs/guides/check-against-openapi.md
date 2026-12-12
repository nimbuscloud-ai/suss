---
title: Check against OpenAPI
description: Read an OpenAPI 3.x document into summaries and compare it against the client that calls the API, the handler that serves it, or both at once.
---

# Check against OpenAPI

Compare an OpenAPI 3.x document against the code on either side of it. `suss contract` reads the document and writes summaries in the same format `extract` writes from source, and `check` compares the two.

```bash
npx @suss/cli contract --from openapi openapi.yaml -o summaries/contract.json
npx @suss/cli check --dir summaries/
```

Everything ships inside `@suss/cli`. `npm install --save-dev @suss/cli` is the only install.

There are two directions, and they catch different things:

| You | The document | What suss catches |
|---|---|---|
| [Call the API](#the-consumer-side) | is the provider. | A status it declares that your client never branches on. Your client will meet that status in production. |
| [Serve the API](#the-provider-side) | says what you promised your clients. | A status your handler produces that the document leaves out. A client written against the document won't handle it. |

<!-- suss:example -->

Every example below runs against one small project, which has a document, a client that calls it and a handler that serves it.

`openapi.yaml`, the document:

```yaml
openapi: 3.0.3
info:
  title: Accounts
  version: "1.0.0"
paths:
  /users/{id}:
    get:
      operationId: getUser
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
      responses:
        "200":
          description: The user
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
                  name: { type: string }
                  email: { type: string }
        "404":
          description: No such user
          content:
            application/json:
              schema:
                type: object
                properties:
                  error: { type: string }
        "429":
          description: Too many requests
          content:
            application/json:
              schema:
                type: object
                properties:
                  error: { type: string }
                  retryAfter: { type: integer }
```

## The consumer side

`src/loadUser.ts`, a client that handles only the 404:

```ts
export async function loadUser(id: string) {
  const res = await fetch(`https://accounts.example.com/users/${id}`);

  if (res.status === 404) {
    return null;
  }

  const body = (await res.json()) as { id: string; email: string };
  return body.email;
}
```

Read both sides into one folder. The document becomes one summary per operation, with the declared parameters as inputs and one transition per declared status:

```bash
suss contract --from openapi openapi.yaml -o consumer/contract.json
suss inspect consumer/contract.json
```

```
openapi:openapi.yaml
└─ GET /users/{id}  (openapi handler | line 7)
     Contract: 200, 404, 429
       -> 200 { id, name, email }
       -> 404 { error }
       -> 429 { error, retryAfter }

1 summary.
```

You can pass a URL in place of the file path, which helps when the vendor publishes the document on GitHub or on a docs site: `suss contract --from openapi https://example.com/openapi/spec3.yaml -o summaries/vendor.json`.

Now read the client and compare:

```bash
suss extract --dir . -f fetch -o consumer/client.json
suss check --dir consumer/ --all
```

`--all` writes out every pair and every finding, instead of only counting the quiet ones. There's one pair here, the document against the client, and two things are wrong with it:

<!-- suss:excerpt -->

```
────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 429 but no consumer branch handles it
  provider: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  consumer: src/loadUser.ts::loadUser (src/loadUser.ts:1)
  boundary: openapi (http) GET /users/{id}
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /users/{id}"
      provider: { transitionId: "getUser:response:429:stub" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] consumerContractViolation
  Contract declares response 429 but consumer does not handle it
  provider: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  consumer: src/loadUser.ts::loadUser (src/loadUser.ts:1)
  boundary: openapi (http) GET /users/{id}
────────────────────────────────────────────────────────────
2 findings: 0 error, 2 warning, 0 info
```

The client falls through to `res.json()` on a 429 and reads `body.email` off a rate-limit payload that has no `email` in it.

Add the branch, or accept the finding with a `.sussignore` rule when the path is unreachable for your use of the API.

When the vendor publishes a new version of the document, re-run this to see what your client stopped covering.

The axios and Apollo packs work the same way: `-f axios` recognizes both `axios.get(...)` and a factory-bound `const api = axios.create({ baseURL }); api.get(...)`, and `-f apollo-client` reads the hooks and `client.query`.

## The provider side

`src/server.ts`, the handler that serves it:

```ts
import express from "express";

declare const db: {
  findById(id: string): Promise<{
    id: string;
    name: string;
    email: string;
    deletedAt: string | null;
  } | null>;
};

const app = express();

app.get("/users/:id", async (req, res) => {
  const user = await db.findById(req.params.id);

  if (!user) {
    res.status(404).json({ error: "not found" });
    return;
  }

  if (user.deletedAt) {
    res.status(410).json({ error: "gone" });
    return;
  }

  res.status(200).json({ id: user.id, name: user.name });
});

export default app;
```

Run the same two commands, pointed at the handler instead of the client:

```bash
suss extract --dir . -f express -o provider/backend.json
suss contract --from openapi openapi.yaml -o provider/contract.json
suss check --dir provider/
```

```
Compared 1 boundary.

────────────────────────────────────────────────────────────
[ERROR] providerContractViolation
  Handler produces status 410 which the openapi document does not declare
  provider: src/server.ts::get (src/server.ts:14)
  consumer: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  boundary: express (http) GET /users/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: providerContractViolation
      boundary: "GET /users/{id}"
      provider: { transitionId: "get:response:410:3b915da" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] providerContractViolation
  The openapi document declares response 429, and the handler has no path that produces it
  provider: src/server.ts::get (src/server.ts:14)
  consumer: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  boundary: express (http) GET /users/:id
────────────────────────────────────────────────────────────
2 findings: 1 error, 1 warning, 0 info

suss met a call it could not follow in one unit, of 2, so that one is described in part. `suss inspect` says which calls.

If a finding here is wrong, report it. Nothing is posted until you submit the form: https://github.com/nimbuscloud-ai/suss/issues/new?template=wrong_finding.yml&title=Wrong+finding%3A+&version=0.41.0&node=22&os=macOS
```

A status the handler produces that the document leaves out is an error, because a client written against the document has no branch for it.

The other direction is a warning: the document declares a 429 that the handler never produces. suss keeps that one at warning because documents routinely declare a 401 that middleware sends.

## Both sides in one run

Put all three summaries in one folder and suss compares every pair: the handler against the client, the handler against the document, and the document against the client.

```bash
suss extract --dir . -f express -f fetch -o summaries/code.json
suss contract --from openapi openapi.yaml -o summaries/contract.json
suss check --dir summaries/
```

```
Compared 1 boundary.

────────────────────────────────────────────────────────────
[ERROR] misreadProviderResponse
  The consumer's fall-through path reads "email", but the 200 body the provider sends does not include it, and neither does any other response.
  provider: src/server.ts::get (src/server.ts:14)
  consumer: src/loadUser.ts::loadUser (src/loadUser.ts:1)
  boundary: express (http) GET /users/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: misreadProviderResponse
      boundary: "GET /users/{id}"
      provider: { transitionId: "get:response:200:f4e97bb" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[ERROR] providerContractViolation
  Handler produces status 410 which the openapi document does not declare
  provider: src/server.ts::get (src/server.ts:14)
  consumer: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  boundary: express (http) GET /users/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: providerContractViolation
      boundary: "GET /users/{id}"
      provider: { transitionId: "get:response:410:3b915da" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 410 but no consumer branch handles it
  provider: src/server.ts::get (src/server.ts:14)
  consumer: src/loadUser.ts::loadUser (src/loadUser.ts:1)
  boundary: express (http) GET /users/:id
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /users/{id}"
      provider: { transitionId: "get:response:410:3b915da" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] unhandledProviderCase
  Provider produces status 429 but no consumer branch handles it
  provider: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  consumer: src/loadUser.ts::loadUser (src/loadUser.ts:1)
  boundary: openapi (http) GET /users/{id}
  to silence this one, add to the rules in .sussignore.yml:
    - kind: unhandledProviderCase
      boundary: "GET /users/{id}"
      provider: { transitionId: "getUser:response:429:stub" }
      reason: TODO say why you accept this
────────────────────────────────────────────────────────────
[WARNING] consumerContractViolation
  Contract declares response 429 but consumer does not handle it
  provider: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  consumer: src/loadUser.ts::loadUser (src/loadUser.ts:1)
  boundary: openapi (http) GET /users/{id}
────────────────────────────────────────────────────────────
[WARNING] providerContractViolation
  The openapi document declares response 429, and the handler has no path that produces it
  provider: src/server.ts::get (src/server.ts:14)
  consumer: openapi:openapi.yaml::getUser (openapi:openapi.yaml:7)
  boundary: express (http) GET /users/:id
────────────────────────────────────────────────────────────
6 findings: 2 error, 4 warning, 0 info

suss met a call it could not follow in one unit, of 3, so that one is described in part. `suss inspect` says which calls.

If a finding here is wrong, report it. Nothing is posted until you submit the form: https://github.com/nimbuscloud-ai/suss/issues/new?template=wrong_finding.yml&title=Wrong+finding%3A+&version=0.41.0&node=22&os=macOS
```

Three pairs produced six findings. Each of the two runs above found two, and the other two come from the pair neither of them had, the handler against the client:

- suss now reports the 410 twice, once because the document doesn't declare it and once because the client has no branch for it.
- The handler's 200 body leaves out the `email` the document promises, and the client reads `email` off it. `loadUser` returns undefined for every user it finds. Neither side read against the document alone shows that.

When several sources agree on one boundary, the `also from:` line on a finding tells you where each side came from.

The handler and the client don't share a type here. The client is a `fetch` call site in a browser bundle, the handler is Express in Node, and neither imports anything from the other.

suss reads both into the same format and pairs them on `(method, path)`. That's how the 410 shows up against the client as well as against the document.

## Nullable fields

Each version of OpenAPI has its own way to say a value may be null, and suss reads all three:

| Version | How a document allows null |
|---|---|
| 3.1 | `type: [string, "null"]`, or `anyOf` with `{ type: "null" }` |
| 3.0 | `nullable: true` beside a `type`, or beside an `allOf`, `oneOf` or `anyOf` |
| 2.0 | the vendor key `x-nullable: true`, which go-swagger and NSwag write |

A 3.0 document can't say it at a bare `$ref`, because 3.0 ignores every key written beside one. Generators write a bare `$ref` for an optional field anyway. A pydantic `courier: CourierRead | None = None` comes out like this:

```yaml
courier:
  $ref: "#/components/schemas/CourierRead"
```

suss treats null at that field as unstated. The document doesn't say the value may be null, and it doesn't say it never is. A handler that returns null for `courier` doesn't get a finding, and one that returns a string there still does.

A client that reads `courier.name` is checked against the fields of `CourierRead`. When the document explicitly allows null there, reading `courier.name` without a null check also gets a low-confidence misread error. Swagger 2.0 has no `nullable` keyword, and suss treats every 2.0 schema the same way unless `x-nullable` is written beside it.

Two places look similar and still say "never null". A bare `$ref` in a 3.1 document is one, since 3.1 could have written `anyOf` with a null type there. A 3.0 property written with a `type` and without `nullable` is the other, even when it's left out of `required`, since `nullable: true` was available. A handler that returns null at either still gets a finding.

`suss inspect` prints an unstated null as `null (unstated)`. A 200 body read from a bare `$ref` shows as `{ id, courier } | null (unstated)`.

## Troubleshooting

OpenAPI writes path parameters as `{id}`, Express writes them as `:id`, and a client writes a template literal. All three normalize to the same key. `GET /users/:id`, `GET /users/{id}` and ``fetch(`/users/${id}`)`` all pair.

When two sides you expect to pair don't, look at what each side claims:

```bash
suss inspect --dir summaries/
```

The usual causes, in order:

1. [A base URL in front of the path](#a-base-url-in-front-of-the-path)
2. [A path passed as a parameter](#a-path-passed-as-a-parameter)
3. [Encoded segments](#encoded-segments), rarely

### A base URL in front of the path

The document's `servers[0].url` (or a Swagger 2.0 `basePath`) goes in front of every route it declares, and a `baseURL` on an axios instance goes in front of every path the client writes. So `axios.create({ baseURL: "/v1" })` plus `api.get("/users/1")` pairs with a document serving `/users/{id}` under `/v1`.

An absolute base keeps only its path, and a base of `/` leaves the path as it is.

When suss can't read the base, because it's computed at run time from something like `process.env.API_URL`, the path stays bare. That's where the two sides can still disagree.

### A path passed as a parameter

In `axios.get(url)`, where `url` is an argument, suss reads the paths the function's callers pass. A wrapper called with ``getJson(`/users/${id}`)`` sends `GET /users/{id}`.

When the run doesn't include a caller that passes one, the client has no path. `inspect` shows it as `GET ?`, and it stays unpaired.

### Encoded segments

`/search/{q}` against ``axios.get(`/search/${encodeURIComponent(q)}`)`` parses the same on both sides. This one is rarely the problem.

## A slice of a large document

<!-- suss:unchecked the vendor document it filters is not one this repository checks in -->

Your client may use only a handful of a vendor's operations. Run the whole pair anyway. Provider summaries without a matching client land in `unmatched.providers`. They don't fail the build, and you don't have to tune anything.

To be strict about what is in use, filter the summaries before checking:

```bash
node --input-type=module -e '
import { readSummaryFile, writeSummaryFile } from "@suss/behavioral-ir/files";
const kept = readSummaryFile("summaries/vendor.json").filter((s) =>
  /^\/v1\/(charges|refunds)/.test(s.identity.boundaryBinding?.semantics.path ?? ""));
writeSummaryFile("summaries/vendor-subset.json", kept);
'
npx @suss/cli check summaries/vendor-subset.json summaries/client.json
```

The filtering happens before the check. Every check flag still applies.

Filter with `@suss/behavioral-ir` rather than `jq`. A summaries file writes a value it repeats once and refers back to it after. A subset cut with `jq` can keep a reference whose value was in a summary it dropped, and `check` then refuses the file. [Summary format](/reference/summary-format#values-written-once) describes the references.

## Contract tests

A contract test, such as Pact or dredd, sends requests and inspects the responses at run time. It's authoritative about the traffic it generates, and it needs your code running.

suss reads the source instead and asks a coverage question: does every declared status have a branch, does every declared field get read, and does every field the code reads get declared?

Run both if you can. They answer different questions, and the static one runs on a pull request in seconds.
