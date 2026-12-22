# @suss/framework-activerecord

Storage pack for [ActiveRecord](https://guides.rubyonrails.org/active_record_basics.html) models in Ruby.

```sh
suss extract -f rails -f activerecord=suss.activerecord.json
```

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
| `Order.find(id)`, `.find_by(email:)`, `.where(...)`, `.first`, `.exists?`, `.count` | one read per query chain on `Order` (matching any class whose ancestry reaches `ActiveRecord::Base`), using `where` / `find_by` keywords and primary-key `id` lookups as the selector |
| `Order.pluck(:name, :email)`, `.pick(...)`, `.select(...)` | a read recording the named symbol columns as fields |
| `Order.create(name: n)`, `.update(...)`, `.save`, `.destroy`, `.upsert`, `.update_all(...)`, `.find_or_create_by(...)` | a write on `Order` with keyword arguments as written fields (plus `ActiveRecord::RecordNotFound` and `ActiveRecord::RecordInvalid` raises on `find` and `!` methods) |
| `has_many`, `has_one`, `belongs_to`, `has_and_belongs_to_many` | model associations (including inside `included do` and `with_options do` blocks), resolving `account.orders.find(...)` to `Order` |
| `scope :recent, -> { order(:created_at) }` | a callable scope on the model and its subclasses, followed like a class method |
| `before_save :normalize`, `after_commit :notify, on: :create`, and sibling callbacks | calls from non-bulk writes (`create`, `save`, `update`, `destroy`) into the model's callback methods |
| `Order.find_by_sql(...)`, `.count_by_sql(...)`, `ActiveRecord::Base.connection.execute(sql)` | SQL reads and writes parsed per table (along with `select_all`, `exec_query`, and sibling connection methods), treating `?` as a bind placeholder |
| `Order.transaction { ... }`, `with_lock`, `create_or_find_by` (and `find_or_create_by` on 7.2+) | blocks that rescue `ActiveRecord::Rollback` without letting it escape |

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

- Pass `-f activerecord=...` alongside `-f rails`, `-f graphql-ruby`, `-f sidekiq`, or `-f activejob`. ActiveRecord calls attach to enclosing actions, resolvers, or jobs rather than creating units themselves.
- Block callbacks (`after_commit do ... end`), scopes written with `lambda { ... }` instead of `->`, and scopes chained on a relation (`Order.where(...).recent`) aren't followed.
- Custom inflection rules in `config/initializers/inflections.rb` only apply when `-f rails` runs in the same command.
- When two files declare the same model class name, or a receiver could resolve to more than one class, suss skips recording the access rather than guessing.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-activerecord.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
