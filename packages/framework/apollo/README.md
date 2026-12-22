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
| `resolvers: { ...orderResolvers, ...userResolvers }` | follows spread and imported resolver objects across modules (plus identity wrappers that return their argument unchanged) |
| `(parent, args, context, info) => ...` | labels the four positional parameters as `parent`, `args`, `context`, and `info` on the resolver summary |
| `return value`, falling off the end of a resolver, or `throw err` | return values (including default-resolver fallthrough) and thrown errors (`errors[]` on the GraphQL response) |

## Options

This pack doesn't take any options.

## What it can't read

- Schema-first setups wired through `makeExecutableSchema(...)` or `addResolversToSchema(...)` aren't discovered.
- A resolver map returned by a function call (`resolvers: makeResolvers()`, `{ ...typed() }`, `Query: typeMap()`, or `mergeResolvers([...])`) isn't followed unless the function returns its argument unchanged.
- Object-form subscription resolvers (`{ Subscription: { orderUpdated: { subscribe, resolve } } }`) aren't discovered, and `suss check` doesn't validate `args` field reads or `context` method calls.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-apollo.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
