---
title: HTTP requests
description: Declare outbound HTTP client calls with httpRequests, verbs, baseUrl and response semantics across TypeScript, Python, Ruby and Go.
---

# HTTP requests

Use `httpRequests` for an HTTP client library. Unlike a storage pack that attaches effects to existing units, a client pack makes every function that calls the library a `client` unit bound to the HTTP method and path the call sends.

`requestRecognizersOf([chain])` compiles `httpRequests` chains for packs that build their pack object by hand. `pack()` also accepts `httpRequests` chains directly.

## Core links

An `httpRequests` chain combines four links:

- `.methods(table)` maps method names to the HTTP verb and where the URL and options are. `verbs({ get: "GET", post: "POST" }, urlPick)` builds the standard verb entries in one call.
- `.calls(meaning)` describes calling the client directly, as in `fetch(url)` or `api({ method: "POST", url: "/invoices" })`.
- `.baseUrl(pick)` reads a base URL from the call that constructed the client, such as `axios.create({ baseURL })` or `Faraday.new(url: ...)`, and joins each request's path onto it.
- `.response(spec)` tells the adapter which members on the returned response represent the status code, success flag, body and headers, and how the library handles non-2xx responses and redirects.

### Base URL joining

Different libraries combine a base URL and a request path differently. `.baseUrl(...)` lets you declare the exact rule:

| Option | Behavior |
|---|---|
| `joins: "appended"` | Joins the path onto the base with a single slash and normalizes dot segments |
| `joins: "resolved"` | Resolves the path like a browser link, where a leading `/` replaces the base path |
| `joins: "asWritten"` | Sends the path verbatim to the base host |
| `trailingSlash: "required"` | Rejects a base path without a trailing `/` (used by aiohttp) |
| `trailingSlash: "added"` | Appends a trailing `/` to the base path before joining (used by httpx) |
| `schemeRelative: "path"` | Treats a `//...` URL as a path under the base host (used by Faraday) |
| `reads: "host"` | Reads a host and `port` separately instead of a full URL (used by Net::HTTP) |

### A request a later call sends

Some libraries build a request in one call and send it in another, as `client.post(url).json(&order).send()` or `session.send(requests.Request("POST", url).prepare())` do. Three fields on a method's entry describe that:

| Field | What it says |
|---|---|
| `sentBy: { chained: "send" }` | The request is sent by a later call made on it, possibly after other calls chained in between |
| `sentBy: { passedTo: "send", at: 0 }` | The request is sent by a call that is passed it as the argument at `at` |
| `parts: { json: "body", header: "headers" }` | Which calls set the body, the query, the headers or the auth, before the request call or after it |
| `body: { at: 2 }` | Where the request call takes its body as an argument |

suss reads the request where the later call sends it, since that call returns the response. A request kept in a variable before it's sent, as in `req = client.post(url)` and then `req.send()`, is read the same way. `verbs(table, url, { sentBy, parts })` gives every verb in the table the same fields.

A function that builds a request and never sends it isn't a client. A function that sends a request suss didn't see built, such as one it was passed, is a client with no method or path.

A body the program encodes first, as `JSON.stringify(order)`, `json.dumps(order)` or `order.to_json`, is read as the value that went into the encoder.

### Response semantics

`.response(...)` lets suss read status guards and body field accesses on the client side:

| Field | What it describes |
|---|---|
| `statusCode` | Property names that give the numeric status, such as `["status"]` or `["status_code"]` |
| `success` | Property or method names that report 2xx success, such as `["ok"]` or `["success?"]` |
| `statusRanges` | Property names that say the status is in a range, with both ends, such as `{ is_error: [400, 599] }`. Python only |
| `raisesOnFailure` | The method that raises unless the status is in a range, such as `{ method: "raise_for_status", passes: [100, 399], raises: "requests.exceptions.HTTPError" }`. Python, Ruby and Rust read it |
| `body` | Property or method names that return the response body, such as `["data"]` or `["json", "text"]` |
| `headers` | Property names that give response headers |
| `failureDelivery` | `"response"` when non-2xx comes back as a response object, `"exception"` when it rejects or throws |
| `redirectDelivery` | `"followed"` when the client follows 3xx by default, `"response"` when it returns 3xx to the caller |
| `redirectOption` | Option name and values that turn off redirect following for one call |
| `plainObject` | `true` when the response is a plain object that survives `{ ...res, data: ... }` copies |

## TypeScript: axios

The axios pack matches both the default import and instances returned by `axios.create(...)`. It declares verb methods, direct `api(config)` calls, `baseURL` joining and `failureDelivery: "exception"`:

```ts
import {
  anyOf,
  httpRequests,
  imported,
  requestRecognizersOf,
  returnedBy,
  verbs,
} from "@suss/recognize";

const AXIOS = imported({ from: ["axios"], named: ["default"] });

const AXIOS_CLIENT = httpRequests({
  client: anyOf(AXIOS, returnedBy("create", AXIOS)),
})
  .methods({
    ...verbs({ get: "GET", delete: "DELETE" }, { at: 0 }, { options: { at: 1 } }),
    ...verbs({ post: "POST", put: "PUT", patch: "PATCH" }, { at: 0 }, { options: { at: 2 } }),
  })
  .calls({
    sends: { from: { at: 0, property: ["method"] }, default: "GET" },
    url: { at: 0, property: ["url"] },
  })
  .baseUrl({ at: 0, property: ["baseURL"], joins: "appended" })
  .response({
    statusCode: ["status"],
    body: ["data"],
    headers: ["headers"],
    failureDelivery: "exception",
    redirectDelivery: "followed",
    redirectOption: { name: "maxRedirects", handsBack: [0] },
    plainObject: true,
  })
  .example('axios.get("/invoices/42")');
```

<!-- suss:example -->

Client module `src/billingClient.ts`:

<!-- suss:file src/billingClient.ts -->

```ts
import axios from "axios";

const api = axios.create({ baseURL: "https://billing.internal/v1" });

export async function fetchInvoice(id: string) {
  const res = await api.get(`/invoices/${id}`);
  return res.data;
}
```

Extract and inspect:

```bash
suss extract --dir src -f axios -o summaries.json
suss inspect summaries.json
```

```
billingClient.ts
└─ GET /v1/invoices/{id}  (axios client | line 5)
       -> return
         + api.get

1 summary.
```

The base URL's `/v1` prefix joined onto `/invoices/${id}`, producing `GET /v1/invoices/{id}`.

## Python: requests

In Python, calls can pass arguments by position or by keyword (`requests.get(url=...)`). Every selector can include a `keyword` alongside `at`. The `requests` pack matches both module functions (`requests.get`, `from requests import get`) and `requests.Session()` instances:

```ts
import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  verbs,
} from "@suss/recognize";

const URL_FIRST = { at: 0, keyword: "url" };

const REQUESTS = httpRequests({
  client: anyOf(
    imported({ from: ["requests"], named: ["*", "get", "post", "put", "patch", "delete", "head", "options", "request", "Request"] }),
    constructedFrom({ from: ["requests"], named: ["Session"] }),
  ),
})
  .methods({
    ...verbs(
      { get: "GET", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE", options: "OPTIONS" },
      URL_FIRST,
    ),
    head: { sends: "HEAD", url: URL_FIRST, redirects: "response" },
    request: {
      sends: { from: { at: 0, keyword: "method" } },
      url: { at: 1, keyword: "url" },
    },
    Request: {
      sends: { from: { at: 0, keyword: "method" } },
      url: { at: 1, keyword: "url" },
      sentBy: { passedTo: "send", at: 0 },
    },
  })
  .response({
    statusCode: ["status_code"],
    success: ["ok"],
    body: ["json", "text", "content"],
    failureDelivery: "response",
    redirectDelivery: "followed",
    redirectOption: { name: "allow_redirects", handsBack: [false] },
  })
  .example('requests.get("https://billing.internal/v1/invoices")');
```

Notice `request` sets `sends: { from: { at: 0, keyword: "method" } }`, reading the HTTP verb from the first argument instead of fixing it per method name. `Request` reads its method and URL the same way, and `sentBy` says a session's `send` sends it, so `session.send(requests.Request("POST", url).prepare())` is read at `send`.

<!-- suss:example -->

Python module `py/billing.py`:

<!-- suss:file py/billing.py -->

```python
import requests


def fetch_invoice(invoice_id: str):
    resp = requests.get(f"https://billing.internal/v1/invoices/{invoice_id}")
    if resp.status_code == 404:
        return None
    return resp.json()
```

Extract and inspect:

```bash
suss extract --lang python --dir py -f requests -o summaries.json
suss inspect summaries.json
```

```
billing.py
└─ GET /v1/invoices/{invoice_id}  (requests client | line 4)
       if  resp().status_code === 404
         -> return
           + requests.get
       else
         -> return
           + requests.get
           + resp.json

1 summary.
```

## Ruby: Faraday

In Ruby, `Faraday.new(url: "https://billing.internal/v1")` takes the base URL as a keyword argument or positional argument, and resolves relative paths with `joins: "resolved"` and `schemeRelative: "path"`. The response exposes `status`, `success?` and `body`:

```ts
import {
  anyOf,
  constructedFrom,
  httpRequests,
  imported,
  requestRecognizersOf,
  verbs,
} from "@suss/recognize";

const FARADAY = httpRequests({
  client: anyOf(
    imported({ from: ["Faraday"], named: ["*"] }),
    constructedFrom({ from: ["Faraday"], named: ["Faraday"] }),
  ),
})
  .methods({
    ...verbs(
      { get: "GET", post: "POST", put: "PUT", patch: "PATCH", delete: "DELETE", head: "HEAD", options: "OPTIONS" },
      { at: 0 },
      { leavesArgumentsAlone: true },
    ),
    run_request: {
      sends: { from: { at: 0 } },
      url: { at: 1 },
      leavesArgumentsAlone: true,
    },
  })
  .baseUrl({ keyword: "url", at: 0, joins: "resolved", schemeRelative: "path" })
  .response({
    statusCode: ["status"],
    success: ["success?"],
    body: ["body"],
    failureDelivery: "response",
    redirectDelivery: "response",
  })
  .example('Faraday.new(url: "https://billing.internal/v1").get("invoices")');
```

<!-- suss:example -->

Ruby file `rb/billing.rb`:

<!-- suss:file rb/billing.rb -->

```ruby
require "faraday"

def fetch_invoice(id)
  conn = Faraday.new(url: "https://billing.internal/v1")
  resp = conn.get("invoices/#{id}")
  return nil unless resp.success?

  resp.body
end
```

Extract and inspect:

```bash
suss extract --lang ruby --dir rb -f faraday -o summaries.json
suss inspect summaries.json
```

```
billing.rb
└─ GET /v1/invoices/{id}  (faraday client | line 3)
       if  resp().success?
         -> return
           + Faraday.new
           + conn.get
       else
         -> return
           + Faraday.new
           + conn.get

1 summary.
```

Because `Faraday.new` sets `/v1` as the base URL and `conn.get("invoices/#{id}")` doesn't start with `/`, Faraday resolves it to `/v1/invoices/{id}`.
