# @suss/client-requests

Client pack for [requests](https://requests.readthedocs.io/), the HTTP library most Python services use to call other services, read by the Python adapter.

## What this package is

`@suss/client-requests` exports a `PythonPack` that declares the calls requests offers for making a request. A function that makes one of those calls is a client of the route in its URL:

```python
import requests

def fetch_order(order_id: str) -> dict:
    response = requests.get(f"{ORDERS_BASE}/orders/{order_id}", timeout=5)
    response.raise_for_status()
    return response.json()
```

`fetch_order` comes back as a client of `GET /orders/{order_id}`. It pairs with whatever serves that route in the same run. That can be a FastAPI route in this project, a handler in another repository whose summaries are in the same folder, or an OpenAPI document read with `suss contract`.

- **The seven verb functions**: `get`, `post`, `put`, `patch`, `delete`, `head` and `options`. The function name gives the method, and the URL comes first or as `url=`. `head` hands a 3xx back to the caller unless the call passes `allow_redirects=True`, and every other call follows the redirect unless it passes `allow_redirects=False`, which is what requests does.
- **`requests.request("PATCH", url)`**: the method is the first argument and the URL the second, and either can be written as `method=` and `url=`.
- **A session**: `session = requests.Session()` accepts the same calls, and a call on it is read the same way.
- **A request built first and sent later**: `session.send(requests.Request("POST", url).prepare())` is read where `send` is called, since that call returns the response. `Request` takes the method and the URL the way `request` does, and the request can be kept in a variable before it is sent. A session that sends a request built somewhere suss didn't read, such as one the function was passed, makes the function a client with no method or path.
- **The URL**: read through the same value evaluator a route's path goes through, so an f-string, a name defined elsewhere in the project, and a concatenation all resolve to the path they produce. A URL with a host is reported by its path alone, since a route does not declare a host.
- **What the caller does with the response**: the pack declares `status_code`, `ok` and the body members, and the caller's own tests on them become the paths of its summary. A caller that writes `if response.status_code == 404` handles a 404, and `suss check` reports it when the route on the other side never sends one.

## Where it stops

- **A URL that cannot be settled**, as in `requests.get(target)` where `target` is a parameter, makes the function a client with no path, so the pack never guesses. A binding with no path pairs with nothing. A path made only of holes, as in `f"{base}{path}"`, counts as no path, unless suss read the host.
- **A call at module level** has no function to belong to and is ignored.
- **A request a session prepares**, as in `session.send(session.prepare_request(req))`, comes out with no method or path, because `prepare_request` takes the request as an argument where `prepare()` is called on it.
- **`raise_for_status()` is not read.** A caller that writes it only handles a 2xx, and the summary does not record that yet. A test the caller writes itself, such as `if response.status_code == 404`, is read.
- **`httpx` and `aiohttp`** are separate libraries with their own packs.

## Usage

```sh
suss extract --dir src -f fastapi -f requests
```

## Where it fits in suss

The pack declares its calls with `@suss/recognize`'s `httpRequests`, and depends on `@suss/adapter-python` for the `PythonPack` type. It has no analysis of its own. Every call it lists belongs to requests, and the adapter's client walk hands each call in a function body to the declaration.

## License

Apache-2.0
