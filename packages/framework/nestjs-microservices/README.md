# @suss/framework-nestjs-microservices

Framework pack for [NestJS Microservices](https://docs.nestjs.com/microservices/basics) (`@nestjs/microservices`) in TypeScript: the handlers, and the messages a client sends to them.

```sh
suss extract -f nestjs-rest -f node -f nestjs-microservices
```

This pack finds the message handlers. It records a message when the code that sends it is a handler, a route or an exported function, or is called by one. Pass `-f nestjs-rest` for the routes and `-f node` for the exported functions.

```ts
import { Controller, Post } from "@nestjs/common";
import { ClientProxy, Ctx, EventPattern, MessagePattern, Payload } from "@nestjs/microservices";

@Controller("checkout")
export class CheckoutController {
  constructor(private readonly client: ClientProxy) {}

  @Post()
  place() {
    return this.client.emit("order.placed", { orderId: "o-1" });
  }
}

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
| `client.emit("order.placed", data)` and `client.send("orders.find", data)` | a send on that channel with `data` as the body, which `suss check` and `suss ask` pair with the handler |

A client is a value typed `ClientProxy`, `ClientKafka` or another of the library's client classes, one built with `new ClientTCP(...)`, or one that `ClientProxyFactory.create(...)` returns.

A wrapper such as `publish(topic, data)` pairs with the handler of each topic its callers pass.

### Wildcards in a pattern

`@MessagePattern("math.*")` also handles `client.send("math.sum", data)`. What a wildcard matches depends on the transport:

| Transport | Wildcards |
|---|---|
| NATS | `*` is one word between dots, `>` is the rest, with at least one word in it |
| MQTT | `+` is one word between slashes, `#` is the rest and can be empty, and `$share/<group>/` in front isn't part of the topic |
| RabbitMQ with `wildcards: true` | `*` is one word between dots, `#` is any number of them, also none |
| Redis with `wildcards: true` | `*` is any text, `?` is one character |
| Kafka, TCP, gRPC | none |

A wildcard has to be a whole word, except on Redis. `math.s*` on NATS is an ordinary channel.

With `"transport": "nats"` in the options, `suss check` pairs the send with the handler. Without the option, suss can't tell which row applies. It then tries all of them, and when one matches it doesn't report the send or the handler, and doesn't count them as compared either.

## Options

```sh
suss extract -f nestjs-microservices=suss.nestjs-microservices.json
```

```json
{
  "transport": "kafka"
}
```

`transport` (`"nats"`, `"kafka"`, or `"bullmq"`, optional) sets the broker name on the handlers and the sends, and defaults to `"nats"` when omitted, because NestJS connects the broker at bootstrap outside controller files. Any other key stops the run with an unknown-option error.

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

- Object-form patterns such as `{ cmd: "findOrder" }` record the handler or the send without a channel name and don't pair by channel. A send to a pattern only known at run time, such as `this.topic`, is recorded as `{topic}` and doesn't pair either. While a run has one, `suss check` gives low confidence to a finding that the other side is missing. It does the same in a service that only sends or only handles messages, since the other side is probably in another repository.
- `suss ask` pairs a send with a handler only when both have the same channel, so it doesn't follow a send into a handler with a wildcard.
- A set of characters in a Redis pattern, such as `user:[ab]`, isn't read as a wildcard.
- `@Payload("orderId")` records that the handler reads the message payload without narrowing to `"orderId"`.
- A method that only NestJS calls, such as a `@Cron()` job or `onModuleInit()`, isn't read, so a message it sends is missing. `suss check` may then report the handler as one that nothing sends to, at high confidence if other code in the project sends messages.
- suss records the body of a send and doesn't yet compare its fields with the ones the handler reads.
- `emitBatch` on a Kafka client isn't read, and suss has no pack for the `nats` or `kafkajs` clients.
- `@MessagePattern` return values aren't paired back to request-reply callers, and transports other than `"nats"`, `"kafka"`, and `"bullmq"` aren't selectable.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nestjs-microservices.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
