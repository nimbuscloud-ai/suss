# Design of `@suss/contract-graphql`

The [README](./README.md) lists what the `graphql` and `graphql-documents` readers produce.

## Schema document linkage and type shapes

`graphqlSdlToSummaries` emits one `library` summary (with `boundaryBinding: null` and `metadata.graphql.schemaSdl`) alongside one `resolver` summary per root field on `Query`, `Mutation`, and `Subscription` (merging `extend type` blocks). Every resolver summary carries `metadata.sourceDocument.label` matching the schema document summary plus `definitions` populated by `typeDefinitionsIn` for all object, interface, and input types in the SDL.

Built-in scalars map via `SCALAR_SHAPES` (`String` and `ID` to `text`, `Int` and `Float` to `number`, `Boolean` to `boolean`), lists become `array` shapes, and other named types become `{ type: "ref", name }`. `declaredValueTypes` separately exposes enums, unions, and custom scalars for `suss map`. `@suss/contract-appsync` reuses `loadSdlFile` and `SCALAR_SHAPES` for AppSync CloudFormation templates.

## Operation inlining and naming

`graphqlDocumentsToSummaries` indexes `FragmentDefinitionNode` declarations across all parsed files before building `client` summaries. Fragment spreads are inlined directly into `metadata.graphql.document` (the same metadata slot used by `@suss/adapter-typescript` for `gql` tagged templates) so the checker's GraphQL pairing pass evaluates file-based and inline operations identically.

Missing spreads, cyclic fragment references, and duplicate fragment names across files stay unexpanded (or take the first definition in read order for duplicates) and attach an `unreadOutcome` gap to the operation summary. Anonymous operations are named `<relative-file>:<operationType>`, and duplicate operation names receive `#2`, `#3` suffixes so transition IDs remain distinct.
