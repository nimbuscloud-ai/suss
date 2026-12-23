# @suss/client-httpx

Client pack for the Python [httpx](https://www.python-httpx.org/) HTTP library.

```sh
suss extract -f httpx
```

```python
import httpx

def fetch_order(order_id: str) -> dict | None:
    with httpx.Client(base_url="https://api.example.com/v1") as client:
        res = client.get(f"/orders/{order_id}")
        if res.status_code == 404:
            return None
        return res.json()
```

## What suss reads

| You write | suss records |
|---|---|
| `httpx.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | an HTTP client summary on the calling function for that method and URL path (evaluating f-strings and constants) |
| `httpx.request(method, url)` | an HTTP client summary for `method` and `url` (positional or `method=` / `url=`) |
| `httpx.Client(base_url=...)`, `httpx.AsyncClient(base_url=...)` | calls on assigned clients or `with` / `async with` blocks, joining relative paths onto `base_url`'s path |
| `if res.status_code == 404:`, `in (404, 410)`, `== httpx.codes.NOT_FOUND`, or `if res.is_error:` and the other `is_` members | which response statuses the caller handles (checked against what the server route returns) |
| `res.raise_for_status()` | a raise of `HTTPStatusError` for any status outside 200 to 299, redirects included, which an `except` around it can catch. httpx 0.20 and later raise on a redirect, and earlier versions don't |
| `res.json()`, `res.text`, `res.content` | which response body fields the caller reads |
| `follow_redirects=True` | marks 3xx redirects as followed instead of returned to the caller (httpx 0.20 and later return 3xx responses by default) |

## Options

This pack doesn't take any options.

## What it can't read

- When a URL comes from a function parameter and can't be resolved to a path, suss records the HTTP call without a path and doesn't pair it against routes.
- Calls made at module level outside any function are skipped.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-httpx.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
