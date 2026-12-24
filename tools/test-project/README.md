# @suss/test-project

Shared `ts-morph` `Project` builders for TypeScript and pack unit tests. Internal to this repository and never published.

```ts
import { createStrictTestProject, createTestProject } from "@suss/test-project";

const project = createTestProject();
project.createSourceFile("app.ts", `export const port = 3000;`);
```

## Exports

| Export | What it is |
|---|---|
| `createTestProject()` | reused in-memory `Project` with loose no-`tsconfig` defaults |
| `createStrictTestProject()` | reused in-memory `Project` with `strict: true` |
| `createFixtureProject(dir, ...globs)` | disk-backed `Project` loading matching fixture files |
| `createDecoratorFixtureProject(dir, ...globs)` | disk-backed `Project` with legacy TypeScript decorators |
| `testCompilerOptions` | baseline `CompilerOptions` shared by all four builders |
| `callsThatReturnIt` | source for each way of getting a value through project functions, such as `function made() { return make(); }` |
| `callsThatMayReturnAnother` | the same for functions that may return something else, which a pack has to leave unread |

## Why tests share these projects

Constructing a fresh `ts-morph` `Project` per test costs roughly 70 ms to parse TypeScript's default library declarations, and hand-rolled test projects drifted across 28 different compiler option sets. `createTestProject()` and `createStrictTestProject()` reuse one instance each across a test file: each call removes prior source files, wipes the in-memory root directory, recreates `/node_modules/@types`, and calls `cleanupSemanticCache()` on the underlying TypeScript language service so reused file paths like `app.ts` never resolve symbols from an earlier test.
