# @suss/framework-chi

Framework pack for [chi](https://go-chi.io/) (`github.com/go-chi/chi` `v1.5` and `github.com/go-chi/chi/v5` `v5.0` through `v5.5`) in Go, read by `@suss/adapter-go`. Run it with `suss extract -f chi`.

```go
r := chi.NewRouter()
r.Use(logged)
r.Route("/api/v1", func(r chi.Router) {
	r.With(requireCaller).Get("/orders/{id:[0-9]+}", func(w http.ResponseWriter, r *http.Request) {
		order, err := store.Find(chi.URLParam(r, "id"))
		if err != nil {
			http.Error(w, "not found", http.StatusNotFound)
			return
		}
		json.NewEncoder(w).Encode(order)
	})
})
```

## What suss reads

| You write | suss records |
|---|---|
| `chi.NewRouter()`, `chi.NewMux()`, `new(chi.Mux)` | a chi router whose routes, groups, and mounts are traced across variables and helper functions |
| `r.Get("/orders/{id:[0-9]+}", handler)` | `GET /orders/{id}` (along with `Post`, `Put`, `Delete`, `Patch`, `Head`, `Options`, `Connect`, `Trace`, stripping regex constraints and keeping a trailing `*` catch-all as `*`) |
| `r.Handle("GET /orders", h)`, `r.HandleFunc("/orders", fn)` | a route for the leading verb when written, or `*` when no verb precedes the path |
| `r.Method("POST", "/orders", h)`, `r.MethodFunc(...)` | a route for the stated HTTP method and path |
| `r.Route("/api/v1", func(r chi.Router) { ... })`, `r.Group(func(r chi.Router) { ... })` | routes registered on the callback's router parameter under `/api/v1` |
| `r.Mount("/admin", adminRouter)` | routes on `adminRouter` prefixed with `/admin`, collapsing repeated slashes when mounted at `"/"` |
| `r.Use(logged)` or `r.With(requireCaller).Get(...)` | middleware taking `http.Handler` and returning `http.Handler`, linked to the routes it wraps |
| `r.NotFound(handler)` | a fallback entry served beside the route table |
| `http.Error(w, msg, code)`, `http.Redirect(w, r, url, code)`, `http.NotFound(w, r)` | a response with `code` (or 404 for `http.NotFound`) |
| `w.Write(...)`, `json.NewEncoder(w).Encode(v)`, `fmt.Fprint*(w, ...)`, `io.WriteString`, `io.Copy*` | a response with the first `w.WriteHeader(code)` on that path, or 200 |
| `render.Status(r, code)` before `render.JSON(w, r, v)`, `render.XML(...)`, `render.PlainText(...)`, `render.Respond(...)`, `render.NoContent(w, r)` | a `github.com/go-chi/render` response (204 for `NoContent`, an earlier `w.WriteHeader` when headers were already sent, otherwise the last `render.Status(r, code)` on the path or 200) |
| `render.DecodeJSON(r.Body, &req)`, `json.NewDecoder(r.Body).Decode(&req)` | the request body shape from `req`'s JSON struct tags |
| `w.(http.Flusher).Flush()` | sends the first `w.WriteHeader(code)` on that path, or 200, so any status written after the flush comes too late |
| `http.SetCookie(w, c)`, `http.MaxBytesReader(w, ...)`, `http.NewResponseController(w).SetWriteDeadline(...)`, `w.(http.Pusher).Push(...)` | non-sending calls on `w` that leave later statuses certain |
| returning or reaching the end of the handler | a response with the first `w.WriteHeader(code)` on that path, or 200 |

## Options

This pack doesn't take any options.

## What it can't read

- `chi.URLParam(r, "id")`, `r.URL.Query()`, and `r.Header.Get(...)` aren't read as route inputs yet.
- `render.Bind(r, data)` and `render.Decode(r, &v)` pick a decoder from the request `Content-Type` header at runtime, so suss doesn't read a JSON request body from them.
- `r.Route("/api", cb)` returns its router. Routes you add to that router after the call are listed without a path.
- The fields of a JSON body are read only for some values. [Fields of a Go response body](../../../docs/reference/compatibility.md#fields-of-a-go-response-body) shows which.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-chi.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
