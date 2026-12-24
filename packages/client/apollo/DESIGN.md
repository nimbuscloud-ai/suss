# Design of `@suss/client-apollo`

The [README](./README.md) lists what this pack reads for `@apollo/client` callers.

## Document and fragment resolution

`apolloClientPack` declares `graphqlHookCall` and `graphqlImperativeCall` discovery rules (`protocol: "http"`), delegating document resolution to `@suss/adapter-typescript`.

The adapter resolves the document argument through the resolution fact layer across module imports, aliases, and re-exporting barrels:

- **Supported spellings**: inline `` gql`...` `` tags and `gql(...)` calls, named constants holding either, `.graphql` and `.gql` file imports, and generated `TypedDocumentNode<Result, Vars>` object literals from `graphql-codegen`. Template `${...}` interpolations splice referenced fragment documents or shared field-list strings into the parent document.
- **Fallbacks and gaps**: when the document body can't be settled (for example, a runtime variable interpolation), the operation type and name fall back to `TypedDocumentNode<Result, Vars>` type arguments and then to the hook or method kind, recording the reason under `metadata.graphql.unresolvedDocument`. Unresolved fragment spreads are listed under `metadata.graphql.unresolvedFragments`.
- **Generated `gql` preset vs library tags**: documents built with a project's generated `graphql-codegen` client-preset tag (such as `~/__generated__/gql`) resolve bare `...FragmentName` spreads from every tagged document and `.graphql` / `.gql` file in the project, matching codegen's build-time lookup. Documents built with `@apollo/client` or `graphql-tag` only resolve fragments included in the document itself or registered through `InMemoryCache({ fragments: createFragmentRegistry(...) })`. A spread takes the definition from the package it is written in, the nearest folder with a `package.json`. If that package doesn't define the fragment, it takes another package's. If two files of the package define the same name with different bodies, or it has none and the other packages disagree, no definition is used and the name is recorded in `metadata.graphql.ambiguousFragments`. A definition in test code counts only for a query in test code, or when no other file defines the name.
- **Inputs**: summary inputs are extracted from `$variables` in the operation header (`role: "variable"`) rather than the runtime `variables: { ... }` option object.

## Project wrapper hooks

Frontends commonly wrap Apollo's hooks in a shared helper (such as `useAppQuery(doc, opts)`) to pick a client or attach telemetry. When a project hook forwards its document parameter to one of `DOCUMENT_HOOKS`, the adapter expands it into one client summary per caller (up to three hook levels deep) recorded in the calling component's own file so `operationScopes` matches the caller's path.

When a caller sits outside the extraction run or passes the document through an indirection the fact layer doesn't trace, the wrapper hook retains a separate summary whose `metadata.graphql.unresolvedDocument.reason` records how many callers were resolved and how many weren't.

## Multi-service client routing

`graphqlClients` inspects `ApolloClient`, `HttpLink`, and `createHttpLink` constructions for `uri` (and `link` on `ApolloClient`). At each hook call (`{ client }` at argument 1) or imperative `client.query(...)` receiver, the adapter binds caller parameters through wrapper hooks before evaluating which client instance was selected (for example `const client = nextGen ? appSyncClient : railsClient`), recording `metadata.graphql.client` with `chosenAtCall: true`.

- When `clients` or `operationScopes` binds the operation to a provider workspace or schema path, pairing restricts the operation to that service.
- Without an explicit binding, if the project constructs only one distinct client endpoint, operations pair normally against the GraphQL providers in the run.
- If the project constructs clients for multiple endpoints and a call's client could resolve to more than one (such as a runtime feature-flag ternary or a React context), `unboundClients: "unchecked"` (the default) records `metadata.graphql.unresolvedClient` and reports the operation as unchecked in `suss check` rather than pairing against the wrong schema. Setting `unboundClients: "pairWithAll"` pairs against every schema serving the root fields and emits an `ambiguousProvider` warning.
