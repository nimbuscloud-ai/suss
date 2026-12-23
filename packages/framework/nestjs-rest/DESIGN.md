# Design of `@suss/framework-nestjs-rest`

The [README](./README.md) lists what this pack reads for NestJS REST controllers.

## Global prefixes and API versioning

NestJS wires controller prefixes and API versions on the application object returned by `NestFactory.create(...)` in `@nestjs/core`, outside any controller file. `decoratedRoute` scans files importing `@nestjs/common` or `@nestjs/core` (including helper functions passed the `app` instance) for `app.setGlobalPrefix(...)` and `app.enableVersioning(...)`.

- **Global prefix**: applied across controllers only when every `setGlobalPrefix` call in the run settles to the same prefix (supporting string constants and environment variable defaults), skipping entries matched by `exclude` (plain path strings, trailing wildcards, or `{ path, method }` objects using `RequestMethod` enum values). When two Nest apps in one run set different prefixes, neither prefix is applied so routes aren't assigned to the wrong app.
- **Versioning**: when `NestFactory.create` appears in the run without `enableVersioning`, Nest ignores `@Version(...)` and `@Controller({ version })`, and the pack leaves paths unversioned too. When `enableVersioning` is called, URI versioning (the default, `VersioningType.URI` / `0`) inserts `/<prefix><version>` (default prefix `"v"`) after the global prefix, while `VERSION_NEUTRAL` keeps the unversioned path. Under `HEADER`, `MEDIA_TYPE`, or `CUSTOM` versioning, every version shares one URL path; `@suss/checker` skips single-handler OpenAPI contract comparisons when multiple versioned methods serve the same operation path. If a route declares a version and the run lacks `NestFactory.create` or can't settle the version value, the route records `path: null` rather than guessing.

## What runs around a route

`NEST_ROUTE_WRAPPERS` declares the guards, interceptors, pipes, exception filters and middleware, and the adapter works out which of them run on each route.

- **Order**: Nest runs middleware, then guards, interceptors and pipes, and each kind runs global first, then the controller's, then the method's, then a parameter's. A base class's own come before the class's. Exception filters run the other way round, so the one nearest the handler gets the error first. The references on a route are in that order, because composing what each one sends will depend on it.
- **References and gaps**: a route has a reference to each wrapper, and the run has no summary for any of them yet. The checker already takes a wrapper without a summary as one that may send any redirect or failure, so a finding about such a status is low confidence. The gap says the same thing to a reader.
- **What a filter catches** comes from `@Catch(...)`. When suss can't tell that a filter doesn't take an error, the status Nest would send for that error is at low confidence.
- **Pipes** run only on a parameter whose decorator takes a value from the request, so `@Req()` and `@Headers()` don't count. `ValidationPipe` returns a value it isn't given a class for, which is why `checksClassTypes` depends on the parameter's type.
- **Global ones** come from files with no controller in them, so what applies to a controller file is recorded as an assumption of that file and a cached summary is redone when it changes. In a run with several applications, a registration counts for a controller when one bootstrap imports both of their files.
- **Middleware paths** are matched the way Nest mounts them. A string covers everything under it, and an object covers one path. A path without a version covers unversioned routes and the ones at the default version. An exclusion counts only when it takes every request to the route.

## Platform response objects (`@Res()` and `@Next()`)

Taking `@Res()` / `@Response()` or `@Next()` without `{ passthrough: true }` turns off Nest's return-value serialization (`takesResponse` disables `whenFrameworkResponds` terminals). Because `@Res()` hands over either an Express `res` or a Fastify `reply`, the pack declares `platforms` reusing `expressResponseTerminals` / `expressStatusWrites` and `fastifyReplyTerminals` / `fastifyStatusWrites`, selected by whether the nearest `package.json` depends on `@nestjs/platform-express` or `@nestjs/platform-fastify`. When `package.json` lists both or neither, the adapter falls back to Express patterns and lowers confidence on handlers that take `@Res()`. Any path through a `@Res()` handler that returns without a recognized send records an unresolved status at low confidence while preserving effects along that path.

## Exceptions and Swagger status decorators

- `NEST_EXCEPTION_STATUSES` maps built-in `@nestjs/common` exception constructors (`NotFoundException` to 404, `ConflictException` to 409, and siblings) with `producesResponse: true`. When a called service method throws one of those classes several calls deep, the service summary keeps a `throw` transition carrying that status code and the controller summary records the corresponding HTTP response status. `new HttpException(body, status)` sends its second argument, which `statusArgument` declares.
- `HTTP_STATUS_CONSTANTS` ships a local table of `HttpStatus.*` enum values so `@HttpCode(HttpStatus.NO_CONTENT)` resolves to `204` even when `node_modules` isn't installed.
- `redirect` declares `@Redirect`. Nest writes a redirect's status last, so it wins over `@HttpCode` and over `res.status(...)` in a passthrough handler. A `statusCode` in the returned object wins over the decorator's, so a returned value suss can't read leaves the status unread.
- `SWAGGER_RESPONSE_DECORATORS` reads `@ApiResponse({ status })` and `@Api*Response()` decorators from `@nestjs/swagger` on methods and classes. Specs generated from `@nestjs/swagger` include those statuses automatically, and recording them as `declaredStatuses` keeps `@suss/checker` from reporting a declared status that isn't returned directly by a code path.
