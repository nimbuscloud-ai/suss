# @suss/framework-nestjs-graphql

Framework pack for [NestJS GraphQL](https://docs.nestjs.com/graphql/quick-start) (`@nestjs/graphql`) resolvers in TypeScript.

```sh
suss extract -f nestjs-graphql
```

```ts
import { Args, Mutation, Parent, Query, ResolveField, Resolver } from "@nestjs/graphql";

@Resolver(() => Order)
export class OrdersResolver {
  @Query(() => Order)
  findOrder(@Args("id") id: string) {
    return this.orders.find(id);
  }

  @Mutation(() => Order)
  cancelOrder(@Args("id") id: string) {
    return this.orders.cancel(id);
  }

  @ResolveField(() => Customer)
  customer(@Parent() order: Order) {
    return this.customers.find(order.customerId);
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `@Query(...)`, `@Mutation(...)`, `@Subscription(...)` on a `@Resolver(...)` class | a GraphQL resolver on the root `Query`, `Mutation`, or `Subscription` type (regardless of any parent type passed to `@Resolver(...)`) |
| `@ResolveField(...)` on `@Resolver(() => Order)` | a GraphQL field resolver on `Order` |
| `@Query("lookupOrder")`, `@Query(() => Order, { name: "lookupOrder" })` | `lookupOrder` as the GraphQL field, also when a constant contains the name or the options. Without one, the field is the method's name |
| `@ObjectType("Order") class OrderModel`, with `@Resolver(() => OrderModel)` | `Order` as the type, and the same for `@InterfaceType("Order")`. Without a name, the type is the class's name |
| `@Args()`, `@Parent()`, `@Context()`, `@Info()` | maps each decorated parameter to its GraphQL input role |
| `return value`, falling off the end of a method, or `throw err` | return values and thrown exceptions (`errors[]` on the GraphQL response) |

## Options

This pack doesn't take a config file. Setting the removed `classDecorators` key in a config file stops the run and points you to a dependency stub; any other key stops the run with an unknown-option error.

Project decorators that call `Resolver` from `@nestjs/graphql` work automatically. When a custom resolver decorator comes from an external package, declare a stub under `suss/stubs/`:

```yaml
# suss/stubs/acme-graphql-kit.yaml
package: "@acme/graphql-kit"
statements:
  - kind: composes-decorator
    export: TenantResolver
    composes: { module: "@nestjs/graphql", name: Resolver }
```

## What it can't read

- `@Args("id")` records that the resolver reads `args`, not the individual argument name `"id"`. Custom parameter decorators built with `createParamDecorator(...)` aren't mapped.
- `@ResolveField()` on a bare `@Resolver()` without a parent type argument records a resolver without a parent type and doesn't pair.
- When the name a decorator gives a field or a type doesn't come to one string, such as `@Query(process.env.FIELD)`, suss records the resolver without that part. It doesn't pair.
- Resolver methods declared on an abstract base class without `@Resolver()` aren't discovered on the base class or inherited onto `@Resolver()` subclasses.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-nestjs-graphql.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
