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
| `resolvers: { ...orderResolvers, ...userResolvers }` or `resolvers: [orderResolvers, userResolvers]` | follows spread, listed and imported resolver objects across modules (plus identity wrappers that return their argument unchanged) |
| `resolvers: makeResolvers()` or `Query: { ...orderQueries(db) }` | the resolvers in the object your function returns |
| `resolvers.Query.order = fn` or `Object.assign(resolvers.Query, orderQueries)`, in any file | the same as a field written in the map |
| `Query: { order: cached(orderResolver) }` | a resolver for `Query.order` without its body, so a client that selects it pairs with it |
| `(parent, args, context, info) => ...` | labels the four positional parameters as `parent`, `args`, `context`, and `info` on the resolver summary |
| `return value`, falling off the end of a resolver, or `throw err` | return values (including default-resolver fallthrough) and thrown errors (`errors[]` on the GraphQL response) |

## Options

This pack doesn't take any options.

## What it can't read

- suss doesn't read the resolvers passed to `makeExecutableSchema(...)`, `addResolversToSchema(...)` or `mergeResolvers([...])`.
- It doesn't read a spread that depends on a condition, such as `...(process.env.BETA ? betaQueries : {})`, or one of an object from a library.
- It doesn't read a whole module that is used as the map or as one of its types, such as `resolvers: { Query }` after `import * as Query from "./query"`.
- An object-form subscription (`{ Subscription: { orderUpdated: { subscribe, resolve } } }`) is recorded without its body.
- `suss check` doesn't validate `args` field reads or `context` method calls.

When suss can't read a part of the map, the summaries say where, and `suss check` lists a field it didn't find under `unchecked.graphqlFields` instead of reporting it. When the server's `typeDefs` are in the run, `check` looks the field up there.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-apollo.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
