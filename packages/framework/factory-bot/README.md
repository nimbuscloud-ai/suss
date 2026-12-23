# @suss/framework-factory-bot

Test helper pack for [factory_bot](https://github.com/thoughtbot/factory_bot) in Ruby.

```sh
suss extract -f rails -f rspec -f factory-bot --intent intent/ -o summaries/code.json
```

Pass `-f factory-bot` alongside `-f rspec` or `-f minitest` so suss types records built with `create`, `build`, or `build_stubbed` and follows method calls on them into your models.

```ruby
# spec/factories/orders.rb
FactoryBot.define do
  factory :order do
    factory :paid_order do
      paid_at { Time.current }
    end
  end
end

# spec/models/order_spec.rb
RSpec.describe Order do
  it "cancels a paid order" do
    order = create(:paid_order)
    order.cancel
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `factory :name` (with optional `class: LineItem`, `class: "LineItem"`, `parent: :order`, or nested `factory` blocks) | maps `:name` to its project Ruby class (`class:`, then `parent:` or the enclosing `factory`, or the camelized factory name honoring Rails inflection acronyms) |
| `create(:name)`, `build(:name)`, `build_stubbed(:name)` (bare or on `FactoryBot`) inside test files | types the returned value as an instance of that factory's class so `order.cancel` resolves to `Order#cancel` in `suss check --intent` and `suss ask` |

## Options

This pack doesn't take any options.

## What it can't read

- List and hash builders (`create_list`, `build_list`, `build_stubbed_list`, `attributes_for`), factory calls outside test files, and factories targeting classes defined only in external gems aren't typed.
- Traits, transient attributes, and `after(:build)` / `after(:create)` callbacks inside factory definitions aren't traced for side effects.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-factory-bot.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
