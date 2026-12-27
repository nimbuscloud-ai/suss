# @suss/framework-gin

Framework pack for [Gin](https://gin-gonic.com/) (`github.com/gin-gonic/gin` `v1.9` through `v1.12`) in Go, read by `@suss/adapter-go`. Run it with `suss extract -f gin`.

```go
r := gin.Default()
v1 := r.Group("/api/v1", requireCaller)
v1.GET("/orders/:id", func(c *gin.Context) {
	order, err := store.Find(c.Param("id"))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusNotFound, gin.H{"error": "not found"})
		return
	}
	c.JSON(http.StatusOK, order)
})
```

## What suss reads

| You write | suss records |
|---|---|
| `gin.Default()`, `gin.New()`, `new(gin.Engine)` | a Gin router traced across variables and helper functions |
| `r.GET("/orders/:id", handler)` | `GET /orders/{id}` and the other HTTP verb methods |
| `r.Any("/ping", handler)` | `* /ping`, matching any HTTP method |
| `r.Handle("PURGE", "/cache", handler)` or `r.Match([]string{"GET", "POST"}, "/hook", handler)` | routes for the stated method or slice of methods |
| `r.Group("/api/v1", mw...)` | `/api/v1` joined in front of every route in the group, plus group middleware |
| `r.Use(cors)` or `r.GET("/orders", audit, handler)` | middleware summaries linked to the routes they run before |
| `gin.WrapF(fn)` or `gin.WrapH(handler)` | `fn` or `handler`'s `ServeHTTP` method |
| `r.Run(":8080")`, `r.RunTLS(...)`, `r.RunUnix(...)`, `r.RunFd(...)`, `r.RunListener(...)` | server startups that rule out `net/http`'s default `ServeMux` |
| `r.NoRoute(...)`, `r.Static("/assets", dir)`, `r.StaticFS("/files", fs)` | fallback and static directory paths served beside the route table |
| `r.StaticFile("/config.json", file)`, `r.StaticFileFS("/config.json", file, fs)` | exact static file paths for `GET` and `HEAD` served beside the route table |
| `c.JSON(201, body)`, `c.PureJSON(...)`, `c.IndentedJSON(...)`, `c.XML(...)`, `c.YAML(...)` | a response with that status code and serialized body |
| `c.AbortWithStatusJSON(401, body)`, `c.AbortWithStatus(401)`, `c.AbortWithError(400, err)` | an error response with that status code |
| `c.Bind(&req)`, `c.BindJSON(&req)`, `c.MustBindWith(&req, b)` | status 400 on paths where the returned error isn't nil |
| `c.String(200, ...)`, `c.HTML(200, ...)`, `c.Data(200, ...)`, `c.Redirect(302, url)` | a response with that status code |
| `c.File(path)`, `c.Stream(step)`, `c.SSEvent(name, msg)`, or returning from the handler | a response with the last `c.Status` or `c.Writer.WriteHeader` on that path, or 200 |
| `c.Writer.WriteHeader(code)`, `c.Writer.Write(...)`, `json.NewEncoder(c.Writer).Encode(v)` | status writes and responses sent through `c.Writer`, or unread when handed to `http.ServeFile` or a proxy |
| `db.QueryRowContext(c, ...)`, `context.WithTimeout(c, d)`, `http.NewRequestWithContext(c, ...)` | non-Gin library calls that take `c` as a `context.Context` without putting later statuses in doubt |
| `c.ShouldBindJSON(&req)`, `c.BindJSON(&req)`, `c.ShouldBindBodyWithJSON(&req)` | the request body shape from `req`'s JSON struct tags |

## Options

This pack doesn't take any options.

## What it can't read

- `c.Query`, `c.Param`, `c.GetHeader`, `c.ShouldBindQuery`, and `c.ShouldBindUri` aren't read as inputs yet.
- `c.Bind` and `c.ShouldBind` choose a decoder from the request method and `Content-Type` header at runtime, so suss doesn't read a JSON request body from them.
- When a struct of your own has the `gin.Engine` in a field and a `net/http` `ServeMux` serves the struct, suss lists the engine's routes without a path.
- `gin.WrapH` and `gin.WrapF` take a `net/http` handler. suss gets the status when the handler calls `http.Error`, `http.NotFound` or `http.Redirect`. A handler that calls `w.WriteHeader(204)` itself is listed with 200, which is wrong.
- When a middleware value is stored in a struct field typed as a project interface and registered through that field, suss lists the routes registered on it without a path.
- The fields of a JSON body are read only for some values. [Fields of a Go response body](../../../docs/reference/compatibility.md#fields-of-a-go-response-body) shows which.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-gin.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
