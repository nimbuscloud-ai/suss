# @suss/framework-fabrication

Test helper pack for [Fabrication](https://fabricationgem.org/) in Ruby.

```sh
suss extract -f rails -f rspec -f fabrication --intent intent/ -o summaries/code.json
```

Pass `-f fabrication` alongside `-f rspec` or `-f minitest` so suss types records built with `Fabricate` and follows method calls on them into your models.

```ruby
# spec/fabricators/shipment_fabricator.rb
Fabricator(:shipment) do
  carrier "ups"
end

Fabricator(:express_shipment, from: :shipment) do
  priority "overnight"
end

# spec/models/shipment_spec.rb
RSpec.describe Shipment do
  let(:shipment) { Fabricate(:express_shipment) }

  it "dispatches an express shipment" do
    expect(shipment.dispatch!).to eq(true)
  end
end
```

## What suss reads

| You write | suss records |
|---|---|
| `Fabricator(:name)` (with optional `class_name: LineItem`, `class_name: "LineItem"`, or `from: :parent`) | maps `:name` to its project Ruby class (`class_name:`, then the parent fabricator or class in `from:`, or the camelized fabricator name honoring Rails inflection acronyms) |
| `Fabricate(:name)`, `Fabricate.build(:name)`, `Fabricate.create(:name)` inside test files | types the returned value as an instance of that fabricator's class so `shipment.dispatch!` resolves to `Shipment#dispatch!` in `suss check --intent` and `suss ask` |

## Options

This pack doesn't take any options.

## What it can't read

- Multi-record and hash builders (`Fabricate.times`, `Fabricate.build_times`, `Fabricate.attributes_for`), `Fabricate` calls outside test files, and fabricators targeting classes defined only in external gems aren't typed.
- Transients and lifecycle callbacks (`before_validation`, `after_build`, `after_create`) inside `Fabricator` blocks aren't traced for side effects.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-fabrication.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
