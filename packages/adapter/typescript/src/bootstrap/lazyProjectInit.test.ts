import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { Project } from "ts-morph";
import { afterEach, describe, expect, it } from "vitest";

import {
  createLazyProject,
  importedFilePathsOf,
  lazyAddSourceFile,
  loadImportGraphsDepthFirstFromPaths,
  rememberResolvedImports,
} from "./lazyProjectInit.js";

import type { PatternPack } from "@suss/extractor";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "suss-lazy-"));
  tempDirs.push(dir);
  return dir;
}

async function makeTempProject(files: Record<string, string>): Promise<{
  dir: string;
  tsconfigPath: string;
}> {
  const dir = await makeTempDir();
  for (const [rel, contents] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, contents);
  }
  const tsconfigPath = path.join(dir, "tsconfig.json");
  await fs.writeFile(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "bundler",
        strict: true,
      },
      include: ["**/*.ts"],
    }),
  );
  return { dir, tsconfigPath };
}

const gatedPack: PatternPack = {
  name: "test-gated",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: { type: "namedExport", names: ["loader"] },
      requiresImport: ["@gated/lib"],
    },
  ],
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
};

const documentPack: PatternPack = {
  ...gatedPack,
  name: "test-documents",
  discovery: [
    {
      kind: "client",
      match: {
        type: "graphqlHookCall",
        importModule: "@gated/lib",
        hooks: [{ hookName: "useQuery", operationType: "query" }],
      },
      requiresImport: ["@gated/lib"],
    },
  ],
};

const names = (files: readonly string[], dir: string): string[] =>
  files.map((file) => path.relative(dir, file)).sort();

const ungatedPack: PatternPack = {
  name: "test-ungated",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: { type: "namedExport", names: ["foo"] },
      requiresImport: [],
    },
  ],
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
};

// No discovery patterns, so the bootstrap can only gate this pack on its
// pack-level `requiresImport`.
const callbackPack: PatternPack = {
  name: "test-callback",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  invocationRecognizers: [() => null],
  requiresImport: ["@callback/lib"],
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
};

const recognizerOnlyPack: PatternPack = {
  name: "test-recognizer-only",
  protocol: "http",
  languages: ["typescript"],
  discovery: [],
  invocationRecognizers: [() => null],
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
};

describe("createLazyProject", () => {
  it("loads only files matching a gated pack's requiresImport", async () => {
    const { tsconfigPath } = await makeTempProject({
      "matching.ts": `import { foo } from "@gated/lib"; export const loader = () => foo;`,
      "non-matching.ts": `import { bar } from "@unrelated"; export const x = 1;`,
      "deep-import.ts": `import { y } from "@gated/lib/deep"; export const loader = () => y;`,
    });
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    const loadedPaths = result.candidatePaths.slice().sort();
    expect(loadedPaths.map((p) => path.basename(p))).toEqual([
      "deep-import.ts",
      "matching.ts",
    ]);
  });

  it("loads a test file by its name when the runner's functions are globals", async () => {
    const { tsconfigPath } = await makeTempProject({
      "orders.test.ts": `it("cancels", () => {});`,
      "orders.ts": "export const x = 1;",
    });
    const runnerPack: PatternPack = {
      name: "test-runner",
      protocol: "in-process",
      languages: ["typescript"],
      discovery: [
        {
          kind: "test",
          match: {
            type: "testCases",
            files: { matching: ["*"] },
            calls: {
              from: { origin: "imported", importedFrom: ["runner"] },
              globalsIn: { matching: ["*.test.*"] },
              body: "function",
              groups: { names: ["describe"] },
              cases: { names: ["it"] },
            },
          },
          requiresImport: ["runner"],
        },
      ],
      terminals: [],
      inputMapping: { type: "allPositional" },
    };
    const result = await createLazyProject(tsconfigPath, [runnerPack]);
    expect(result.candidatePaths.map((p) => path.basename(p))).toEqual([
      "orders.test.ts",
    ]);
  });

  it("loads a consumer that reaches the gated package through its own wrapper", async () => {
    const { tsconfigPath } = await makeTempProject({
      "wrapper.ts": `import { foo } from "@gated/lib"; export const call = () => foo;`,
      "consumer.ts": `import { call } from "./wrapper.js"; export const loader = () => call();`,
      "unrelated.ts": "export const x = 1;",
    });
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(result.candidatePaths.map((p) => path.basename(p)).sort()).toEqual([
      "consumer.ts",
      "wrapper.ts",
    ]);
  });

  it("follows the wrapper chain however many project hops it takes", async () => {
    const { tsconfigPath } = await makeTempProject({
      "client/index.ts": `export { call } from "./wrapper";`,
      "client/wrapper.ts": `import { foo } from "@gated/lib"; export const call = () => foo;`,
      "consumer.ts": `import { call } from "./client"; export const loader = () => call();`,
    });
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(result.candidatePaths.map((p) => path.basename(p)).sort()).toEqual([
      "consumer.ts",
      "index.ts",
      "wrapper.ts",
    ]);
  });

  it("follows a tsconfig path alias to the wrapper it maps to", async () => {
    const dir = await makeTempDir();
    for (const [rel, contents] of Object.entries({
      "src/wrapper.ts": `import { foo } from "@gated/lib"; export const call = () => foo;`,
      "src/consumer.ts": `import { call } from "@app/wrapper"; export const loader = () => call();`,
    })) {
      const abs = path.join(dir, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, contents);
    }
    const tsconfigPath = path.join(dir, "tsconfig.json");
    await fs.writeFile(
      tsconfigPath,
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ES2022",
          moduleResolution: "bundler",
          baseUrl: ".",
          paths: { "@app/*": ["src/*"] },
        },
        include: ["**/*.ts"],
      }),
    );
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(result.candidatePaths.map((p) => path.basename(p)).sort()).toEqual([
      "consumer.ts",
      "wrapper.ts",
    ]);
  });

  it("follows a workspace package to the wrapper behind its node_modules symlink", async () => {
    const dir = await fs.realpath(await makeTempDir());
    for (const [rel, contents] of Object.entries({
      "packages/client/package.json": JSON.stringify({
        name: "@mono/client",
        main: "index.ts",
        types: "index.ts",
      }),
      "packages/client/index.ts": `import { foo } from "@gated/lib"; export const call = () => foo;`,
      "src/consumer.ts": `import { call } from "@mono/client"; export const loader = () => call();`,
    })) {
      const abs = path.join(dir, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, contents);
    }
    await fs.mkdir(path.join(dir, "node_modules", "@mono"), {
      recursive: true,
    });
    await fs.symlink(
      path.join(dir, "packages", "client"),
      path.join(dir, "node_modules", "@mono", "client"),
    );
    const tsconfigPath = path.join(dir, "tsconfig.json");
    await fs.writeFile(
      tsconfigPath,
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
        },
        include: ["src/**/*.ts", "packages/**/*.ts"],
      }),
    );
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(result.candidatePaths.map((p) => path.basename(p)).sort()).toEqual([
      "consumer.ts",
      "index.ts",
    ]);
  });

  it("walks only the files under the directory it was given", async () => {
    const { dir, tsconfigPath } = await makeTempProject({
      "packages/orders/handler.ts": "export const foo = 1;",
      "packages/billing/handler.ts": "export const foo = 2;",
      "packages/orders-archive/handler.ts": "export const foo = 3;",
    });
    const result = await createLazyProject(
      tsconfigPath,
      [ungatedPack],
      undefined,
      path.join(dir, "packages", "orders"),
    );
    expect(
      result.candidatePaths.map((p) => path.relative(dir, p)).sort(),
    ).toEqual([path.join("packages", "orders", "handler.ts")]);
    expect(result.projectFileSet.size).toBe(3);
  });

  it("keeps a file under the directory that reaches a pack through a wrapper outside it", async () => {
    const { dir, tsconfigPath } = await makeTempProject({
      "shared/wrapper.ts": `import { foo } from "@gated/lib"; export const call = () => foo;`,
      "app/consumer.ts": `import { call } from "../shared/wrapper"; export const loader = () => call();`,
    });
    const result = await createLazyProject(
      tsconfigPath,
      [gatedPack],
      undefined,
      path.join(dir, "app"),
    );
    expect(result.candidatePaths.map((p) => path.basename(p))).toEqual([
      "consumer.ts",
    ]);
  });

  it("loads every file when at least one pack is ungated", async () => {
    const { tsconfigPath } = await makeTempProject({
      "a.ts": "export const a = 1;",
      "b.ts": "export const b = 2;",
    });
    const result = await createLazyProject(tsconfigPath, [ungatedPack]);
    expect(result.candidatePaths).toHaveLength(2);
  });

  it("gates a recognizer-only pack on its pack-level requiresImport", async () => {
    const { tsconfigPath } = await makeTempProject({
      "handler.ts": `import type { H } from "@callback/lib"; export const handler: H = () => 1;`,
      "unrelated.ts": "export const x = 1;",
    });
    const result = await createLazyProject(tsconfigPath, [callbackPack]);
    expect(result.candidatePaths.map((p) => path.basename(p))).toEqual([
      "handler.ts",
    ]);
  });

  it("loads every file for a recognizer-only pack with no pack-level gate", async () => {
    const { tsconfigPath } = await makeTempProject({
      "a.ts": "export const a = 1;",
      "b.ts": "export const b = 2;",
    });
    const result = await createLazyProject(tsconfigPath, [recognizerOnlyPack]);
    expect(result.candidatePaths).toHaveLength(2);
  });

  it.each([
    ["a pack that reads documents", documentPack, ["src/parts/order.ts"]],
    ["a pack that reads none", gatedPack, []],
  ])(
    "lists the unasked files that could define a fragment for %s",
    async (_what, pack, expected) => {
      const { dir, tsconfigPath } = await makeTempProject({
        "src/useOrder.ts":
          'import { useQuery } from "@gated/lib";\nuseQuery;\n',
        "src/useCart.ts":
          'import { useQuery } from "@gated/lib";\nuseQuery(`fragment Cart on Order { id }`);\n',
        "src/parts/order.ts":
          "export const parts = graphql(`fragment Parts on Order { id }`);\n",
        "src/parts/plain.ts": 'export const kind = "fragment";\n',
      });
      const { candidatePaths, fragmentPaths } = await createLazyProject(
        tsconfigPath,
        [pack],
      );

      expect(names(candidatePaths, dir)).toEqual([
        "src/useCart.ts",
        "src/useOrder.ts",
      ]);
      expect(names(fragmentPaths, dir)).toEqual(expected);
    },
  );

  it.each([
    ["the packs choose the files", [documentPack]],
    ["a pack accepts every file", [documentPack, ungatedPack]],
  ])(
    "lists the files outside the walked directory that could define a fragment when %s",
    async (_when, packs) => {
      const fragment = "useQuery(`fragment Parts on Order { id }`);\n";
      const { dir, tsconfigPath } = await makeTempProject({
        "hooks/useOrder.ts": `import { useQuery } from "@gated/lib";\n${fragment}`,
        "parts/asked.ts": `import { useQuery } from "@gated/lib";\n${fragment}`,
        "parts/unasked.ts": fragment,
        "parts/plain.ts": "export const plain = 1;\n",
        "parts/types.d.ts": `/** ${fragment.trim()} */\nexport declare const typed: 1;\n`,
      });
      const { candidatePaths, fragmentPaths } = await createLazyProject(
        tsconfigPath,
        packs,
        undefined,
        path.join(dir, "hooks"),
      );

      expect(names(candidatePaths, dir)).toEqual(["hooks/useOrder.ts"]);
      expect(names(fragmentPaths, dir)).toEqual([
        "parts/asked.ts",
        "parts/unasked.ts",
      ]);
    },
  );

  it("populates projectFileSet with every tsconfig include file", async () => {
    const { tsconfigPath } = await makeTempProject({
      "matching.ts": `import "@gated/lib";`,
      "non-matching.ts": "export const x = 1;",
    });
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(result.projectFileSet.size).toBe(2);
  });

  it("takes the file list from the references of a solution-style tsconfig", async () => {
    const { dir, tsconfigPath } = await makeTempProject({
      "src/main.ts": `import "@gated/lib"; export const loader = () => 1;`,
      "src/main.spec.ts": "export const x = 1;",
    });
    await fs.writeFile(
      tsconfigPath,
      JSON.stringify({
        files: [],
        include: [],
        references: [
          { path: "./tsconfig.app.json" },
          { path: "./tsconfig.spec.json" },
        ],
      }),
    );
    await fs.writeFile(
      path.join(dir, "tsconfig.app.json"),
      JSON.stringify({
        extends: "./tsconfig.json",
        include: ["src/**/*.ts"],
        exclude: ["**/*.spec.ts"],
      }),
    );
    await fs.writeFile(
      path.join(dir, "tsconfig.spec.json"),
      JSON.stringify({
        extends: "./tsconfig.json",
        include: ["src/**/*.spec.ts"],
      }),
    );
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(
      [...result.projectFileSet].map((p) => path.basename(p)).sort(),
    ).toEqual(["main.spec.ts", "main.ts"]);
    expect(result.candidatePaths.map((p) => path.basename(p))).toEqual([
      "main.ts",
    ]);
  });
});

describe("lazyAddSourceFile", () => {
  it("returns null for paths outside the project file set", async () => {
    const { tsconfigPath } = await makeTempProject({
      "a.ts": `import "@gated/lib";`,
    });
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    const project = new Project({
      tsConfigFilePath: tsconfigPath,
      skipAddingFilesFromTsConfig: true,
    });
    const added = lazyAddSourceFile(
      project,
      result.projectFileSet,
      "/some/other/path.ts",
    );
    expect(added).toBeNull();
  });

  it("adds an in-project but unloaded file on demand", async () => {
    const { tsconfigPath, dir } = await makeTempProject({
      "matching.ts": `import "@gated/lib";`,
      "helper.ts": "export const helper = () => 1;",
    });
    const result = await createLazyProject(tsconfigPath, [gatedPack]);
    expect(result.candidatePaths).toHaveLength(1);
    const project = new Project({
      tsConfigFilePath: tsconfigPath,
      skipAddingFilesFromTsConfig: true,
    });
    const helperPath = path.join(dir, "helper.ts");
    const added = lazyAddSourceFile(project, result.projectFileSet, helperPath);
    expect(added).not.toBeNull();
    expect(added?.getFilePath()).toBe(helperPath);
  });
});

describe("rememberResolvedImports", () => {
  it("has the load walk follow the imports an earlier run resolved", async () => {
    const { tsconfigPath, dir } = await makeTempProject({
      "orders.ts": "export const orders = 1;",
      "totals.ts": "export const totals = 2;",
    });
    const project = new Project({
      tsConfigFilePath: tsconfigPath,
      skipAddingFilesFromTsConfig: true,
    });
    const ordersPath = path.join(dir, "orders.ts");
    const totalsPath = path.join(dir, "totals.ts");
    // orders.ts imports nothing, so only the remembered list can load totals.ts.
    rememberResolvedImports(project, new Map([[ordersPath, [totalsPath]]]));

    loadImportGraphsDepthFirstFromPaths(project, [ordersPath]);
    expect(importedFilePathsOf(project, ordersPath)).toEqual([totalsPath]);
    expect(project.getSourceFile(totalsPath)).toBeDefined();
  });
});
