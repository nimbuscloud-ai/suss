# @suss/framework-minitest

Test pack for [Minitest](https://github.com/minitest/minitest) and Rails `ActiveSupport::TestCase` suites in Ruby.

```sh
suss extract -f rails -f minitest -f factory-bot --intent intent/ -o summaries/code.json
suss check --dir summaries/ --intent intent/
```

Pass `-f minitest` alongside your Ruby application packs (`-f rails`, `-f activejob`, `-f sidekiq`), a factory pack (`-f factory-bot` or `-f fabrication`) when tests build records with factories, and `--intent <dir>` so suss extracts only the `*_test.rb` files listed under `coveredBy` in your PRD documents.

```ruby
class OrderTest < ActiveSupport::TestCase
  setup do
    @order = create(:paid_order)
  end

  test "marks the order cancelled" do
    assert_equal "cancelled", @order.cancel[:status]
  end
end
```

```yaml
# intent/cancel.prd.yaml
coveredBy: test/models/order_test.rb > OrderTest > test_marks_the_order_cancelled
about: Order
```

## What suss reads

| You write | suss records |
|---|---|
| subclasses of `Minitest::Test`, `ActiveSupport::TestCase`, or Rails' built-in `*::TestCase` / `ActionDispatch::IntegrationTest` classes in `*_test.rb` | discovers test classes directly or through project base classes |
| `def test_*` or `test "marks cancelled" do ... end` | a test summary named `<Class> > test_<slug>` (converting spaces in `test "..."` descriptions to underscores), tracking calls and target classes |
| `setup do ... end`, `def setup`, and `def before_setup` on the test class | includes the class's setup calls in each test's call path while filtering out Minitest `assert*`, `refute*`, `must_*`, `wont_*`, and `flunk` assertions |
| an unconditional `skip` statement in the test body | marks the test as skipped (`coveringTestSkipped` in `suss check --intent`), while keeping tests whose `skip` sits inside a conditional or `begin` block |
| `Order.stub(:cancel, ...)` and Mocha's `Order.stubs(:cancel)` / `Order.expects(:cancel)` | records stubbed methods on the target class and warns `testMissesSubject` when a test reaches `about` only through a stub |

Extracted test summaries answer `suss ask` caller queries and verify PRD `coveredBy` links in `suss check --intent`. `suss init` doesn't add `-f minitest` automatically because running it without `--intent` or `files` walks every `*_test.rb` file.

## Options

```sh
suss extract -f rails -f minitest=suss.minitest.json
```

```json
{
  "files": ["test/models/order_test.rb"]
}
```

`files` (optional) restricts extraction to matching test file paths (matched by trailing path segments; filled automatically when `--intent` is passed). Any other key stops the run with an unknown-option error.

## What it can't read

- `setup` blocks and `def setup` methods defined on a project parent class that the test class inherits from aren't included in the subclass's tests.
- Rails YAML fixture accessors (such as `orders(:one)`), `Minitest::Spec` (`describe` / `it`), and `test "..."` blocks whose name depends on a runtime or loop variable (`test "case #{n}"`) aren't resolved.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-minitest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
