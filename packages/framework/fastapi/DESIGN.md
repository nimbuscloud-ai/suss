# @suss/framework-fastapi design notes

Details on Pydantic key derivation, router prefix resolution, and response handling in `@suss/framework-fastapi`.

## Pydantic model resolution

For classes descending from `pydantic.BaseModel`, `pydantic.RootModel`, `pydantic.generics.GenericModel`, `pydantic.v1.BaseModel`, or `sqlmodel.SQLModel`, `PYDANTIC_MODELS` instructs the Python adapter how wire keys are derived:

- **Response keys**: `serialization_alias`, then `alias`, then `alias_generator` (supporting `pydantic.alias_generators` `to_camel` / `to_pascal` / `to_snake`, `pyhumps` generators, and `AliasGenerator`), then the Python attribute name.
- **Request keys**: `validation_alias` (including `AliasChoices`) replaces `serialization_alias`. `populate_by_name`, `validate_by_name`, and `allow_population_by_field_name` allow either key on input.
- **Config sources**: `model_config` (`ConfigDict` / `SettingsConfigDict` / `SQLModelConfig` / `dict`), class keywords, and Pydantic v1 inner `Config` classes merge across base classes.
- **Visibility and route options**: `computed_field` is response-only; `exclude=True` is request-only; `RootModel` reads as its root field (`root` or `__root__`). Route keywords `response_model_by_alias`, `response_model_include`, `response_model_exclude`, `response_model_exclude_none`, `response_model_exclude_unset`, and `response_model_exclude_defaults` adjust emitted keys and optionality.

## Route table, test mounts, and 422 validation

`fastapiRoutes` builds a `RouteTableDeclaration` joining `include_router(..., prefix=...)`, `APIRouter(prefix=...)`, and decorator paths (`asWritten`), following loops (`for`) and wrappers. Test-only `include_router` calls do not mount routers built in production code. When a route's path can't be settled, the summary keeps the function name with an empty path and records one of the `ROUTER_UNREAD` reasons (unmounted router, shared router variable, unreadable `prefix` or mount prefix, unfollowed loop, or cyclic mount chain).

A route gets FastAPI's `422` validation transition only when an input (or an input of its `Depends` / `Security` chain) can fail validation: any body, a required or constrained query/header/cookie, or a constrained or non-text path parameter (unless `{item_id:int}` is already in the route path). The `422` is marked low confidence when a type, validator, or external dependency is opaque, or for `min_items` / `max_items` (enforced only on Pydantic 1). `pattern=` counts as a constraint, while `TemplateResponse` positional statuses are marked low confidence across Starlette's `0.29` and `1.0` signature change.

## Starlette response and middleware rules

- `Response`, `JSONResponse`, `HTMLResponse`, `ORJSONResponse`, `UJSONResponse`, `PlainTextResponse`, `RedirectResponse`, `StreamingResponse`, `FileResponse`, and `EventSourceResponse` bypass `response_model` serialization (`sentAsWritten`).
- `servedBeside` registers built-in docs endpoints (`openapi_url`, `docs_url`, `redoc_url`, `swagger_ui_oauth2_redirect_url`), `StaticFiles` mounts, `CORSMiddleware` (`OPTIONS`), inert lifecycle hooks (`on_event`, `add_event_handler`, `state`), and test/server runners (`uvicorn.run`, `hypercorn`, `TestClient`, `httpx`).
