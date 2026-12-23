# @suss/framework-pytest

Test pack for [pytest](https://docs.pytest.org/) (and `unittest.TestCase` suites) in Python.

```sh
suss extract -f fastapi -f pytest --intent intent/ -o summaries/code.json
suss check --dir summaries/ --intent intent/
```

Pass `-f pytest` alongside your Python application packs (`-f fastapi`, `-f flask-restx`, `-f celery`, `-f sqlalchemy`) and `--intent <dir>` so suss extracts only the test files listed under `coveredBy` in your PRD documents.

```python
from app.orders import cancel_order

class TestCancel:
    def test_marks_the_order_cancelled(self):
        assert cancel_order("o-1")["status"] == "cancelled"
```

```yaml
# intent/cancel.prd.yaml
coveredBy: tests/test_orders.py::TestCancel::test_marks_the_order_cancelled
about: cancel_order
```

## What suss reads

| You write | suss records |
|---|---|
| `def test_*` functions, `Test*` classes, and `unittest.TestCase` or `IsolatedAsyncioTestCase` subclasses in `test_*.py` and `*_test.py` | a test summary per collected test (`TestCancel > test_marks_the_order_cancelled`), matched against pytest `::` node IDs (including parametrized suffixes such as `test_refund[card]`) |
| `@pytest.fixture` (including `name=` and `autouse=True`) and `@pytest.mark.usefixtures(...)` | resolves fixtures across the test class, module, and ancestor `conftest.py` files, counting calls inside fixtures toward what the test reaches |
| `setup_module`, `setup_function`, `setup_class`, `setup_method`, and `unittest` `setUpClass`, `setUp`, `asyncSetUp` | includes setup calls (including `setUp*` inherited from project `TestCase` base classes) in the test's call path |
| `@pytest.mark.skip`, `skipif`, `xfail`, `pytestmark`, and `@unittest.skip`, `skipIf`, `skipUnless`, `expectedFailure` | marks the test as skipped (`coveringTestSkipped` in `suss check --intent`) |
| `unittest.mock.patch`, `patch.object`, `mocker.patch`, `mocker.patch.object`, and `monkeypatch.setattr` | resolves patched targets in the test or its fixtures to project files and warns `testMissesSubject` when a test reaches `about` only through a patched call |

Extracted test summaries answer `suss ask 'what calls cancel_order'` and verify PRD `coveredBy` links in `suss check --intent`. `suss init` doesn't add `-f pytest` automatically because running it without `--intent` or `files` walks every `test_*.py` and `*_test.py` file.

## Options

```sh
suss extract -f fastapi -f pytest=suss.pytest.json
```

```json
{
  "files": ["tests/test_orders.py"]
}
```

`files` (optional) restricts extraction to matching test file paths (matched by trailing path segments; filled automatically when `--intent` is passed). Any other key stops the run with an unknown-option error.

## What it can't read

- Custom `python_files`, `python_classes`, or `python_functions` patterns in `pytest.ini` or `pyproject.toml`, and tests collected dynamically by plugins, aren't matched.
- Fixtures loaded dynamically with `request.getfixturevalue(...)` or attached globally via `usefixtures` in a pytest configuration file aren't followed.
- `@pytest.mark.skipif(...)` and `@unittest.skipIf(...)` / `skipUnless(...)` always mark the test as skipped without evaluating the runtime condition.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-pytest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
