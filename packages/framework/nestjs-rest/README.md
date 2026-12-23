# @suss/framework-nestjs-rest

Framework pack for [NestJS](https://nestjs.com/) REST controllers (`@nestjs/common`) in TypeScript.

```sh
suss extract -f nestjs-rest
```

```ts
import { Controller, Get, NotFoundException, Param } from "@nestjs/common";

@Controller("orders")
export class OrdersController {
  @Get(":id")
  async find(@Param("id") id: string) {
    const order = await this.orders.find(id);
    if (!order) throw new NotFoundException();
    return order;
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `@Controller("orders")` with `@Get(":id")` | `GET /orders/:id` (and `@Post`, `@Put`, `@Delete`, `@Patch`, `@Options`, `@Head`, plus `@All` matching any method) |
| `@Api("orders")`, a decorator of your own that calls ``Controller(`api/${path}`)`` | the path and version it gives `Controller`, here `/api/orders` |
| `app.setGlobalPrefix("api", { exclude })` | `/api` in front of every route except paths in `exclude` |
| `app.enableVersioning(...)` with `@Version("2")` or `@Controller({ version })` | `/v2/...` in the route path under URI versioning, or a shared path under header and media-type versioning |
| `return value` or reaching the end of a method | a 201 response on `@Post` and 200 on other methods |
| `@HttpCode(204)` or `@HttpCode(HttpStatus.NO_CONTENT)` | overrides the default status on that handler |
| `@Redirect("/docs", 301)` | that status, or 302 without one. A handler that returns `{ url, statusCode }` sends its own. |
| `@Quiet()`, a decorator of your own that calls `HttpCode(204)` or `Redirect(url)` | the status it sets |
| `throw new NotFoundException()` | the HTTP status for built-in `@nestjs/common` exceptions (such as 404, 400, 401, 403, 409), even when thrown inside a called service |
| `throw new HttpException(body, 422)` | the status it is given |
| `@Res()` or `@Next()` | response sends on Express `res` or Fastify `reply` (`{ passthrough: true }` keeps Nest's return response) |
| a guard, interceptor, pipe, exception filter or middleware | a gap on every route it runs on that says which one it is. See [below](#guards-pipes-filters-and-middleware). |
| `@ApiResponse({ status })`, `@ApiNotFoundResponse()` | statuses declared in `@nestjs/swagger`, accepted during OpenAPI contract checks |
| `@Body()`, `@Param()`, `@Query()`, `@Headers()`, `@Req()`, `@Session()`, `@UploadedFile()` | which parts of the request the handler reads |

## Guards, pipes, filters and middleware

suss doesn't read what these send yet. It works out which of them run on a route, and leaves a gap on the route for each one:

```
The guard RolesGuard runs before this route's handler and may respond first.
```

A client that handles a status the handler never sends then gets a low-confidence finding that says which guard may send it.

| Where you list it | Which routes get the gap |
|---|---|
| `@UseGuards(RolesGuard)` on a method, a class, or a class it extends | that method, or every route of the class |
| `@Admin()`, a decorator of your own that calls `UseGuards` | the same |
| `app.useGlobalGuards(...)` or `{ provide: APP_GUARD, useClass }` | every route of the application |
| `@Param("id", ParseIntPipe)` | that method |
| `consumer.apply(audit).exclude("health").forRoutes(CatsController)` | the routes it covers. suss reads controllers, paths and `{ path, method }` objects. |
| `app.use(requireLogin)` | every route of the application |
| `app.use("/api/cats", requireLogin)` | the routes under that path, with the global prefix counted in |

A pipe counts only on a method with a parameter it runs on, such as `@Body()`. `ValidationPipe` counts only where the type of an `@Body()`, `@Query()` or `@Param()` parameter is a class, and `DefaultValuePipe` never counts.

When `forRoutes` or `app.use` has a path suss can't read, every route gets the gap.

suss reads `app.use(...)` where the code calls `NestFactory.create`, and in a function or a class that declares the type of `app`, such as `configure(app: INestApplication)`.

## Options

This pack doesn't take a config file. Setting the removed `classDecorators` key in a config file stops the run and points you to a dependency stub.

Project decorators that call `Controller` from `@nestjs/common` work automatically. When a custom controller decorator comes from an external package, declare a stub under `suss/stubs/`:

```yaml
# suss/stubs/acme-http-kit.yaml
package: "@acme/http-kit"
statements:
  - kind: composes-decorator
    export: ApiController
    composes: { module: "@nestjs/common", name: Controller }
```

suss can't see what a decorator from a package does with its arguments. It takes the path from the class, so a prefix the package adds is missing.

## What it can't read

- A route decorator of your own, such as `GetJson(path)` that calls `Get(path)`, isn't matched, and its route is missing.
- `@Param("id")` and `@Query("search")` record that the handler reads path or query parameters, not the individual field names.
- A thrown exception class of your own that extends `HttpException` is recorded as a throw without its status.
- When `@HttpCode(config.created)` or a redirect's status doesn't come to one number, suss records the status as unread, with the text you wrote.
- Middleware from a package, such as `helmet()`, leaves no gap.
- Middleware on an Express app you pass to Nest yourself, as in `new ExpressAdapter(server)`, leaves no gap either.
- A guard that a package's own decorator applies leaves no gap either, since suss has no source for the decorator.
- `ValidationPipe` with `validateCustomDecorators` or `expectedType` checks more parameters than suss counts it on.
- When one run includes multiple Nest apps whose `setGlobalPrefix` calls disagree, suss leaves the prefix off every controller.
- Route methods declared on a base class without `@Controller` aren't discovered on the base class and are missing from the `@Controller` subclass too.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nestjs-rest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
