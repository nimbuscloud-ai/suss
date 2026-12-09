---
title: Test your pack
description: Verify @suss/recognize declarations with .example(), runExamples, examplesMissing, and @suss/pack-harness.
---

# Test your pack

A pack test verifies three things: every declaration has a working `.example()`, the pack records the right effects and ignores unrelated code, and extraction works end to end against a sample file.

## Run declaration examples

Every builder chain accepts `.example(code)`, a single line of code the declaration must match:

```ts
const CALLS = storageCalls({
  system: "stash",
  client: declaredBy("stash-kv"),
})
  .methods(COMMANDS)
  .container(bucketOf)
  .example('stash.get("ticket:42")');
```

`@suss/recognize` exports two helpers to test examples in your suite:

- `examplesMissing(pack)` returns the names of any declarations that omitted `.example(...)`. Assert that it returns `[]`.
- `runExamples(pack, run)` calls `run(code)` for every declared example and returns `{ match, example, effects }` for each one.

```ts
import { describe, expect, it } from "vitest";
import { examplesMissing, runExamples } from "@suss/recognize";
import { packUnderTest, storageOf } from "@suss/pack-harness";

import stashPack from "./index.js";

const STASH_TYPES = `
  export class StashClient {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    hget(key: string, field: string): Promise<string | null>;
    hset(key: string, field: string, value: string): Promise<void>;
    del(...keys: string[]): Promise<number>;
  }
`;

const harness = packUnderTest(stashPack(), {
  library: { "stash-kv": STASH_TYPES },
});

const CLIENT = `import { StashClient } from "stash-kv";\ndeclare const stash: StashClient;`;

describe("examples", () => {
  it("gives every declaration an example", () => {
    expect(examplesMissing(stashPack())).toEqual([]);
  });

  it("matches every declared example", () => {
    const ran = runExamples(stashPack(), (code) =>
      harness.effectsIn(`
        ${CLIENT}
        export async function example() {
          return ${code};
        }
      `),
    );

    expect(ran).toHaveLength(1);
    const { semantics, interaction } = storageOf(ran[0].effects[0]);
    expect(semantics.container).toBe("ticket");
    expect(interaction).toMatchObject({
      class: "storage-access",
      kind: "read",
      operation: "get",
      selector: ["ticket:42"],
    });
  });
});
```

If a refactor breaks a chain or a library method changes its signature, the example test fails right away.

## Test helpers in `@suss/pack-harness`

Inside the suss workspace, `@suss/pack-harness` (`tools/pack-harness`) sets up an in-memory project with mock library declarations and runs the pack's recognizers the same way extraction does.

| Helper | Purpose |
|---|---|
| `packUnderTest(pack, { library, entry })` | Builds a TypeScript harness with virtual `node_modules/<pkg>/index.d.ts` files. Exposes `effectsIn(source)` and `effectsAcross(files, entry)`. |
| `storageOf(effect)` | Asserts an effect is a `storage-access` interaction and returns `{ semantics, interaction }`. |
| `storageByOperation(effects)` | Indexes storage effects by operation name. |
| `interactionsOf(effects, kind)` | Filters effects by interaction class (`"message-send"`, `"stream-write"`, `"unit-invoke"`, and so on). |
| `effectsOverFile(sourceFile, pack, store?)` | Runs recognizers over an existing ts-morph `SourceFile`. |
| `packWithOnly(pack, { invocation, access })` | Isolates a subset of recognizers when testing one chain at a time. |
| `rubyPackUnderTest(...packs)` | Runs Ruby packs through tree-sitter and the Datalog fact evaluator via `effectsAcross(files, entry)` and `effectsUnder(dir, entry)`. |

### What to assert in unit tests

Cover both positive cases and negative guards for every pack:

```ts
describe("stash commands", () => {
  it("reads the container, key and hash field", () => {
    const effects = harness.effectsIn(`
      ${CLIENT}
      export async function ticketStatus(id: string) {
        return stash.hget(\`ticket:\${id}\`, "status");
      }
    `);

    expect(effects).toHaveLength(1);
    const { semantics, interaction } = storageOf(effects[0]);
    expect(semantics).toMatchObject({
      storageSystem: "stash",
      scope: "default",
      container: "ticket",
    });
    expect(interaction).toMatchObject({
      kind: "read",
      operation: "hget",
      selector: ["ticket:{id}"],
      fields: ["status"],
    });
  });

  it("ignores same-named methods on unrelated objects", () => {
    const effects = harness.effectsIn(`
      declare const map: { get(key: string): string };
      export function read() {
        return map.get("ticket:1");
      }
    `);

    expect(effects).toEqual([]);
  });
});
```

Test these edge cases whenever they apply to your library:

- **Constants and helpers**: a key or table stored in a `const` or returned from a helper function still resolves through the value policy.
- **Unsettled inputs**: a runtime variable parameter records a placeholder (`{key}`) or drops the container (`null`) rather than producing a wrong table name.
- **Unrelated receivers**: a same-named method (`get`, `query`, `send`) on a project helper or another library emits `[]`.
- **Import gate**: `pack.requiresImport` lists every module your declarations start from. Files that don't import the library are skipped.

## Inspect `pack.declarations`

`pack()` records a summary of each chain under `pack.declarations.declarations`. Each entry lists how many links are plain data (`dataLinks`), which links are JavaScript functions (`functionLinks`), and whether any link touches the AST (`astLinks`):

```ts
it("keeps every link except container as plain data", () => {
  expect(stashPack().declarations?.declarations).toEqual([
    {
      name: "stash",
      dataLinks: 2,
      functionLinks: ["container"],
      astLinks: [],
      example: 'stash.get("ticket:42")',
    },
  ]);
});
```

Asserting on `declarations` catches accidental regressions when you replace a data pick with a custom function.

## End-to-end tests outside the workspace

If you publish a standalone pack package outside the suss monorepo and don't install the private `@suss/pack-harness` tool, test it through `createTypeScriptAdapter` from `@suss/adapter-typescript` (or by running the CLI on a fixture directory):

```ts
import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { honoFramework } from "@suss/packs/hono";
import stashPack from "./index.js";

const adapter = createTypeScriptAdapter({
  frameworks: [honoFramework(), stashPack()],
  cacheDir: null,
});
adapter.tsProject.addSourceFileAtPath("fixtures/tickets.ts");
const summaries = await adapter.extractAll();
```

Run `suss extract` against a small sample app and inspect the printed summaries with `suss inspect summaries.json`. If the CLI prints a `Pack health` block (such as `no-output` or a missing example), fix the warning before publishing.
