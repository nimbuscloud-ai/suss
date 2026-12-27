# @suss/client-reqwest

Client pack for the requests a Rust program sends with [reqwest](https://docs.rs/reqwest), read by the Rust adapter.

```rust
pub async fn fetch(&self, id: Uuid) -> Result<Option<Order>, reqwest::Error> {
    let resp = self.http.get(format!("https://shop.example.com/orders/{id}")).send().await?;
    if resp.status() == StatusCode::NOT_FOUND {
        return Ok(None);
    }
    Ok(Some(resp.error_for_status()?.json().await?))
}
```

This is a client of `GET /orders/{id}`. It handles a 404 on a path of its own, fails for every other 4xx and 5xx, and reads the fields of `Order` from the body.

## Requests

| Call | Method | URL |
|---|---|---|
| `client.get(url)`, and `post`, `put`, `patch`, `delete` and `head` | the call's name | first argument |
| `client.request(Method::PUT, url)` | first argument | second argument |
| `reqwest::get(url)` | GET | first argument |

A client is anything built with `reqwest::Client::new()` or a `ClientBuilder`, or declared as a `reqwest::Client`, such as a parameter or a struct field. `reqwest::blocking` and the `ClientWithMiddleware` of reqwest-middleware have the same calls.

The request is read at the `send()` that sends it. The calls in between say what goes along:

| Call | What it sets |
|---|---|
| `json`, `form`, `body`, `multipart` | the body |
| `query` | the query |
| `header`, `headers` | headers |
| `bearer_auth`, `basic_auth` | the `Authorization` header |

A request that the function builds and never sends isn't a client of anything.

## Responses

| Code | What suss reads |
|---|---|
| `resp.status() == StatusCode::NOT_FOUND`, a `match` on the status | a path for that status |
| `resp.status().is_success()` and the other `is_` methods | a path for the range |
| `resp.error_for_status()?` | the path fails for 400 to 599 |
| `resp.json::<Order>()`, `let order: Order = resp.json().await?` | the fields of `Order` that serde takes, on the paths that get there |

`send` returns an error only for a request that got no response, so a 4xx or a 5xx comes back as a response. A function that tests only that error hasn't handled one.

A field that serde can do without, such as an `Option` or one with `#[serde(default)]`, is read as optional.

## What it can't read

- **A method or a URL that suss can't settle.** A client without a path doesn't pair with a route. A client without a method pairs only when the routes at its path all serve the same method. suss never fills in GET.
- **A path that a helper takes as a parameter**, when the project calls the helper in several places. With one call, the client has the path from that call. A method the helper takes as a parameter is unread either way.
- **A field the server never sends, when only the error is tested.** A function that uses `?` and never tests the status gets no finding for such a field. `suss check` reports the field once the function tests the status or calls `error_for_status`.
- **A base URL that is joined on in a helper.** suss follows a project's own function that puts the URL together. It can't follow one in another crate.
- **A request that goes to `client.execute(request)`** after `build()`.
- **A client that doesn't follow redirects.** With `Policy::none()` a 3xx comes back to the caller, and suss still says that redirects are followed.
- **A body read into a type the project doesn't define**, or into a `serde_json::Value`. The client then lists no fields.

## Where it fits in suss

The pack declares its calls with `@suss/recognize`'s `httpRequests`. `@suss/adapter-rust` hands it each call in a function's body.

## Coverage

![coverage](../../../.github/badges/coverage-reqwest.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).
