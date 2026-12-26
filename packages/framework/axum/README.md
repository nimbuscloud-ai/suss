# @suss/framework-axum

Framework pack for the routes a Rust program registers on an [axum](https://docs.rs/axum) `Router`, read by the Rust adapter. It covers axum 0.6, 0.7 and 0.8.

```rust
async fn show(Path(id): Path<u32>, State(db): State<Db>) -> Result<Json<Order>, AppError> {
    let order = db.find(id).await?.ok_or(AppError::Missing)?;
    Ok(Json(order))
}

let app = Router::new().nest("/orders", Router::new().route("/{id}", get(show)));
```

This is `GET /orders/{id}`. It sends 400 when `id` isn't a number, the status that each `AppError` has in the project's `into_response`, and 200 with an `Order` as JSON.

## Routes

A router can be built in one chain, kept in a variable that is assigned again, or returned from a function in another file. More routes can be added to one that a function returns, or in a function that is given one.

| Call | Route |
|---|---|
| `.route("/orders", get(list).post(create))` | `GET /orders` and `POST /orders` |
| `.route("/any", any(h))`, `.route_service("/any", s)` | every method at `/any` |
| `.nest("/v1", other)` | the routes of `other` under `/v1` |
| `.merge(other)` | the routes of `other` where they are |
| `"/{id}"`, `"/:id"` | one part of the path |
| `"/{*rest}"`, `"/*rest"` | everything below, though not the path itself |

`nest` joins paths the way axum does: `/` in a router nested under `/orders` is `/orders`, and not `/orders/`.

A utoipa-axum `OpenApiRouter` is read too. Its `.routes(routes!(list, create))` lists handlers, and suss takes the method and the path of each from its attribute:

```rust
#[utoipa::path(get, path = "/orders", responses((status = 200, body = Vec<Order>)))]
async fn list() -> Json<Vec<Order>> { .. }
```

Two handlers with different paths in one `routes!` both serve both paths, which is what utoipa-axum registers. The statuses still come from what the handler returns. suss doesn't compare them with the ones the attribute lists.

## Responses

axum turns the value a handler returns into a response. suss reads the status from the value, on each path through the handler:

| Value | Status |
|---|---|
| `Json(x)`, `Html(x)`, a string, nothing | 200 |
| `StatusCode::CREATED` | 201 |
| `(StatusCode::CREATED, headers, Json(x))` | the first one, 201 |
| `Redirect::to`, `temporary`, `permanent` | 303, 307, 308 |
| `Response::builder().status(404).body(..)` | 404 |
| `Err(e)`, or `?` on an error | what the error's own `into_response` sends, after its `From` impl |

axum sends some statuses before the handler runs:

| Parameter | Status | When |
|---|---|---|
| `Path<u32>` | 400 | the path has a value of another type |
| `Query<T>` | 400 | the query has a value of another type |
| `Json<T>` | 422 | the body has a value of another type |
| `Form<T>` | 422, or 400 for `GET` | the form has a value of another type |

An extractor in an `Option` or a `Result` hands the failure to the handler, and then none of these are sent.

## What it can't read

- A layer. A `from_fn` layer that sends 401 is left out, and so is a tower layer.
- A link this pack doesn't know, such as `on(MethodFilter::PUT, h)`. suss lists it as a route without a path and says which call it is.
- A handler in `routes!(..)` that has no `utoipa::path` attribute suss can read, as when a macro of the project writes it. suss lists the handler without a path.
- Routes added to a router that is kept in a struct's field, as in `self.router = self.router.route("/a", get(h))`, or to a parameter of a function that nothing in the project calls. suss doesn't list these routes at all yet, and it doesn't say that it left them out.
- Which routes were added to which router when a function that returns one is called twice. suss reads both routers as one, so each gets the routes that were added to the other.
- What a `fallback` sends. The routes say that something else may serve a path none of them has.
- The 400 for a body that isn't JSON at all and the 415 for one with another content type. Only a client that sends something other than JSON gets one.
- What a project's own extractor sends when it fails.

## Where it fits in suss

The pack declares its routes as a route table with types from `@suss/extractor`, and its responses and extractors with types from `@suss/adapter-rust`, which reads them.

## Coverage

![coverage](../../../.github/badges/coverage-axum.svg)

## License

Licensed under Apache 2.0. See [LICENSE](../../../LICENSE).
