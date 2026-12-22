# @suss/framework-nestjs-microservices

Framework pack for [NestJS Microservices](https://docs.nestjs.com/microservices/basics) (`@nestjs/microservices`) handlers in TypeScript.

```sh
suss extract -f nestjs-microservices
```

```ts
import { Controller } from "@nestjs/common";
import { Ctx, EventPattern, MessagePattern, Payload } from "@nestjs/microservices";

@Controller()
export class OrdersController {
  @EventPattern("order.placed")
  handleOrderPlaced(@Payload() event: { orderId: string }) {
    return this.orders.record(event.orderId);
  }

  @MessagePattern("orders.find")
  findOrder(@Payload() id: string, @Ctx() _ctx: unknown) {
    return this.orders.find(id);
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `@EventPattern("order.placed")` on a `@Controller()` class | a message-bus consumer on `order.placed` (resolving string constants as well as string literals) |
| `@MessagePattern("orders.find")` on a `@Controller()` class | a message-bus consumer on `orders.find` tagged with the configured transport |
| `@Payload()` and `@Ctx()` | maps decorated parameters to the message payload and transport context roles |
| `return value` or `throw err` | return values and thrown error paths on the consumer |

## Options

```sh
suss extract -f nestjs-microservices=suss.nestjs-microservices.json
```

```json
{
  "transport": "kafka"
}
```

`transport` (`"nats"`, `"kafka"`, or `"bullmq"`, optional) sets the broker name on discovered consumers and defaults to `"nats"` when omitted, because NestJS connects the broker at bootstrap outside controller files. Any other key stops the run with an unknown-option error.

Project decorators that call `Controller` from `@nestjs/common` work automatically. Setting the removed `classDecorators` key stops the run and points you to a dependency stub under `suss/stubs/` for external wrapper packages:

```yaml
# suss/stubs/acme-service-kit.yaml
package: "@acme/service-kit"
statements:
  - kind: composes-decorator
    export: ServiceController
    composes: { module: "@nestjs/common", name: Controller }
```

## What it can't read

- Object-form patterns such as `@MessagePattern({ cmd: "findOrder" })` record the consumer without a channel name and don't pair by channel.
- `@Payload("orderId")` records that the handler reads the message payload without narrowing to `"orderId"`.
- `ClientProxy.send(...)` and `ClientProxy.emit(...)` producers aren't read, and suss ships no NATS or Kafka producer pack (only BullMQ producers from `-f bullmq` pair when `transport` is `"bullmq"`).
- `@MessagePattern` return values aren't paired back to request-reply callers, and transports other than `"nats"`, `"kafka"`, and `"bullmq"` aren't selectable.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nestjs-microservices.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
