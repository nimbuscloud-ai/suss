# @suss/framework-rspec

Test pack for [RSpec](https://rspec.info/) in Ruby.

```sh
suss extract -f rails -f rspec -f factory-bot --intent intent/ -o summaries/code.json
suss check --dir summaries/ --intent intent/
```

Pass `-f rspec` alongside your Ruby application packs (`-f rails`, `-f sidekiq`, `-f graphql-ruby`), a factory pack (`-f factory-bot` or `-f fabrication`) when specs build model records, and `--intent <dir>` so suss extracts only the `*_spec.rb` files listed under `coveredBy` in your PRD documents.

```ruby
RSpec.describe Order do
  let(:order) { create(:paid_order) }

  describe "cancel" do
    it "marks the order cancelled" do
      expect(order.cancel[:status]).to eq("cancelled")
    end
  end
end
```

```yaml
# intent/cancel.prd.yaml
coveredBy: spec/models/order_spec.rb > Order > cancel > marks the order cancelled
about: Order
```

## What suss reads

| You write | suss records |
|---|---|
| `describe`, `context`, `feature`, `example_group` and `it`, `specify`, `example`, `scenario`, `its` in `*_spec.rb` | a test summary named by its group and example titles (`Order > cancel > marks the order cancelled`), tracking calls and target classes across the example |
| `before`, `prepend_before`, `append_before`, `let!`, `subject!`, and referenced `let` or `subject` values | includes eager hooks and referenced lazy builders from the nearest enclosing group, resolving `described_class` and implicit `Order.new` subjects |
| `shared_examples`, `shared_examples_for`, `shared_context` included via `it_behaves_like`, `it_should_behave_like`, `include_examples`, or `include_context` | expands shared examples and hooks into each including group across the read files (nesting under `behaves like <name>` or `it should behave like <name>`) |
| `expect(order).to be_open`, `it { is_expected.to have_items }` | maps predicate matchers (`be_<x>` to `x?`, `have_<x>` to `has_<x>?`) onto the target or `subject` |
| `xit`, `xspecify`, `xexample`, `xscenario`, `xdescribe`, `xcontext`, `xfeature`, `skip`, `pending`, or `:skip` metadata | marks the example as skipped (`coveringTestSkipped` in `suss check --intent`) |
| `allow(...)` / `expect(...)` / `*_any_instance_of(...)` with `receive` or `receive_messages`, `stub_const`, and `instance_double` / `class_double` with `.as_stubbed_const` | records mocked methods and replaced constants (`instance_double` without `.as_stubbed_const` leaves the constant unmocked) and warns `testMissesSubject` when a path reaches `about` only through a mock |

Extracted test summaries answer `suss ask` caller queries and verify PRD `coveredBy` links in `suss check --intent`. `suss init` doesn't add `-f rspec` automatically because running it without `--intent` or `files` walks every `*_spec.rb` file.

## Options

```sh
suss extract -f rails -f rspec=suss.rspec.json
```

```json
{
  "files": ["spec/models/order_spec.rb"]
}
```

`files` (optional) restricts extraction to matching spec file paths (matched by trailing path segments; filled automatically when `--intent` is passed). Any other key stops the run with an unknown-option error.

## What it can't read

- When two groups describing different classes include the same shared group, `described_class` or an overridden `let` with conflicting types inside that shared group is left untyped.
- Examples generated inside a loop (`%w[a b].each { |x| it(x) { ... } }`) or given a non-literal title (or an untitled `it { ... }` block) are extracted once under their raw source text and marked with an unresolved title.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-rspec.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
