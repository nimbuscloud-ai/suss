# @suss/contract-graphql

Contract readers for [GraphQL](https://graphql.org/) SDL schemas (`--from graphql`) and committed `.graphql` / `.gql` operation documents (`--from graphql-documents`).

```sh
suss contract --from graphql schema.graphql -o summaries/schema.json
suss contract --from graphql-documents src/queries -o summaries/operations.json
suss check --dir summaries/
```

```graphql
# schema.graphql
type Order {
  id: ID!
  total: Int!
}

type Query {
  order(id: ID!): Order
}
```

```graphql
# src/queries/getOrder.graphql
query GetOrder($id: ID!) {
  order(id: $id) {
    id
    total
  }
}
```

## What suss reads

| You write | suss records |
|---|---|
| `Query`, `Mutation`, and `Subscription` fields in an SDL file (`--from graphql`, including `extend type`) | one provider resolver summary per root field (`gql:Query.order`) with typed arguments, return record definitions, a `GraphQLError` error path, and a companion schema summary storing the SDL |
| `.graphql` and `.gql` files or directories (`--from graphql-documents`, skipping `node_modules`) | one client operation summary per query, mutation, or subscription, recording `$variable` inputs, the operation document, and the merged selection shape |
| `...OrderFields` fragment spreads across `.graphql` / `.gql` files | inlines fragment definitions across all files read in the command, or records a gap on the summary when a fragment is missing, cyclic, or defined in multiple files |

Schema summaries pair against operation documents (`--from graphql-documents`), GraphQL client packs (`-f apollo-client`), and server resolver packs (`-f apollo`, `-f nestjs-graphql`, `-f graphql-ruby`) in `suss check`, and answer `suss ask 'what calls gql:Query.order'` and `suss ask 'what reads gql:Query.order'`.

## Options

On the CLI, `suss contract --from graphql <file>` and `suss contract --from graphql-documents <file-or-dir>` accept `-o <file>` and `--allow-empty`. From Node:

- `graphqlSdlFileToSummaries(filepath, { source?, recognition?, transport?, projectRoot? })` and `graphqlSdlToSummaries(sdl, options)` default `recognition` to `"graphql"` and `transport` to `"http-graphql"`.
- `graphqlDocumentsPathToSummaries(path, { recognition?, transport?, rootDir?, projectRoot?, onFolderNotListed? })` and `graphqlDocumentsToSummaries(sources, options)` default `recognition` to `"graphql-documents"`. `onFolderNotListed` is called with each folder the system doesn't let suss list.

## What it can't read

- `--from graphql` emits boundary summaries only for root fields on `Query`, `Mutation`, and `Subscription`, not field-level resolvers on nested object types such as `Order.customer`.
- Directives, union or interface runtime resolution, and custom scalar validation rules (beyond named type references) aren't modeled.
- Passing a single operation file to `--from graphql-documents` instead of its directory leaves fragment spreads defined in sibling files unexpanded (with a gap on the summary), and unparseable `.graphql` files in a directory walk are skipped silently.

## More

- [Design notes](./DESIGN.md)
- [Contract sources](../../../docs/packs/contract-sources.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-contract-graphql.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
