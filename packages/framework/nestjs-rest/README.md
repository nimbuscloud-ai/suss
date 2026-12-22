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
| `@Controller("orders")` with `@Get(":id")` | `GET /orders/:id` (and `@Post`, `@Put`, `@Delete`, `@Patch`, `@Options`, `@Head`, plus `@All` as `*`) |
| `app.setGlobalPrefix("api", { exclude })` | `/api` in front of every route on a `NestFactory.create(...)` app, except paths listed in `exclude` |
| `app.enableVersioning(...)`, `@Version("2")`, `@Controller({ version })` | `/v2/...` in the route path under URI versioning (the default), or a shared path under header, media-type, or custom versioning |
| `return value` or reaching the end of a method | a 201 response under `@Post` and 200 under other verbs, overridden by `@HttpCode(204)` or `@HttpCode(HttpStatus.NO_CONTENT)` |
| `throw new NotFoundException()` | the HTTP status for built-in `@nestjs/common` exception classes (404, 400, 401, 403, 409, and others), including throws inside called services |
| `@Res()` / `@Response()` or `@Next()` | Express or Fastify response sends (`res.status(202).json(...)`, `reply.code(202).send(...)`), picked from `@nestjs/platform-express` or `@nestjs/platform-fastify` (`{ passthrough: true }` keeps Nest's return handling) |
| `@ApiResponse({ status })`, `@ApiNotFoundResponse()` | statuses declared through `@nestjs/swagger` decorators for OpenAPI contract checks |
| `@Body()`, `@Param()`, `@Query()`, `@Headers()`, `@Req()`, `@Session()`, `@UploadedFile()` | which parts of the request each handler parameter receives |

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

## What it can't read

- `@Param("id")` and `@Query("search")` record that the handler reads path or query parameters, not the individual field names.
- `throw new HttpException(body, status)` records the throw without extracting `status`. Throw a specific `@nestjs/common` exception class when you want suss to record its status code.
- When one run includes multiple Nest apps whose `setGlobalPrefix` calls disagree, suss leaves the prefix off every controller.
- Controllers split across an abstract base class and a subclass are read as separate units rather than merged.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nestjs-rest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
