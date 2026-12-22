# Design of `@suss/framework-graphql-ruby`

The [README](./README.md) lists what this pack reads for Ruby projects using `graphql-ruby`.

## Constant lookup and `root` fallback

`graphqlRubyFramework(options)` configures a `graphqlObjectFields` pattern on `@suss/adapter-ruby` matching subclasses of `DEFAULT_BASE_CLASS_NAMES` (`Types::BaseObject`, `Types::BaseInterface`, `Types::BaseInputObject`, `Types::BaseEnum`, `Types::BaseUnion`, `Types::BaseScalar`) plus any gem base classes supplied by `extends-base` dependency stubs. The ancestry walk halts at `GRAPHQL_RUBY_ROOT_CLASS_NAMES` (`GraphQL::Schema::*`).

When a field delegates via `mutation: Mutations::CancelOrder` or `resolver: Queries::FindOrder`, the Ruby adapter first resolves that constant across all files in the extraction run (allowing mutations and resolvers to live in Rails engines or pack directories outside `app/graphql`). Only when the constant isn't declared in any extracted file does the adapter map the constant path to an underscored file path under `options.root` (`railsUnderscore`). Relative `root` paths resolve against `options.configDirectory` so running `suss` outside the repository root still locates wired classes. The resulting summary points at `resolve` in the wired class's file rather than the `field` line on `MutationType` or `QueryType`.

## Hook wrappers and early exits

Mutations and resolvers execute `ready?`, then `authorized?`, then `resolve`. Each hook definition (including inherited definitions reached through `super`) becomes a separate wrapper summary listed under `metadata.wrappers.applied` on the field, matching how controller `before_action` filters attach.

In `resolverHooks` (`answerIsListHead: true`, `refusalRaises: { "authorized?": "GraphQL::UnauthorizedFieldError" }`):

- A hook path that raises adds a `throw` transition to the field.
- A bare `false` return from `authorized?` adds a `throw` of `GraphQL::UnauthorizedFieldError`, matching `graphql-ruby` runtime behavior.
- A bare `false` or `nil` return from `ready?` resolves the field to `null` without running `resolve`.
- Returning `[false, payload]` (or `return false, payload`) from either hook resolves the field to `payload` and skips `resolve`.

## Return shapes, connections, and errors

Scalar mappings reuse `SCALAR_SHAPES` from `@suss/contract-graphql` (plus Ruby's `Integer` and `GraphQL::Types::*` prefixes) so Ruby resolver contracts and SDL contracts produce identical shapes. Fields and wired classes default to nullable (`nullableByDefault: true`), while list elements default to non-null (`listItemsNullableByDefault: false`) unless written `[Type, null: true]`. A `type` or `null:` option written directly on the `field` call overrides the wired class's declaration.

`CONNECTION_TYPE` and `COLLECTION_TYPE` expand `SomeType.connection_type` and `SomeType.collection_type` (from `graphql-pagination`, with `metadata_type:` defaulting to `CollectionMetadata`) into their generated wrapper records alongside `PageInfo` and `CollectionMetadata` library types. Object return types include one level of field definitions on the summary, while literal `nil` returns narrow to `null` and returned hashes preserve their literal keys. Returning an instance of `GraphQL::ExecutionError` (built inline or via a project helper) records an error path alongside raised exceptions.

## Dataloader sources

The `loaders` entry matches `dataloader.with(SourceClass, ModelConst)` followed by `load`, `load_all`, `request`, or `request_all`, as well as `dataload`, `dataload_all`, `dataload_record`, and `dataload_all_records`. On `dataloader.with(SourceClass, ...)`, the Ruby adapter follows `SourceClass#fetch` as part of the field's call graph. Across both forms, when a model constant is passed and a configured storage pack such as `@suss/framework-activerecord` is active in the same run, it records a read against `ModelConst`; `dataload(SourceClass, id)` with no model constant records nothing.
