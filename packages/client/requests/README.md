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
| `requests.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | an HTTP client summary on the calling function for that method and URL path (evaluating f-strings, constants, and concatenations) |
| `requests.request(method, url)` | an HTTP client summary for `method` and `url` (positional or `method=` / `url=`) |
| `session = requests.Session()` or `with requests.Session() as s:` | the same verb and `.request(...)` calls on `Session` instances |
| `session.send(requests.Request("POST", url).prepare())` | an HTTP client summary at `.send(...)`, traced back to the `Request`'s method and URL |
| `if res.status_code == 404:`, `in (404, 410)`, `== requests.codes.not_found`, or `if not res.ok:` | which response statuses the caller handles (checked against what the server route returns) |
| `res.raise_for_status()` | a raise of `HTTPError` for a status of 400 or more, which an `except` around it can catch |
| `res.json()`, `res.text`, `res.content` | which response body fields the caller reads |
| `allow_redirects=False` (or `requests.head(url)`) | treats 3xx responses as returned to the caller instead of followed automatically |

## Options

This pack doesn't take any options.

## What it can't read

- `if not res:` isn't read as a test of the status. `if not res.ok:` is.
- `session.send(session.prepare_request(req))` and `session.send(req)` on a `Request` passed in as a parameter record an HTTP call without a method or path.
- When a URL comes from a function parameter and can't be resolved to a path, suss records the HTTP call without a path and doesn't pair it against routes. Module-level requests outside any function are skipped.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-requests.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
