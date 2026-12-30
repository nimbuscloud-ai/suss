# @suss/client-net-http

Client pack for Ruby's standard-library [Net::HTTP](https://docs.ruby-lang.org/en/master/Net/HTTP.html) client.

```sh
suss extract -f net-http
```

```ruby
class OrderClient
  def fetch(id)
    res = Net::HTTP.get_response(URI("https://api.example.com/orders/#{id}"))
    return nil if res.code.to_i == 404
    res.body
  end

  def create(payload)
    uri = URI("https://api.example.com/orders")
    http = Net::HTTP.new(uri.host, uri.port)
    http.request(Net::HTTP::Post.new(uri))
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `Net::HTTP.get(uri)`, `.get_response(...)`, `.get_print(...)`, `.post(...)`, `.post_form(...)`, `.put(...)`, `.patch(...)`, `.delete(...)`, `.head(...)`, `.options(...)` | an HTTP client summary on the calling method for that verb and URL path (evaluating `URI(...)`, `URI.parse(...)`, constants, and interpolations) |
| `Net::HTTP.get("api.example.com", "/orders", 8080)` (and `get_response`, `get_print`) | `GET /orders` at `api.example.com:8080` when the second argument is a path string rather than a headers hash |
| `http = Net::HTTP.new("api.example.com", 8080)` | verb calls and `http.request(...)` on a local or `@http` instance variable, resolved against that host and port (omitting default port 80) |
| `http.send_request("PATCH", "/orders/#{id}", data)` | an HTTP client summary using the first argument as the HTTP method |
| `http.request(Net::HTTP::Post.new(uri))` | an HTTP client summary from `Net::HTTP::Get`, `Post`, `Put`, `Patch`, `Delete`, `Head`, or `Options` (inline or assigned to a local variable) |
| `if res.code.to_i == 404`, `res.code == "404"`, `res.is_a?(Net::HTTPSuccess)` and the other response classes, or `res.body` | which response status codes and bodies the caller handles (treating non-2xx and 3xx responses as returned values rather than raised exceptions or followed redirects) |
| `res.value` | a raise unless the status is from 200 to 299, so what comes after it only runs for a success |

## Options

This pack doesn't take any options.

## What it can't read

- Connections yielded by `Net::HTTP.start(host, port) { |http| ... }` or passed into a method as a parameter aren't traced.
- The class `res.value` raises depends on the status. suss reads a `rescue` of one of them, such as `Net::HTTPClientException`, as one that may catch any status `res.value` raises for.
- Request body and header mutations (`request.body = payload`, `request["Authorization"] = token`) aren't read.
- When a URI is built in another method or from a parameter that can't be resolved to a path, suss records the HTTP call without a path and doesn't pair it against routes.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-net-http.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
