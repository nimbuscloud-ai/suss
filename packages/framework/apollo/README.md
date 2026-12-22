# @suss/framework-apollo

Framework pack for [Apollo Server](https://www.apollographql.com/docs/apollo-server/) GraphQL resolvers in TypeScript and JavaScript.

```sh
suss extract -f apollo
```

```ts
import { ApolloServer } from "@apollo/server";

const typeDefs = `#graphql
  type Order { id: ID!, total: Int! }
  type Query { order(id: ID!): Order }
`;

export const server = new ApolloServer({
  typeDefs,
  resolvers: {
    Query: {
      order: (_parent, { id }, context) => context.orders.find(id),
    },
  },
});
```

## What suss reads

| You write | suss records |
|---|---|
| `new ApolloServer({ resolvers: { Query: { order: fn } } })` | a GraphQL resolver for `Query.order` (and every type and field in `resolvers`, across `@apollo/server`, `apollo-server`, and `apollo-server-express`) |
| `resolvers: { ...orderResolvers, ...userResolvers }` | follows spread and imported resolver objects across modules (including project helpers that return a resolver object) |
| `(parent, args, context, info) => ...` | maps the four positional parameters so `suss check` distinguishes `args` reads from `context` calls |
| `return value`, falling off the end of a resolver, or `throw err` | return values (including default-resolver fallthrough) and thrown errors (`errors[]` on the GraphQL response) |

## Options

This pack doesn't take any options.

## What it can't read

- Schema-first setups wired through `makeExecutableSchema(...)` or `addResolversToSchema(...)` aren't discovered.
- Resolver maps built by an external library helper (such as `mergeResolvers([...])` from `@graphql-tools/merge`) aren't followed.
- Object-form subscription resolvers (`{ Subscription: { orderUpdated: { subscribe, resolve } } }`) aren't discovered; only function properties in `resolvers` are read.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-apollo.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
