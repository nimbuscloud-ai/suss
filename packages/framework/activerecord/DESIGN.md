# Design of `@suss/framework-activerecord`

The [README](./README.md) lists what this pack reads for Ruby projects using ActiveRecord.

## Matching on class ancestry

Ruby methods rarely carry return-type annotations. `@suss/adapter-ruby` matches an ActiveRecord call when three conditions hold:

1. The method name appears in `activeRecordStorage` (`reads` or `writes`).
2. The class behind the receiver reaches `ActiveRecord::Base` through project superclasses (such as `ApplicationRecord`) and included concern modules, including reopened classes written without repeating `< ApplicationRecord`.
3. The project doesn't define a method of that name on the receiver's class hierarchy (if it does, the reach walk follows the project's own method body instead).

Checking `ActiveRecord::Base` ancestry also scopes `classBody` declarations (`has_many`, `has_one`, `belongs_to`, `has_and_belongs_to_many`, `scope`, and lifecycle callbacks) to database models and concerns, ignoring serializers or presenters that happen to define a `has_many` macro.

## Lazy relation builders, `givesBack`, and single-effect chains

- **Relation builders as reads**: `where`, `order`, `joins`, `includes`, and sibling `RETURNS_A_RELATION` calls build an `ActiveRecord::Relation` lazily without hitting the database until rows are enumerated. Including them in `reads` ensures a helper like `Account.where(handle: handle)` still records a read on `Account` even when enumeration happens in the caller.
- **One effect per chain**: `Order.where(account_id: id).order(:created_at).first` collapses to a single `storage-access` effect at the outermost ActiveRecord call in the chain (`first` makes it a read; `update_all` at the end of `Order.where(...).update_all(...)` makes it a write), collecting selector keywords from every read step along the chain. A write passed a variable rather than keyword arguments (`Order.create(attrs)`) records `fields: []` as a complete result without a gap.
- **`givesBack` vs `reads` and `writes`**: `givesBack` tells the Ruby resolution rules which calls return a model instance or relation so chained calls (`Order.find(id)&.ship!`) resolve on `Order`. `new` and `build` are in `givesBack` without being in `reads` or `writes` because instantiating a Ruby object doesn't query the database. `update_all` is in `writes` without `givesBack` because it returns a row count. `find_or_create_by` and `create_or_find_by` are classified under `writes` because inserting a row is the stronger boundary claim.

## Rollback suppression and `Gemfile.lock` versioning

`ActiveRecord::Base.transaction` rescues `ActiveRecord::Rollback` internally and returns without propagating the exception to `rescue_from` handlers or callers. `ACTIVE_RECORD_SUPPRESSING_CALLS` declares the same suppression for `transaction`, `with_lock`, `with_transaction_returning_status`, `create_or_find_by`, and `create_or_find_by!` (plus project helpers that yield inside `transaction`).

Before ActiveRecord 7.2, `find_or_create_by` and `find_or_create_by!` yielded their block to `create` outside a transaction; starting in 7.2 they delegate to `create_or_find_by` inside a transaction and only run the block when creating (`runsBlock: "sometimes"`). `@suss/adapter-ruby` checks the `activerecord` version in `Gemfile.lock`, degrading confidence on a rescued `Rollback` inside `find_or_create_by` when `Gemfile.lock` isn't present.

## Associations, concerns, and callbacks

- **Inflections and concerns**: association targets use `class_name:` when passed, and otherwise inflect the association name with ActiveSupport's built-in rules (checking custom `config/initializers/inflections.rb` rules first whenever `-f rails` is in the same run). `ACTIVE_SUPPORT_BODY_BLOCKS` marks `included do` (in modules) and `with_options do` as class-body blocks so concern associations, scopes, and callbacks work even in runs without `-f rails`.
- **Callbacks**: `EVENT_OF` maps non-bulk write methods (`create`, `save`, `update`, `destroy`, `touch`, and `!` variants) to `create`, `update`, and `destroy` events, narrowed by `on:` on `before_*`, `around_*`, `after_*`, and `after_*_commit` registrations. `upsert` and the bulk SQL writers (`insert_all`, `update_all`, `delete_all`) are omitted from `EVENT_OF` because ActiveRecord doesn't run model callbacks on them. Triggered callbacks attach as invocations on the method performing the write rather than becoming standalone units. `STEPS` lists the registering calls in the order ActiveRecord runs them, and the invocations come in that order.

## Programmatic composition and vocabulary

`withActiveRecord(pack, options)` merges ActiveRecord's `storage`, `classBodies`, `bodyBlocks`, `rawSql`, and `suppressingCalls` into another `RubyPack` (such as `@suss/framework-graphql-ruby` or `@suss/framework-rails`). Every hardcoded ActiveRecord method and constant name is tracked against upstream Rails sources in [`vocabulary.json`](./vocabulary.json).
