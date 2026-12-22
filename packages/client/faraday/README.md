# @suss/client-faraday

Client pack for the Ruby [Faraday](https://lostisland.github.io/faraday/) HTTP library.

```sh
suss extract -f faraday
```

```ruby
class OrderClient
  def fetch(id)
    res = Faraday.get("https://api.example.com/orders/#{id}")
    return nil if res.status == 404
    res.body
  end

  def create(payload)
    conn = Faraday.new(url: "https://api.example.com/v1")
    conn.post("orders", payload)
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `Faraday.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | an HTTP client summary on the calling method for that verb and URL path (evaluating string interpolations and constants) |
| `conn = Faraday.new(url: "https://api.example.com/v1")` | resolves calls on `conn` (local, `@conn`, or class helper method): `conn.post("orders")` becomes `POST /v1/orders`, while `conn.post("/orders")` becomes `POST /orders` |
| `conn.run_request(:patch, url, body, headers)` | an HTTP client summary using the first argument as the HTTP method |
| `if res.status == 404`, `[404, 410].include?(res.status)`, `when 200..299`, or `if res.success?` | which response statuses the caller handles (Faraday also returns 3xx responses directly without following redirects) |
| `res.body` | reads of the response body on the caller |

## Options

This pack doesn't take any options.

## What it can't read

- Connections passed into a class or method from outside (such as a method parameter) aren't traced back to `Faraday.new(...)`.
- Block configuration on a request (`conn.post("/orders") { |req| ... }`) records the method and path from the call arguments without reading headers, params, or URL changes inside the block.
- The `:raise_error` middleware isn't read, so a caller that relies on it to raise on a 404 is reported as not handling one.
- When a URL comes from a parameter and can't be resolved to a path, suss records the HTTP call without a path and doesn't pair it against routes.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-faraday.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
