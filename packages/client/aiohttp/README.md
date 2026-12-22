# @suss/client-aiohttp

Client pack for the Python [aiohttp](https://docs.aiohttp.org/) HTTP client library.

```sh
suss extract -f aiohttp
```

```python
import aiohttp

async def fetch_order(order_id: str) -> dict:
    async with aiohttp.ClientSession(
        base_url="https://api.example.com/v1/"
    ) as session:
        async with session.get(f"orders/{order_id}") as res:
            return await res.json()
```

## What suss reads

| You write | suss records |
|---|---|
| `session.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | an HTTP client summary on the calling function for that verb and URL path (positional or `url=`, evaluating f-strings, constants, and concatenations) |
| `session.request(method, url)` | an HTTP client summary for `method` and `url` (positional or `method=` / `url=`) |
| `aiohttp.ClientSession(base_url="https://api.example.com/v1/")` | joins relative paths (`"orders"` becomes `/v1/orders`, while `"/orders"` replaces `/v1/`) on sessions opened with `async with`, stored on `self.session`, or passed in by a caller in the run |
| `if res.status == 404:` | records status-code branches on the client summary so `suss check` compares them against the server's statuses |
| `allow_redirects=False` (or `session.head(url)` without `allow_redirects=True`) | treats 3xx responses as returned to the caller instead of followed automatically |

## Options

This pack doesn't take any options.

## What it can't read

- `res.raise_for_status()` and response body field reads from `await res.json()` aren't modeled yet on the client summary.
- A `base_url` whose path lacks a trailing `/` (such as `"https://api.example.com/v1"`) is ignored, leaving relative calls with only their own path.
- When a `ClientSession` arrives as a function parameter and the function isn't called with one anywhere in the run, suss skips the call. When a URL comes from an unresolved parameter, suss records the HTTP call without a path and doesn't pair it against routes.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-aiohttp.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
