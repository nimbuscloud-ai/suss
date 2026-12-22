# @suss/framework-activerecord

Storage pack for [ActiveRecord](https://guides.rubyonrails.org/active_record_basics.html) models in Ruby.

```sh
suss extract -f rails -f activerecord=suss.activerecord.json
```

Pass `-f activerecord=suss.activerecord.json` alongside `-f rails`, `-f graphql-ruby`, `-f sidekiq`, or `-f activejob` to record database queries on your actions, resolvers, and jobs.

```ruby
class Order < ApplicationRecord
  belongs_to :account
  after_commit :notify_warehouse, on: :create
end

class OrdersController < ApplicationController
  def show
    render json: Order.where(account_id: params[:account_id]).find(params[:id])
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `Order.where(account_id: id).first`, `.find_by(email:)`, `.exists?`, `.count` | one read on `Order` per query chain, filtered by the `where` and `find_by` keywords |
| `Order.find(id)` | a read on `Order` filtered by `id`, plus an `ActiveRecord::RecordNotFound` error path (along with `find_by!`, `find_sole_by`, `sole`, `first!`, `last!`, `take!`) |
| `Order.pluck(:name, :email)`, `.pick(...)`, `.select(...)` | a read on `Order` limited to the named columns |
| `Order.create(name: n)`, `.update(...)`, `.save`, `.destroy`, `.upsert`, `.update_all(...)`, `.find_or_create_by(...)` | a write on `Order`, recording keyword arguments as the written columns |
| `Order.create(attrs)` | a write on `Order` without column names when attributes are passed as a variable |
| `Order.create!(...)`, `order.save!`, `order.update!(...)`, `Order.find_or_create_by!(...)` | the same write on `Order`, plus an `ActiveRecord::RecordInvalid` error path |
| `has_many`, `has_one`, `belongs_to`, `has_and_belongs_to_many` | model associations (including inside concerns), resolving `account.orders.find(...)` to `Order` |
| `scope :recent, -> { order(:created_at) }` | a scope method on the model and its subclasses, followed when callers invoke `Order.recent` |
| `before_save :normalize`, `after_commit :notify, on: :create` | runs the callback method as part of `create`, `save`, `update`, and `destroy` summaries (bulk writes like `update_all` skip callbacks) |
| `Order.find_by_sql(...)`, `.count_by_sql(...)`, `ActiveRecord::Base.connection.execute(sql)` | SQL reads and writes per table (plus `select_all`, `exec_query`, and sibling connection calls) |
| `Order.transaction { ... }`, `with_lock`, `create_or_find_by` (and `find_or_create_by` on 7.2+) | a rollback (`raise ActiveRecord::Rollback`) inside the block isn't reported as an error the caller gets |

## Options

```sh
suss extract -f rails -f activerecord=suss.activerecord.json
```

```json
{
  "storageSystem": "postgresql"
}
```

`storageSystem` (`"postgresql"`, `"mysql"`, or `"sqlite"`) is required because Ruby code doesn't declare which database sits behind ActiveRecord. `suss init` reads the `adapter` from `config/database.yml` (or `database.yml.sample`, `.example`, or `.dist`) and writes `suss.activerecord.json` for you. When you pass `-f activerecord` without config, suss leaves the pack out of the run and reports the missing option in [pack health](../../../docs/guides/fix-an-empty-run.md). Any other key in the config file stops the run with an unknown-option error.

## What it can't read

- Block callbacks (`after_commit do ... end`), scopes written with `lambda { ... }` instead of `->`, and scopes chained on a relation (`Order.where(...).recent`) aren't followed.
- Custom inflection rules in `config/initializers/inflections.rb` aren't read unless `-f rails` runs in the same command.
- When two files declare the same model class name, or a receiver could resolve to more than one class, suss skips recording the access rather than guessing.

## More

- [Design notes](./DESIGN.md)
- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-activerecord.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
