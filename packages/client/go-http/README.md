# @suss/client-go-http

Client pack for the HTTP client in Go's standard library, [net/http](https://pkg.go.dev/net/http), read by the Go adapter.

## What this package is

`@suss/client-go-http` exports a `GoPack` that declares the calls net/http sends a request with. A function that makes one of those calls is a client of the route in its URL. A request can be sent in one call or built first and sent later, and the pack reads both:

```go
func (c *Orders) Fetch(id string) (*http.Response, error) {
	return http.Get("https://api.example.com/orders/" + id)
}

func (c *Orders) Cancel(ctx context.Context, id string) error {
	req, err := http.NewRequestWithContext(ctx, "DELETE", "https://api.example.com/orders/"+id, nil)
	if err != nil {
		return err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound {
		return ErrNoOrder
	}
	return nil
}
```

`Fetch` comes back as a client of `GET /orders/{id}`, and `Cancel` as a client of `DELETE /orders/{id}` with a path of its own for a 404.

## What it reads

| Call | Method | URL | Body |
| --- | --- | --- | --- |
| `Get(url)` | GET | first argument | |
| `Head(url)` | HEAD | first argument | |
| `Post(url, contentType, body)` | POST | first argument | third |
| `PostForm(url, values)` | POST | first argument | second |
| `NewRequest(method, url, body)`, sent by `Do` | first argument | second | third |
| `NewRequestWithContext(ctx, method, url, body)`, sent by `Do` | second argument | third | fourth |

The first four count on the package and on a client. A client is `http.DefaultClient`, one built as `http.Client{..}` or `new(http.Client)`, or anything declared as an `http.Client` or a pointer to one, such as a parameter or a struct field.

A request built with `NewRequest` is read at the `Do` that sends it, because that call returns the response. A request the function builds and never sends is not a client of anything.

On the response, `StatusCode`, `Body` and `Header` are the members a caller reads. A 4xx or a 5xx comes back as a response with a nil error, so a caller that only tests `err` has not handled one. The client follows redirects itself.

## Where it stops

- **A method or a path that a helper takes as a parameter.** When the project calls the helper in one place, the client has what that call passes. When there are several calls, the parameter is unread, so `http.NewRequest(method, ..)` gives a client without a method. The pack never fills in GET.
- **A field the server never sends, when only the error is tested.** A function that returns on `err != nil` and never tests `resp.StatusCode` gets no finding for such a field. `suss check` reports the field once the function tests the status.
- **A request passed to another function to send.** The function that calls `Do` is the client, with no method or path. The one that built the request is not a client.
- **A struct that embeds `*http.Client`.** A call on the promoted method, such as `api.Get(url)`, is not read. The struct may have written its own `Get` over the client's, and the declaration can't tell the two apart yet.
- **A request changed before it is sent.** After `req = req.WithContext(ctx)`, the name has two values, and the pack leaves the method and URL unread. `client.Do(req.WithContext(ctx))` is read.
- **A client that doesn't follow redirects.** A `CheckRedirect` that returns `http.ErrUseLastResponse` hands the 3xx back, and the pack still says redirects are followed.
- **A transport called directly.** `transport.RoundTrip(req)` is not read.

## Where it fits in suss

The pack declares its calls with `@suss/recognize`'s `httpRequests`. It depends on `@suss/adapter-go` for the `GoPack` type, and the adapter's client reader hands it each call in a function body.

- [Documentation](https://nimbuscloud-ai.github.io/suss/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

## License

Apache-2.0
