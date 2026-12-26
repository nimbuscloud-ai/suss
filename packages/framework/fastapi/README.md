# @suss/framework-fastapi

Framework pack for [FastAPI](https://fastapi.tiangolo.com/) in Python.

```sh
suss extract -f fastapi
```

```python
router = APIRouter(prefix="/orders")

@router.get("/{order_id}", response_model=Order)
def get_order(order_id: int):
    if order_id <= 0:
        raise HTTPException(status_code=404)
    return find_order(order_id)

app = FastAPI()
app.include_router(router, prefix="/v1")
```

## What suss reads

| You write | suss records |
|---|---|
| `@app.get(path)` / `@router.post(path)` | route for that HTTP method |
| `@app.api_route(path, methods=[...])` | one route per listed method (`GET` when omitted) |
| `if request.method == "POST":` in a route with several methods | which responses belong to which method |
| `APIRouter(prefix=...)` and `include_router(..., prefix=...)` | full path composed across nested routers |
| a loop that imports each module of a package, `importlib.import_module(f"app.routers.{found.name}")`, and mounts its `router` | the routes of every module, each with the prefix its turn of the loop gives |
| `response_model=...` and `status_code=...` | declared response shape and default status |
| `Header()`, `Query()`, `Path()`, `Body()`, `Form()`, `Cookie()` | typed request input on that section |
| input or dependency parameter that can fail validation | `422` validation response branch |
| `Depends(fn)` and `Security(fn)` | dependency wrapper linked to covered routes |
| `@app.middleware("http")` | middleware wrapper summary |
| `@app.exception_handler(...)` for a class or a status, and `add_exception_handler` | error-handler wrapper summary, and its response on the routes that raise such an error |
| `raise HTTPException(status_code=...)` | error response branch with that status |
| `JSONResponse(..., status_code=...)` or `TemplateResponse(...)` | response status from the returned object |
| `mount(..., StaticFiles(...))` or `openapi_url` / `docs_url` | paths served beside the route table |

Header underscores become hyphens (`x_tenant_id` becomes `x-tenant-id`). Positional status arguments on `TemplateResponse` get low confidence because Starlette changed parameter order across `0.29` and `1.0`, while `status_code=` keeps full confidence. An `HTTPException` goes to the app's handler for its status, or else to the one for its class, and a request that doesn't validate goes to the one for `RequestValidationError`. FastAPI responds itself when there isn't one, even beside a handler for `Exception`. An error raised in middleware goes only to that last one, because the others run inside the middleware. An `include_router` call that only tests run doesn't mount a router created in production code.

## Re-exporting FastAPI

When a project re-exports FastAPI from its own module, declare a dependency stub under `suss/stubs/` (or draft one with `suss infer stub <package>`):

```yaml
# suss/stubs/myapp-compat.yaml
package: myapp.compat
statements:
  - kind: re-exports
    of: fastapi
```

## Options

This pack doesn't take any config file options. Setting the retired `wrapperModules` key in a config file stops the run and points to `suss/stubs/`.

## What it can't read

- Unmounted routers, shared router variables, unfollowed loops, or prefixes from runtime inputs such as `os.environ` (routes keep their function name with an empty path and a recorded reason).
- Mounted sub-apps passed to `app.mount(...)` (treated as serving everything under that prefix without extracting routes inside them).
- Routes or middleware passed as constructor keywords (`FastAPI(routes=...)`), or custom middleware classes outside Starlette's built-in set.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-fastapi.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
