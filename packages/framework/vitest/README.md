# @suss/framework-vitest

Test pack for [Vitest](https://vitest.dev/) in TypeScript and JavaScript.

```sh
suss extract -f hono -f vitest --intent intent/ -o summaries/code.json
suss check --dir summaries/ --intent intent/
```

Pass `-f vitest` alongside your application packs (`-f hono`, `-f express`, `-f node`) and `--intent <dir>` so suss extracts only the test files listed under `coveredBy` in your PRD documents.

```ts
import { describe, expect, it } from "vitest";
import { cancelOrder } from "./orders";

describe("cancel", () => {
  it("marks the order cancelled", () => {
    expect(cancelOrder("o-1").status).toBe("cancelled");
  });
});
```

```yaml
# intent/cancel.prd.yaml
coveredBy: src/orders.test.ts > cancel > marks the order cancelled
about: cancelOrder
```

## What suss reads

| You write | suss records |
|---|---|
| `describe` / `suite` and `it` / `test` (imported from `"vitest"`, including aliases) | a test summary named by its title path (`cancel > marks the order cancelled`), tracing every project call inside the body |
| `test: { globals: true }` in `vitest.config.*`, `vite.config.*`, or a `package.json` `vitest --config` script | reads unimported `describe`, `suite`, `it`, `test`, and `vi` globals in `*.test.*` and `*.spec.*` files (skipping files that import their own `test`, such as Playwright) |
| `it.skip(...)`, `it.todo(...)`, `describe.skip(...)`, `describe.todo(...)` | marks the test as skipped (`coveringTestSkipped` in `suss check --intent`) |
| `it.skipIf(cond)(...)`, `it.runIf(cond)(...)` | reads the test title and body as an active test |
| `vi.mock(path)`, `vi.doMock(path)`, `vi.spyOn(target, method)` | records replaced modules and spied members (file-wide at module scope, or scoped to the enclosing suite or test) and warns `testMissesSubject` when a test reaches `about` only through a mock |

Extracted test summaries answer `suss ask 'what calls cancelOrder'` and verify PRD `coveredBy` links in `suss check --intent`. `suss init` doesn't add `-f vitest` automatically because running it without `--intent` or `files` walks every file importing `"vitest"`.

## Options

```sh
suss extract -f node -f vitest=suss.vitest.json
```

```json
{
  "files": ["src/orders.test.ts"],
  "globals": true,
  "config": "tools/vitest.unit.mts"
}
```

- `files` (optional): restricts extraction to matching test file paths (matched by trailing path segments; filled automatically when `--intent` is passed).
- `globals` (optional): overrides automatic `test.globals` detection (`true` or `false`).
- `config` (optional): path to a non-standard Vitest config file used to detect `test.globals`, relative to the config file's directory.

Any other key stops the run with an unknown-option error.

## What it can't read

- `it.each(...)` and `it.for(...)` are extracted once under their unexpanded format string (such as `"cancels %s"`) rather than once per table row.
- With `globals: true`, test files named outside `*.test.*` and `*.spec.*` (via a custom `test.include` pattern) aren't matched unless they import `"vitest"` explicitly, and dynamic `globals` values in `vitest.config.*` require setting `"globals": true` in the pack config.
- `vi.spyOn(obj, "method")` on a non-namespace object matches by method name across any receiver because suss can't distinguish two instances at the spy site.

## More

- [How framework packs work](../../../docs/packs/what-a-pack-is.md)
- [Documentation](https://suss.sh/)
- [Source and issues](https://github.com/nimbuscloud-ai/suss)

![coverage](../../../.github/badges/coverage-vitest.svg)

Apache 2.0. See [LICENSE](../../../LICENSE).
