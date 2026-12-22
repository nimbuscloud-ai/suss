# @suss/framework-graphql-ruby

Framework pack for [graphql-ruby](https://graphql-ruby.org/) class-based schemas and resolvers in Ruby.

```sh
suss extract -f graphql-ruby=suss.graphql-ruby.json
```

Pass `-f activerecord=suss.activerecord.json` alongside `-f graphql-ruby` to record model and dataloader queries inside your resolvers.

```ruby
module Mutations
  class CancelOrder < GraphQL::Schema::Mutation
    argument :id, ID, required: true
    field :cancelled, Boolean, null: false

    def resolve(id:)
      { cancelled: OrderCanceller.call(id) }
    end
  end
end

module Types
  class MutationType < Types::BaseObject
    field :cancel_order, mutation: Mutations::CancelOrder
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `field :name, String, null: false` on a `Types::Base*` subclass | a GraphQL resolver on that type (named from `graphql_name` or the class name minus `Type`), camelCased unless `camelize: false` |
| `field :cancel_order, mutation: Mutations::CancelOrder` (or `resolver:`) | reads `resolve`, `argument` inputs, and `type` or `field` outputs from the wired class across the extracted files or under `root` |
| `field :total, Integer, resolver_method: :count_all` | reads `count_all` on the type class instead of `total` |
| `def ready?(...)` and `def authorized?(...)` on a `Mutation` or `Resolver` class | wrapper summaries that run before `resolve` (including `super`); literal `false` from `authorized?` raises `GraphQL::UnauthorizedFieldError`, literal `false` or `nil` from `ready?` returns null, and `false, payload` returns `payload` |
| `raise ...` or returning `GraphQL::ExecutionError.new(...)` | error paths on the resolver (including exceptions constructed in a project helper) |
| `Type.connection_type`, `Type.collection_type` | Relay connection (`edges`, `nodes`, `pageInfo`) and `graphql-pagination` collection (`collection`, `metadata`) return shapes |
| `GraphQL::Schema::RelayClassicMutation` subclasses | wraps declared arguments plus optional `clientMutationId` inside a single `input` argument |
| `dataloader.with(Source, Model).load(id)` and `dataload_record(Source, Model, id)` | follows `Source#fetch` on `dataloader.with(...).load*` / `.request*`, and records a read on `Model` across both forms and `dataload*` shortcuts that pass a model when `-f activerecord=suss.activerecord.json` (setting `storageSystem`) is active |

## Options

```sh
suss extract -f graphql-ruby=suss.graphql-ruby.json
```

```json
{
  "root": "app/graphql",
  "camelize": true
}
```

- `root` (required): directory used to find wired `mutation:` and `resolver:` classes that aren't declared in the extracted files, resolved relative to the config file. When you pass `-f graphql-ruby` without config, suss leaves the pack out of the run and reports the missing option in [pack health](../../../docs/guides/fix-an-empty-run.md).
- `camelize` (optional, defaults to `true`): converts snake_case `field` and `argument` symbols to camelCase unless overridden per call with `camelize: false`.

Any other key in the config file stops the run with an unknown-option error. Setting the removed `baseClassNames` key points you to a dependency stub under `suss/stubs/` (which `suss infer stub <gem>` can draft for external base classes):

```yaml
# suss/stubs/acme-graphql.yaml
package: acme-graphql
statements:
  - kind: extends-base
    class: Acme::GraphQL::AuthenticatedObject
    extends: GraphQL::Schema::Object
```

## What it can't read

- `field :order_updated, subscription: Subscriptions::OrderUpdated` discovers the field name without reading `Subscriptions::OrderUpdated`.
- Hook conditions evaluated at runtime (such as `context[:current_user].admin?`) are read as letting `resolve` proceed; only literal `false`, `nil`, `[false, payload]`, or bare `return` stops the field.
- Returned project subclasses of `GraphQL::ExecutionError` aren't treated as errors, and a `raise` inside a helper method called by `resolve` doesn't add a throw to the field.
- `dataload(Source, id)` without a model argument and `dataload_association` record nothing; interface fields are read on the interface without copying onto implementing types; nested object field definitions stop after one level; and types extending an intermediate project base class outside the extracted directory aren't discovered.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-graphql-ruby.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
