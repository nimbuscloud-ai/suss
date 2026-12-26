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
| `ParseIntPipe`, `ValidationPipe` or another pipe from `@nestjs/common` | the status it sends for a value it turns away. See [below](#the-pipes-in-nestjscommon). |
| a guard of your own, `AuthGuard("jwt")` or `ThrottlerGuard` | the statuses it sends, on every route it runs on. See [below](#guards). |
| an interceptor, exception filter or middleware, or a pipe of your own | a gap on every route it runs on that says which one it is. See [below](#filters-interceptors-middleware-and-pipes-of-your-own). |
| `@ApiResponse({ status })`, `@ApiNotFoundResponse()` | statuses declared in `@nestjs/swagger`, accepted during OpenAPI contract checks |
| `@Body()`, `@Param()`, `@Query()`, `@Headers()`, `@Req()`, `@Session()`, `@UploadedFile()` | which parts of the request the handler reads |

## The pipes in `@nestjs/common`

```ts
@Get(":id")
one(@Param("id", new ParseIntPipe({ errorHttpStatusCode: 422 })) id: number) {}
```

This route sends a 422 when `id` isn't an integer, and suss records that beside what the handler sends.

| You write | suss records |
|---|---|
| `ParseIntPipe`, `ParseFloatPipe`, `ParseBoolPipe`, `ParseUUIDPipe`, `ParseEnumPipe`, `ParseArrayPipe`, `ParseDatePipe` | a 400 |
| `ParseFilePipe`, or `ParseFilePipeBuilder` and its `build()` | a 400 for a missing file and one for a file that fails a validator |
| `ValidationPipe` | a 400 where an `@Body()`, `@Query()` or `@Param()` parameter has a class for its type, and a field of that class has a class-validator rule |
| `errorHttpStatusCode` in the options | that status in place of the 400 |
| `exceptionFactory` in the options | a response whose status is unread |
| `DefaultValuePipe` | nothing, since it never turns a value away |

The pipe can be on the parameter, the method, the class or the whole application, in the ways listed [below](#which-routes-they-run-on). suss reads these pipes for NestJS 8 to 12. On any other version they leave a gap.

`ValidationPipe` doesn't check a parameter typed `CreateCat | null` when `strictNullChecks` is on, because TypeScript then writes `Object` as its type. suss leaves out the 400 there. An optional `cat?: CreateCat` is checked either way.

When suss can't tell what a pipe does, its status is low confidence and the reason says why. That happens when:

- the options come from code suss can't read
- a class has only decorators from a package suss doesn't know
- a class is declared in a `.d.ts` file, where TypeScript writes no decorators
- a parameter's type is `CreateCat | null` and the tsconfig doesn't say whether `strictNullChecks` is on

## Guards

```ts
@Injectable()
export class RolesGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const { user } = context.switchToHttp().getRequest();
    if (!user) throw new UnauthorizedException();
    return user.role === "admin";
  }
}
```

A route behind this guard can send a 401 or a 403 before its handler runs, and suss records both on the route.

| In `canActivate` | suss records |
|---|---|
| `return false`, or a value that can be false, or a promise or an observable of one | a 403 |
| `throw new UnauthorizedException()`, also in a service it calls | that status |
| `return true` on every path | nothing |
| a returned value suss can't read, or one the application passes to the guard, such as the `true` in `@UseGuards(FlagGuard(true))` | a 403 at low confidence |
| `context.getHandler()` or `context.getClass()` | its statuses at low confidence. A guard uses these to let a route through because of a decorator such as `@Public()`, and suss doesn't read that yet. |
| `getResponse()`, or `super.canActivate(context)` of a package's class | what it returns and throws, and a gap, since it can send something else too |

suss also knows two guards that NestJS publishes in packages of their own:

| You write | suss records |
|---|---|
| `AuthGuard("jwt")` from `@nestjs/passport` 7 to 12 | a 401, and a gap, since a passport strategy can redirect the request or throw an error of its own |
| `ThrottlerGuard` from `@nestjs/throttler` 2 to 6 | a 429, at low confidence on a route with `@SkipThrottle()` |

Any other guard from a package leaves a gap. So does a class of yours that extends one and doesn't write `canActivate`, such as `class JwtAuthGuard extends AuthGuard("jwt")`.

## Filters, interceptors, middleware and pipes of your own

suss doesn't read what these send yet. It works out which of them run on a route, and leaves a gap on the route for each one:

```
The pipe TrimPipe runs before this route's handler and may respond first.
```

A client that handles a status the handler never sends then gets a low-confidence finding that says which pipe may send it.

Middleware from a package goes by the same list as in the Express pack. `rateLimit()` gives a route its 429, `helmet()` leaves nothing on it, and a package that isn't on the list leaves a gap.

## Which routes they run on

| Where you list it | Which routes it runs on |
|---|---|
| `@UseGuards(RolesGuard)` on a method, a class, or a class it extends | that method, or every route of the class |
| `@Admin()`, a decorator of your own that calls `UseGuards` | the same |
| `app.useGlobalGuards(...)` or `{ provide: APP_GUARD, useClass }` | every route of the application |
| `@Param("id", TrimPipe)` | that method |
| `consumer.apply(audit).exclude("health").forRoutes(CatsController)` | the routes it covers. suss reads controllers, paths and `{ path, method }` objects. |
| `app.use(requireLogin)` | every route of the application |
| `app.use("/api/cats", requireLogin)` | the routes under that path, with the global prefix counted in |

A pipe counts only on a method with a parameter it runs on, such as `@Body()`.

When `forRoutes` or `app.use` has a path suss can't read, the middleware counts for every route.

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
- Middleware on an Express app you pass to Nest yourself, as in `new ExpressAdapter(server)`, leaves no gap.
- A guard that a package's own decorator applies leaves no gap either, since suss has no source for the decorator.
- A class of your own that extends one of NestJS's pipes leaves a gap, like any other pipe of yours.
- A route behind a guard that turns every request away still lists what its handler sends.
- When a guard throws an error that isn't an `HttpException`, suss records the throw without the 500 NestJS sends for it. It does the same for a handler.
- `PickType(CreateCat, ["name"])` and `OmitType` count as having a rule when any field of `CreateCat` has one, even if that field isn't in the new class.
- When one run includes multiple Nest apps whose `setGlobalPrefix` calls disagree, suss leaves the prefix off every controller.
- Route methods declared on a base class without `@Controller` aren't discovered on the base class and are missing from the `@Controller` subclass too.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nestjs-rest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
