# @suss/framework-flask-restx

Framework pack for [flask-restx](https://flask-restx.readthedocs.io/) `Resource` routes, read by the Python adapter.

```python
ns = Namespace("orders", path="/orders")

@ns.route("/<int:order_id>")
class Order(Resource):
    def get(self, order_id):
        return find_order(order_id), 200
```

## What this package is

`@suss/framework-flask-restx` exports a `PythonPack`. It covers:

- **Discovery**: a `Resource` class decorated with `Namespace.route(path)` or `Api.route(path)`, either directly or through a wrapper module of the project's own that re-exports the decorator. Each method on the class named after an HTTP verb (`get`, `post`, `put`, `delete`, `patch`, `head`, `options`) becomes its own route.
- **Boundary bindings**: `rest(method, path)`, built from the method's name and the path the route is served at.
- **Transitions**: one for each place the method ends. `return body, 201` responds with the status in the tuple, with parentheses or without. `abort(404)` responds with 404, since Flask raises inside that call and never returns to the method. The pack lists `abort` under the flask-restx, Flask and Werkzeug modules, so a method matches whichever of the three it imports from, and as a method on a namespace or an `Api`, `ns.abort(404)` and `api.abort(404)`. flask-restx's own sends 500 when it's given no status. A `redirect(...)` is a 302 unless it's given another status, and `Response(...)` and `make_response(...)` send the status they are given. `self.api.abort(404)`, through the API a resource keeps, isn't read yet.
- **Wrappers** around the resources. A function decorated with `@app.before_request` runs first, and Flask sends its return value unless it returns `None`, in which case the resource runs. A blueprint's own `before_request` is not read. Each error handler in the table below runs only for a request that raised. Every wrapper becomes a summary of its own, and every resource it covers points at it.
- **The 400 for a body that doesn't match**, from `@api.expect(order, validate=True)`. When suss can't read the setting or the model, the 400 has low confidence and the reason says which one. A `RequestParser` doesn't add a 400, because flask-restx only documents it. `validate=True` on a `Namespace` or an `Api` and `RESTX_VALIDATE` in the app's config turn on the same check, and suss doesn't read them yet. It doesn't read the 400 that `parser.parse_args()` sends either.
- **What serves requests beside the resources**, which `suss check` needs before it reports a call to a path no route serves. The pack states Flask's static folder, at the path `static_folder` and `static_url_path` give, `/static` when neither is passed. It states Flask's own routes, added with `route`, `add_url_rule` or a method decorator such as `get`, at their path on the app and under each path `register_blueprint` puts a blueprint at, and everything under a blueprint the app registers, apart from the one an `Api` is built on. It states the Swagger UI and `swagger.json` flask-restx serves, under every prefix of the resources, and an error handler registered for 404 or a Werkzeug exception. A resource added with `add_resource` may serve any path.

## Namespace paths

A resource declared on a namespace is served under the namespace's own path, and its decorator gives only the part after it. The pack declares flask-restx's `Api`, its namespaces and the Flask blueprint an `Api` is built from as a route table, which puts the blueprint's `url_prefix`, the `Api`'s `prefix` and the namespace's `path` in front of the route's own, in that order. So `Namespace(path="/orders")` with `@ns.route("/<int:order_id>")` comes out as `/orders/{order_id}`, and `@ns.route("")` comes out as `/orders`. A parameter written into the namespace's path becomes a path parameter like any other.

| Written | Where flask-restx serves the namespace |
| --- | --- |
| `Namespace("orders", path="/o")`, or `api.namespace("orders", path="/o")` | `/o` |
| `Namespace("orders")`, or `api.namespace("orders")` | `/orders`, from its name |
| `api.add_namespace(ns, "/over")` | `/over`, whatever the namespace states |
| `app.register_blueprint(bp, url_prefix="/v2")` | under `/v2`, in place of the blueprint's own `url_prefix` |

The table follows a namespace however a file gets to it: imported from another module, kept on a field, mounted in a function, a loop over a list, or a loop that imports each module of a package. The Python adapter's DESIGN.md has a table for each place a prefix is written.

When suss can't read a path, it depends on why:

| What suss can't read | What the route gets |
| --- | --- |
| One prefix, such as `Namespace("orders", path=load())` or `Api(prefix=settings.PREFIX)` | The rest of its path, at low confidence, with the reason |
| The object an `Api` is built on, such as `Api(make_blueprint())`, or an `app` that `init_app` gets as a parameter | The same |
| Either of those, when the rest of the path is only parameters, such as `/{order_id}` | No path, with the reason |
| The route's own path, as in `@ns.route(PATHS[0])` | Nothing. The class isn't listed |
| Where the namespace is added, because no call to `add_namespace` reaches it | No path, with the reason |
| Which path a blueprint has, because it's registered twice or on another blueprint | No path, with the reason |

A route with no path doesn't pair with anything, because a guessed path could pair it with the wrong call.

A `register_blueprint`, `add_namespace` or `init_app` call that only tests run doesn't count for a blueprint, a namespace or an `Api` that production code makes, so its routes get the path they would have with the tests deleted.

## Error handlers

| Written | Which errors it gets |
| --- | --- |
| `@api.errorhandler(SomeError)` | `SomeError` from every resource of the API. The first one registered that lists the error's class or a parent of it gets it |
| `@ns.errorhandler(SomeError)` | The same, for every API the namespace is added to, after the API's own |
| `@api.errorhandler` | Any error that isn't an HTTP error and that no other handler lists |
| `@ns.errorhandler` | None. flask-restx never calls it |
| `@app.errorhandler(SomeError)` | None by default. With `PROPAGATE_EXCEPTIONS`, `TESTING` or `DEBUG` on, it gets an error that isn't an HTTP error and that no API handler lists, so its response has low confidence |

## Where it fits in suss

The pack depends on `@suss/adapter-python`, for the `PythonPack` type and the Python extraction pipeline, on `@suss/extractor` for the route table's types, and on `@suss/recognize` for the calls that return a `Flask`, `Api` or `Namespace`, which its request hooks and error handlers are registered on. It has no analysis logic of its own: `@suss/recognize` composes the table.

## A module that re-exports flask-restx

Most services wrap flask-restx's route decorator in a module of their own instead of importing it directly. A dependency stub under `suss/stubs/` tells suss which wrapper a project uses. flask-restx's own module is always accepted as well.

```yaml
# suss/stubs/restx-wrapper.yaml
package: myapp.wrappers.restx
statements:
  - kind: re-exports
    of: flask_restx
```

`package` is the exact module a file in the project imports from, and suss matches the decorator against each module exactly, so a project with two wrapper modules needs two stubs. `suss infer stub myapp` reads the project's own imports and drafts one stub per wrapper it finds. It guesses `of: flask_restx` when every imported name is one the library exports.

The `wrapperModules` pack option did the same job until 0.21.0 removed it. A config file that sets it now stops the run and points here.

## Coverage

![coverage](../../../.github/badges/coverage-flask-restx.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).
