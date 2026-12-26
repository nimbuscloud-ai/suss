import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { importsIn } from "./modules.js";
import { parseGo } from "./parser.js";
import {
  discoverGoProject,
  testCodeIn,
  withFiles,
  withoutTestFiles,
} from "./project.js";

import type { GoProject } from "./project.js";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-")));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [relative, text] of Object.entries(files)) {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

function goFile(pkg: string, ...imports: string[]): string {
  const block = imports.map((spec) => `\t"${spec}"\n`).join("");
  return `package ${pkg}\n\nimport (\n${block})\n`;
}

function relativeFiles(project: GoProject): string[] {
  return project.files.map((file) => path.relative(root, file.path));
}

async function testCodeOf(project: GoProject): Promise<Record<string, string>> {
  const imports = new Map<string, string[]>();
  for (const file of project.files) {
    const tree = await parseGo(fs.readFileSync(file.path, "utf8"));
    imports.set(
      file.path,
      importsIn(tree.rootNode).map((spec) => spec.path),
    );
  }
  const reasons = testCodeIn(project, imports, new Set());
  return Object.fromEntries(
    [...reasons].map(([file, reason]) => [path.relative(root, file), reason]),
  );
}

describe("discoverGoProject", () => {
  it("reads the module and gives each folder of Go files a package with its import path", () => {
    write({
      "go.mod": "module example.com/shop\n\ngo 1.26.1\n",
      "main.go": goFile("main", "example.com/shop/internal/basket"),
      "internal/basket/basket.go": goFile("basket"),
      "internal/basket/basket_test.go": goFile("basket"),
      "README.md": "# shop\n",
    });
    const project = discoverGoProject(root);

    expect(
      project.modules.map((module) => [module.path, module.goVersion]),
    ).toEqual([["example.com/shop", "1.26.1"]]);
    expect(relativeFiles(project)).toEqual([
      "internal/basket/basket.go",
      "internal/basket/basket_test.go",
      "main.go",
    ]);
    expect(
      [...project.packages.values()].map((pkg) => [
        path.relative(root, pkg.dir),
        pkg.importPath,
        pkg.files.length,
      ]),
    ).toEqual([
      ["internal/basket", "example.com/shop/internal/basket", 2],
      ["", "example.com/shop", 1],
    ]);
    expect(
      project.files.map((file) => [path.basename(file.path), file.testCode]),
    ).toEqual([
      ["basket.go", null],
      ["basket_test.go", "testName"],
      ["main.go", null],
    ]);
  });

  it("leaves out what the go command leaves out of ./..., and node_modules", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "shop.go": goFile("shop"),
      "vendor/example.com/kit/kit.go": goFile("kit"),
      "internal/vendor/kit.go": goFile("kit"),
      "web/node_modules/tool/tool.go": goFile("tool"),
      ".cache/gen.go": goFile("gen"),
      "_tools/gen.go": goFile("gen"),
      "_draft.go": goFile("shop"),
      ".scratch.go": goFile("shop"),
    });
    expect(relativeFiles(discoverGoProject(root))).toEqual(["shop.go"]);
  });

  it("keeps a testdata folder and marks its files as test code", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "shop.go": goFile("shop"),
      "loader/testdata/app/main.go": goFile("main"),
      "loader/testdata/plugin/go.mod": "module example.com/plugin\n",
      "loader/testdata/plugin/plugin.go": goFile("plugin"),
    });
    const project = discoverGoProject(root);

    expect(
      project.files.map((file) => [
        path.relative(root, file.path),
        file.testCode,
        file.module?.path,
      ]),
    ).toEqual([
      ["loader/testdata/app/main.go", "testdata", "example.com/shop"],
      ["loader/testdata/plugin/plugin.go", "testdata", "example.com/plugin"],
      ["shop.go", null, "example.com/shop"],
    ]);
  });

  it("skips the folders a go.mod ignore line gives", () => {
    write({
      "go.mod": "module example.com/shop\n\nignore (\n\t./web\n\tdist\n)\n",
      "web/assets.go": goFile("web"),
      "cmd/web/main.go": goFile("main"),
      "cmd/dist/main.go": goFile("main"),
      "dist/main.go": goFile("main"),
    });
    expect(relativeFiles(discoverGoProject(root))).toEqual(["cmd/web/main.go"]);
  });

  it("puts each file in the module whose go.mod is nearest above it", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "shop.go": goFile("shop"),
      "tools/gen/go.mod": "module example.com/shop/tools/gen\n\ngo 1.27\n",
      "tools/gen/main.go": goFile("main"),
      "tools/gen/test/helper.go": goFile("test"),
      "internal/test/fake.go": goFile("test"),
    });
    const project = discoverGoProject(root);

    expect(
      project.files.map((file) => [
        path.relative(root, file.path),
        file.module?.path,
        file.testCode,
      ]),
    ).toEqual([
      ["internal/test/fake.go", "example.com/shop", null],
      ["shop.go", "example.com/shop", null],
      ["tools/gen/main.go", "example.com/shop/tools/gen", null],
      ["tools/gen/test/helper.go", "example.com/shop/tools/gen", "testName"],
    ]);
    expect(
      project.packages.get(path.join(root, "tools", "gen", "test"))?.importPath,
    ).toBe("example.com/shop/tools/gen/test");
  });

  it("reads go.work's members and reports a use line with no go.mod", () => {
    write({
      "go.work": "go 1.26\n\nuse (\n\t.\n\t./ledger\n\t./missing\n)\n",
      "go.mod": "module example.com/shop\n",
      "ledger/go.mod": "module example.com/ledger\n",
      "ledger/ledger.go": goFile("ledger"),
    });
    const project = discoverGoProject(root);

    expect(project.workspace?.goVersion).toBe("1.26");
    expect(project.workspace?.members.map((module) => module.path)).toEqual([
      "example.com/shop",
      "example.com/ledger",
    ]);
    expect(project.unread).toEqual([
      {
        where: "go.work",
        reason: "it uses missing, where the project has no go.mod",
      },
    ]);
  });

  it("reports a go.mod with no module line and keeps its files out of the module above", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "broken/go.mod": "go 1.26\n",
      "broken/broken.go": goFile("broken"),
    });
    const project = discoverGoProject(root);

    expect(project.unread).toEqual([
      { where: path.join("broken", "go.mod"), reason: "it has no module line" },
    ]);
    expect(project.files[0]?.module).toBeNull();
    expect(
      project.packages.get(path.join(root, "broken"))?.importPath,
    ).toBeNull();
  });

  it("doesn't report a broken go.mod that a test keeps in testdata", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "loader/testdata/broken/go.mod": "go 1.26\n",
      "loader/testdata/broken/main.go": goFile("main"),
    });
    expect(discoverGoProject(root).unread).toEqual([]);
  });
});

describe("withFiles", () => {
  it("keeps the files it is told to, and drops a package that has none left", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "shop.go": goFile("shop"),
      "orders/orders.go": goFile("orders"),
      "orders/list.go": goFile("orders"),
    });
    const all = discoverGoProject(root);
    const project = withFiles(all, (file) => file.path.endsWith("list.go"));

    expect(relativeFiles(project)).toEqual(["orders/list.go"]);
    expect([...project.packages.keys()]).toEqual([path.join(root, "orders")]);
    expect(project.modules).toEqual(all.modules);
  });
});

describe("withoutTestFiles", () => {
  it("leaves out _test.go files and testdata, and keeps a test folder that other packages can import", () => {
    write({
      "go.mod": "module example.com/shop\n",
      "shop.go": goFile("shop"),
      "shop_test.go": goFile("shop"),
      "testing/fake.go": goFile("testing"),
      "loader/testdata/app/main.go": goFile("main"),
      "e2e/e2e_test.go": goFile("e2e"),
    });
    const project = withoutTestFiles(discoverGoProject(root));

    expect(relativeFiles(project)).toEqual(["shop.go", "testing/fake.go"]);
    expect([...project.packages.keys()].sort()).toEqual([
      root,
      path.join(root, "testing"),
    ]);
  });
});

describe("testCodeIn", () => {
  it("counts a fixtures package as test code when only test code imports it", async () => {
    write({
      "go.mod": "module example.com/shop\n",
      "forge/hooks.go": goFile("forge"),
      "forge/hooks_test.go": goFile("forge", "example.com/shop/forge/fixtures"),
      "forge/fixtures/handler.go": goFile(
        "fixtures",
        "example.com/shop/forge/fixtures/payloads",
      ),
      "forge/fixtures/payloads/push.go": goFile("payloads"),
      "unused/fixtures/sample.go": goFile("fixtures"),
    });
    const reasons = await testCodeOf(discoverGoProject(root));

    expect(reasons).toEqual({
      "forge/hooks_test.go": "testName",
      "forge/fixtures/handler.go": "fixtures",
      "forge/fixtures/payloads/push.go": "fixtures",
      "unused/fixtures/sample.go": "fixtures",
    });
  });

  it("keeps a fixtures package that production code imports, and what it imports", async () => {
    write({
      "go.mod": "module example.com/shop\n",
      "seed/seed.go": goFile("seed", "example.com/shop/seed/fixtures"),
      "seed/fixtures/catalog.go": goFile(
        "fixtures",
        "example.com/shop/seed/fixtures/items",
      ),
      "seed/fixtures/items/items.go": goFile("items"),
    });
    expect(await testCodeOf(discoverGoProject(root))).toEqual({});
  });
});
