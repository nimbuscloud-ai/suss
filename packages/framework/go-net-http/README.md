# @suss/framework-go-net-http

Framework pack for the routes a Go program registers on [net/http](https://pkg.go.dev/net/http)'s `ServeMux`, read by the Go adapter. Run it with `suss extract -f go-net-http`.

```go
mux := http.NewServeMux()
mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
	order, err := store.Find(r.PathValue("id"))
	if err != nil {
		http.Error(w, "not found", http.StatusNotFound)
		return
	}
	json.NewEncoder(w).Encode(order)
})
```

This is `GET /orders/{id}`, and it sends 404 or 200.

## Routes

A mux is any `http.ServeMux` the program makes, however it is built, kept in a variable or a field, or passed to a function that registers routes on it. Each `HandleFunc` or `Handle` on it is a route. `http.HandleFunc` and `http.Handle` register on net/http's default mux, and those are routes too when the program serves that mux.

A mux mounted on another one adds the mount to its routes. With `http.StripPrefix("/v1", mux)` under `/v1/`, a route at `/orders` is `/v1/orders`.

| Pattern | Route |
|---|---|
| `"GET /orders/{id}"` | `GET /orders/{id}` |
| `"/orders"` | every method at `/orders` |
| `"/static/"` | everything under `/static/` |
| `"/files/{path...}"` | everything under `/files/` |
| `"/{$}"` | `/` alone |

A handler can be a function, a method, a function literal, `http.HandlerFunc(f)`, or a value whose type has `ServeHTTP`. Middleware that takes a handler and returns one, as `logged(next)` does, is recorded as a wrapper around the route. A pattern suss can't read leaves the route with its handler and no path, and the summary says why.

## Responses

A handler returns nothing and writes its response through `w`. suss reads these as sending it:

| Call | Status |
|---|---|
| `http.Error(w, message, code)` | `code` |
| `http.Redirect(w, r, url, code)` | `code` |
| `http.NotFound(w, r)` | 404 |
| `w.Write`, `json.NewEncoder(w)`, `fmt.Fprint(w, ..)` and its siblings, `io.WriteString`, `io.Copy` and its siblings | the first `w.WriteHeader` on the path, or 200 |
| `w.(http.Flusher).Flush()` | the first `w.WriteHeader` before it, or 200 |
| a return, or the end of the function | the first `w.WriteHeader` on the path, or 200 |

A project function that is given `w` is followed, with the status its caller passes.

## What it can't read

The host in a pattern such as `"example.com/orders"` is left out, so two hosts with the same path look like one route.

A response sent by a library function that isn't in the table above, such as `http.ServeFile`, a template's `Execute` or `xml.NewEncoder(w)`, is unread. The handler has no status for that path.

The fields of a JSON body are read only for some values. [Fields of a Go response body](../../../docs/reference/compatibility.md#fields-of-a-go-response-body) shows which.

## Where it fits in suss

The pack declares its routes as a route table and its responses as terminal patterns, both with types from `@suss/extractor`. `@suss/adapter-go` reads them.

## Coverage

![coverage](../../../.github/badges/coverage-go-net-http.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).
