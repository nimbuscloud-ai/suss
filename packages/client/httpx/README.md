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
| `httpx.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | a client unit on the enclosing function for that HTTP method and URL path (positional or `url=`, evaluating f-strings and constants) |
| `httpx.request(method, url)` | a client unit for `method` and `url` (positional or `method=` / `url=`) |
| `httpx.Client(base_url=...)`, `httpx.AsyncClient(base_url=...)` | calls on assigned clients or `with` / `async with` context managers, appending relative paths after `base_url`'s path whether or not the call path starts with `/` |
| `res.status_code`, `res.is_success`, `res.json()`, `res.text`, `res.content` | which statuses and body fields the caller checks (httpx returns 3xx responses to the caller unless `follow_redirects=True` is set) |

## Options

This pack doesn't take any options.

## What it can't read

- `res.raise_for_status()` isn't modeled yet as handling non-2xx statuses. Explicit checks on `res.status_code` or `res.is_success` are read.
- When a URL comes from a function parameter and can't be resolved to a path, suss records the client with an unset path.
- Calls made at module level outside any function are skipped.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-httpx.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
