# @suss/framework-gorilla-mux

Framework pack for [gorilla/mux](https://github.com/gorilla/mux) (`github.com/gorilla/mux` `v1.7` through `v1.8`) in Go, read by `@suss/adapter-go`. Run it with `suss extract -f gorilla-mux`.

```go
r := mux.NewRouter()
r.HandleFunc("/orders/{id:[0-9]+}", getOrder).Methods("GET", "HEAD")
api := r.PathPrefix("/api").Subrouter()
api.Use(auth)
api.Handle("/items", http.HandlerFunc(list)).Methods(http.MethodGet)
```

## What suss reads

| You write | suss records |
|---|---|
| `mux.NewRouter()`, `new(mux.Router)`, `&mux.Router{}` | a gorilla/mux router traced through `StrictSlash`, `SkipClean`, `UseEncodedPath`, variables, and helper functions |
| `r.HandleFunc("/orders/{id:[0-9]+}", getOrder).Methods("GET", "HEAD")` | `GET /orders/{id}` and `HEAD /orders/{id}`, stripping regex constraints from braced path variables |
| `r.HandleFunc("/orders", fn)` or `r.Path("/orders").Handler(h)` without `.Methods(...)` | `* /orders`, matching every HTTP method |
| `.Methods(http.MethodGet)`, `.Methods(verb)`, `.Methods(verbs...)` | routes for each settled HTTP method string, or an unread route when a method or spread slice cannot settle |
| `api := r.PathPrefix("/api").Subrouter()` | a child router serving routes under `/api`, including when handed to a project helper function |
| `r.PathPrefix("/static/").Handler(h)` | `* /static/*` serving the subtree under `/static` |
| `route := r.Path("/x")` followed by unconditional `route.Methods(...)` and `route.HandlerFunc(...)` | the built route across statements, or an unread route when one of the statements runs inside an `if` or loop |
| `.Queries(...)`, `.Host(...)`, `.Schemes(...)`, `.Headers(...)`, `.HeadersRegexp(...)`, `.MatcherFunc(...)` | keeps the route's method and path at low confidence stating which matchers narrow it, and folds two narrowed registrations on the same function at the same method and path into one summary |
| `.Name("order")`, `.BuildVarsFunc(...)`, `.BuildOnly()` | ignores route naming on served routes, and emits no route and no gap for `BuildOnly()` or chains without a handler or `Subrouter()` |
| `r.Use(auth)` | middleware taking `http.Handler` and returning `http.Handler`, linked to the routes registered on that router or its subrouters |
| `http.Handle("/", r)` and `http.Handle("/api/", http.StripPrefix("/api", r))` | routes on `r` served through `net/http` under the mount prefix |
| `http.Error(w, msg, code)`, `http.Redirect(w, r, url, code)`, `http.NotFound(w, r)` | a response with `code` (or 404 for `http.NotFound`) |
| `w.Write(...)`, `json.NewEncoder(w).Encode(v)`, `fmt.Fprint*(w, ...)`, `io.WriteString`, `io.Copy*` | a response with the first `w.WriteHeader(code)` on that path, or 200 |
| `w.(http.Flusher).Flush()` | sends the first `w.WriteHeader(code)` on that path, or 200, so any status written after the flush comes too late |
| `http.SetCookie(w, c)`, `http.MaxBytesReader(w, ...)`, `http.NewResponseController(w).SetWriteDeadline(...)`, `w.(http.Pusher).Push(...)` | non-sending calls on `w` that leave later statuses certain |
| returning or reaching the end of the handler | a response with the first `w.WriteHeader(code)` on that path, or 200 |

## Options

This pack doesn't take any options.

## What it can't read

- Assigning `r.NotFoundHandler` or `r.MethodNotAllowedHandler` writes a struct field on `mux.Router` rather than calling a registration method, so custom fallback and 405 handlers assigned to those fields aren't recorded.
- `.Queries`, `.Host`, `.Schemes`, `.Headers`, `.HeadersRegexp`, and `.MatcherFunc` predicates aren't evaluated or compared against client calls; routes using them keep their method and path at low confidence.
- Mutating a saved `*mux.Route` variable conditionally inside an `if`, `switch`, or loop leaves that route unread.
- The fields of a JSON body are read only for some values. [Fields of a Go response body](../../../docs/reference/compatibility.md#fields-of-a-go-response-body) shows which.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-gorilla-mux.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
