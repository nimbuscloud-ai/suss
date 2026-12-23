# Design of `@suss/framework-nestjs-rest`

The [README](./README.md) lists what this pack reads for NestJS REST controllers.

## Global prefixes and API versioning

NestJS wires controller prefixes and API versions on the application object returned by `NestFactory.create(...)` in `@nestjs/core`, outside any controller file. `decoratedRoute` scans files importing `@nestjs/common` or `@nestjs/core` (including helper functions passed the `app` instance) for `app.setGlobalPrefix(...)` and `app.enableVersioning(...)`.

- **Global prefix**: applied across controllers only when every `setGlobalPrefix` call in the run settles to the same prefix (supporting string constants and environment variable defaults), skipping entries matched by `exclude` (plain path strings, trailing wildcards, or `{ path, method }` objects using `RequestMethod` enum values). When two Nest apps in one run set different prefixes, neither prefix is applied so routes aren't assigned to the wrong app.
- **Versioning**: when `NestFactory.create` appears in the run without `enableVersioning`, Nest ignores `@Version(...)` and `@Controller({ version })`, and the pack leaves paths unversioned too. When `enableVersioning` is called, URI versioning (the default, `VersioningType.URI` / `0`) inserts `/<prefix><version>` (default prefix `"v"`) after the global prefix, while `VERSION_NEUTRAL` keeps the unversioned path. Under `HEADER`, `MEDIA_TYPE`, or `CUSTOM` versioning, every version shares one URL path; `@suss/checker` skips single-handler OpenAPI contract comparisons when multiple versioned methods serve the same operation path. If a route declares a version and the run lacks `NestFactory.create` or can't settle the version value, the route records `path: null` rather than guessing.

## Platform response objects (`@Res()` and `@Next()`)

Taking `@Res()` / `@Response()` or `@Next()` without `{ passthrough: true }` turns off Nest's return-value serialization (`takesResponse` disables `whenFrameworkResponds` terminals). Because `@Res()` hands over either an Express `res` or a Fastify `reply`, the pack declares `platforms` reusing `expressResponseTerminals` / `expressStatusWrites` and `fastifyReplyTerminals` / `fastifyStatusWrites`, selected by whether the nearest `package.json` depends on `@nestjs/platform-express` or `@nestjs/platform-fastify`. When `package.json` lists both or neither, the adapter falls back to Express patterns and lowers confidence on handlers that take `@Res()`. Any path through a `@Res()` handler that returns without a recognized send records an unresolved status at low confidence while preserving effects along that path.

## Exceptions and Swagger status decorators

- `NEST_EXCEPTION_STATUSES` maps built-in `@nestjs/common` exception constructors (`NotFoundException` to 404, `ConflictException` to 409, and siblings) with `producesResponse: true`. When a called service method throws one of those classes several calls deep, the service summary keeps a `throw` transition carrying that status code and the controller summary records the corresponding HTTP response status. `new HttpException(body, status)` sends its second argument, which `statusArgument` declares.
- `HTTP_STATUS_CONSTANTS` ships a local table of `HttpStatus.*` enum values so `@HttpCode(HttpStatus.NO_CONTENT)` resolves to `204` even when `node_modules` isn't installed.
- `redirect` declares `@Redirect`. Nest writes a redirect's status last, so it wins over `@HttpCode` and over `res.status(...)` in a passthrough handler. A `statusCode` in the returned object wins over the decorator's, so a returned value suss can't read leaves the status unread.
- `SWAGGER_RESPONSE_DECORATORS` reads `@ApiResponse({ status })` and `@Api*Response()` decorators from `@nestjs/swagger` on methods and classes. Specs generated from `@nestjs/swagger` include those statuses automatically, and recording them as `declaredStatuses` keeps `@suss/checker` from reporting a declared status that isn't returned directly by a code path.
