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
| `Faraday.get(url)`, `.post(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | a client unit on the enclosing method for that HTTP verb and URL path (evaluating string interpolations and constants, and stripping any host) |
| `conn = Faraday.new(url: "https://api.example.com/v1")` | calls on `conn` (in a local variable, instance variable, or helper method on the class) with RFC 3986 path resolution (`conn.post("orders")` targets `/v1/orders`, while `conn.post("/orders")` targets `/orders`) |
| `conn.run_request(:patch, url, body, headers)` | a client unit using the first argument as the HTTP method |
| `res.status`, `res.success?`, `res.body` | which statuses and body fields the caller checks (Faraday returns 3xx responses directly without following redirects by default) |

## Options

This pack doesn't take any options.

## What it can't read

- Connections passed into a class or method from outside (such as a method parameter) aren't traced back to `Faraday.new(...)`.
- Block configuration on a request (`conn.post("/orders") { |req| ... }`) records the method and path from the call arguments without reading headers, params, or URL changes inside the block.
- When a URL comes from a parameter and can't be resolved to a path, suss records the client with an unset path.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-faraday.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
