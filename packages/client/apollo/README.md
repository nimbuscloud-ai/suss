# @suss/client-apollo

Client pack for [Apollo Client](https://www.apollographql.com/docs/react/) GraphQL operations in TypeScript and JavaScript.

```sh
suss extract -f apollo-client
```

```tsx
import { gql, useQuery } from "@apollo/client";

const GET_ORDER = gql`
  query GetOrder($id: ID!) {
    order(id: $id) {
      id
      total
    }
  }
`;

export function OrderDetails({ id }: { id: string }) {
  const { data } = useQuery(GET_ORDER, { variables: { id } });
  return <div>{data?.order?.total}</div>;
}
```

## What suss reads

| You write | suss records |
|---|---|
| `useQuery(DOC)`, `useLazyQuery`, `useSuspenseQuery`, `useBackgroundQuery`, `useLoadableQuery`, `useMutation`, `useSubscription` | a GraphQL client operation from `@apollo/client` or `@apollo/client/react`, paired against server resolvers or a `suss contract --from graphql` schema |
| `client.query({ query })`, `.mutate({ mutation })`, `.subscribe({ query })` | an imperative GraphQL operation on a local or imported client instance |
| `` gql`...` ``, `.graphql` / `.gql` imports, `TypedDocumentNode`, `${FRAGMENT}` splices | resolves the operation type, name, `$variables`, and selected fields across imports and barrel re-exports |
| generated `gql(...)` tags (`~/__generated__/gql`) or `InMemoryCache({ fragments: createFragmentRegistry(...) })` | resolves bare `...FragmentName` spreads defined elsewhere in the project |
| `function useAppQuery(doc, opts) { return useQuery(doc, opts); }` | one operation summary per calling component (up to three hook hops deep), using that caller's document and `client` option |
| `new ApolloClient({ uri, link })`, `new HttpLink({ uri })`, `createHttpLink({ uri })` | tracks each client's endpoint so operations pair with the matching GraphQL service |

## Options

```sh
suss extract -f apollo-client=suss.apollo.json
```

```json
{
  "clients": {
    "import.meta.env.VITE_GRAPHQL_URL": "storefront-api",
    "https://payments.internal/graphql": "payments-api"
  },
  "operationScopes": [
    { "files": ["src/billing/**"], "workspace": "payments-api" }
  ],
  "unboundClients": "unchecked"
}
```

All options are optional and separate operations when a frontend talks to more than one GraphQL service:

- `clients`: maps each client's `uri` string (or written expression such as `import.meta.env.VITE_GRAPHQL_URL`) to a provider workspace name or a schema path resolved relative to `suss.json`.
- `operationScopes`: maps file globs (first match wins) to a provider workspace for operations that don't pass `{ client }` at the call site.
- `unboundClients`: `"unchecked"` (default) skips checking operations whose client can't be tied to a single service in a multi-endpoint app and lists them in `suss check`; `"pairWithAll"` checks them against every schema serving their root fields, which can report type or field errors against schemas the client never calls.

Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- `client.watchQuery(...)` and cache-reading hooks that don't execute an operation document (such as `useFragment` or `useReadQuery`) aren't discovered.
- `<ApolloProvider client={...}>` isn't read yet. When a project constructs clients for multiple endpoints, bind them with `clients`, `operationScopes`, or `{ client }` on the hook call.
- Runtime string interpolations inside `gql` that can't settle to a fixed field set, or fragment names defined twice with different bodies, leave those selections unchecked.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-apollo-client.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
