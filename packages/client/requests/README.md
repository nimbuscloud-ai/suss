# @suss/client-requests

Client pack for the Python [requests](https://requests.readthedocs.io/) HTTP library.

```sh
suss extract -f requests
```

```python
import requests

def fetch_order(order_id: str) -> dict | None:
    res = requests.get(f"https://api.example.com/orders/{order_id}", timeout=5)
    if res.status_code == 404:
        return None
    return res.json()
```

## What suss reads

| You write | suss records |
|---|---|
| `requests.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | a client unit on the enclosing function for that HTTP method and URL path (positional or `url=`, evaluating f-strings, constants, and concatenations, and stripping any host) |
| `requests.request(method, url)` | a client unit for `method` and `url` (positional or `method=` / `url=`) |
| `session = requests.Session()` or `with requests.Session() as s:` | the same verb and `.request(...)` calls on `Session` instances |
| `session.send(requests.Request("POST", url).prepare())` | a client unit at `.send(...)`, tracing the prepared `Request` back to its method and URL |
| `res.status_code`, `res.ok`, `res.json()`, `res.text`, `res.content` | which statuses and body fields the caller checks (`head` returns 3xx responses unless `allow_redirects=True`; all other calls follow redirects unless `allow_redirects=False`) |

## Options

This pack doesn't take any options.

## What it can't read

- `res.raise_for_status()` isn't modeled yet as handling non-2xx statuses. Explicit checks such as `if res.status_code == 404:` or `if not res.ok:` are read.
- `session.send(session.prepare_request(req))` and `session.send(req)` on a `Request` passed in as a parameter record a client with an unset method and path.
- When a URL comes from a function parameter and can't be resolved to a path, suss records the client with an unset path rather than pairing it with the wrong route. Module-level requests outside any function are skipped.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-requests.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
