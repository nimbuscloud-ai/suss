import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  compareModuleVersions,
  importsIn,
  parseModFile,
  resolveImport,
  unquoteGoString,
} from "./modules.js";
import { parseGo } from "./parser.js";

import type { GoModule, GoWorkspace, ModuleGraph } from "./modules.js";

const ROOT = path.resolve("/work/shop");

function moduleFrom(dir: string, text: string): GoModule {
  const file = parseModFile(text, dir);
  if (file.module === null) {
    throw new Error("the test's go.mod has no module line");
  }
  return {
    root: dir,
    path: file.module,
    goVersion: file.go,
    toolchain: file.toolchain,
    requires: file.requires,
    indirect: file.indirect,
    replaces: file.replaces,
    ignores: file.ignores,
  };
}

function graph(
  modules: GoModule[],
  workspace: GoWorkspace | null = null,
): ModuleGraph {
  return { modules, workspace };
}

describe("parseModFile", () => {
  it("reads the module path, the Go version and the toolchain", () => {
    const file = parseModFile(
      [
        "// The shop's own module.",
        "module example.com/shop // the path",
        "",
        "go 1.26.1",
        "",
        "toolchain go1.27.0",
      ].join("\n"),
      ROOT,
    );
    expect(file.module).toBe("example.com/shop");
    expect(file.go).toBe("1.26.1");
    expect(file.toolchain).toBe("go1.27.0");
  });

  it("reads require lines on their own and in blocks", () => {
    const file = parseModFile(
      [
        "module example.com/shop",
        "",
        "require example.com/ledger v1.4.0",
        "",
        "require (",
        "\texample.com/kit/v2 v2.0.3",
        "\texample.com/clock v0.0.0-20250101000000-abcdef012345 // indirect",
        '\t"example.com/quoted" v1.0.0',
        ")",
        "",
        "require ()",
      ].join("\n"),
      ROOT,
    );
    expect([...file.requires]).toEqual([
      ["example.com/ledger", "v1.4.0"],
      ["example.com/kit/v2", "v2.0.3"],
      ["example.com/clock", "v0.0.0-20250101000000-abcdef012345"],
      ["example.com/quoted", "v1.0.0"],
    ]);
  });

  it("marks a requirement the go command wrote as indirect", () => {
    const file = parseModFile(
      [
        "module example.com/shop",
        "",
        "require example.com/ledger v1.4.0 // indirect",
        "",
        "require (",
        "\texample.com/kit v2.0.3 // indirect; pinned for a fix",
        "\texample.com/clock v1.0.0 // the indirect one is example.com/kit",
        "\texample.com/tax v0.3.0",
        ")",
      ].join("\n"),
      ROOT,
    );
    expect([...file.indirect]).toEqual([
      "example.com/ledger",
      "example.com/kit",
    ]);
  });

  it("reads a replace to a folder, to a module, and for one version", () => {
    const file = parseModFile(
      [
        "module example.com/shop",
        "",
        "replace example.com/ledger => ../ledger",
        "",
        "replace (",
        "\texample.com/clock => example.com/fork/clock v1.2.0",
        "\texample.com/kit v1.0.0 => ./third_party/kit",
        "\texample.com/broken => not-a-path",
        ")",
      ].join("\n"),
      ROOT,
    );
    expect(file.replaces).toEqual([
      {
        module: "example.com/ledger",
        version: null,
        to: { kind: "directory", dir: path.resolve(ROOT, "../ledger") },
      },
      {
        module: "example.com/clock",
        version: null,
        to: {
          kind: "module",
          module: "example.com/fork/clock",
          version: "v1.2.0",
        },
      },
      {
        module: "example.com/kit",
        version: "v1.0.0",
        to: {
          kind: "directory",
          dir: path.resolve(ROOT, "third_party/kit"),
        },
      },
    ]);
  });

  it("reads go.work's use lines as folders and its ignore lines as written", () => {
    const file = parseModFile(
      [
        "go 1.26",
        "",
        "use ./api",
        "use (",
        "\t./worker",
        "\t../ledger",
        ")",
        "ignore ./web",
      ].join("\n"),
      ROOT,
    );
    expect(file.module).toBeNull();
    expect(file.uses).toEqual([
      path.join(ROOT, "api"),
      path.join(ROOT, "worker"),
      path.resolve(ROOT, "../ledger"),
    ]);
    expect(file.ignores).toEqual(["./web"]);
  });

  it("reads a path in quotes or backquotes, with a space or an escaped quote in it", () => {
    const file = parseModFile(
      [
        'module "example.com/shop"',
        "use (",
        '\t"./order api"',
        "\t`./work er` // the queue",
        '\t"./a\\"b"',
        ")",
        "ignore `./web",
        'ignore "./docs',
      ].join("\n"),
      ROOT,
    );
    expect(file.module).toBe("example.com/shop");
    expect(file.uses).toEqual([
      path.join(ROOT, "order api"),
      path.join(ROOT, "work er"),
      path.join(ROOT, 'a"b'),
    ]);
    expect(file.ignores).toEqual(["./web", "./docs"]);
  });

  it("leaves out a line that is missing a part", () => {
    const file = parseModFile(
      [
        "module example.com/shop",
        "require example.com/clock",
        "replace example.com/kit",
        "replace example.com/kit =>",
        "ignore",
        "use",
      ].join("\n"),
      ROOT,
    );
    expect([...file.requires]).toEqual([]);
    expect(file.replaces).toEqual([]);
    expect(file.ignores).toEqual([]);
    expect(file.uses).toEqual([]);
  });
});

describe("unquoteGoString", () => {
  it("reads interpreted and raw string literals", () => {
    expect(unquoteGoString('"example.com/shop"')).toBe("example.com/shop");
    expect(unquoteGoString("`example.com/shop`")).toBe("example.com/shop");
    expect(unquoteGoString('"a\\tb"')).toBe("a\tb");
    expect(unquoteGoString('"\\x41"')).toBe("\\x41");
  });
});

describe("importsIn", () => {
  it("reads single, grouped, aliased, blank and dot imports in order", async () => {
    const tree = await parseGo(
      [
        "package shop",
        "",
        'import "fmt"',
        "",
        "import (",
        '\tledger "example.com/ledger/v2"',
        '\t_ "example.com/driver"',
        '\t. "example.com/kit"',
        "\t`net/http`",
        ")",
        "",
        "func Open() {}",
      ].join("\n"),
    );
    expect(
      importsIn(tree.rootNode).map((spec) => [spec.path, spec.name]),
    ).toEqual([
      ["fmt", null],
      ["example.com/ledger/v2", "ledger"],
      ["example.com/driver", "_"],
      ["example.com/kit", "."],
      ["net/http", null],
    ]);
  });
});

describe("resolveImport", () => {
  const shop = moduleFrom(
    ROOT,
    [
      "module example.com/shop",
      "go 1.26",
      "require (",
      "\texample.com/kit v1.9.0",
      "\texample.com/kit/v2 v2.1.0",
      "\texample.com/ledger v1.4.0",
      "\texample.com/clock v1.0.0",
      "\texample.com/tax v0.3.0",
      ")",
      "replace example.com/ledger => ../ledger",
      "replace example.com/clock => example.com/fork/clock v1.0.1",
      "replace example.com/tax v0.2.0 => ./tax-old",
    ].join("\n"),
  );

  it("resolves a package of the importing module to its folder", () => {
    expect(
      resolveImport("example.com/shop/internal/basket", shop, graph([shop])),
    ).toEqual({
      kind: "local",
      dir: path.join(ROOT, "internal", "basket"),
      module: shop,
      via: "module",
      version: null,
    });
    expect(
      resolveImport("example.com/shop", shop, graph([shop])),
    ).toMatchObject({ kind: "local", dir: ROOT });
  });

  it("tells the standard library and cgo from a module", () => {
    expect(resolveImport("net/http", shop, graph([shop]))).toEqual({
      kind: "standard",
    });
    expect(resolveImport("C", shop, graph([shop]))).toEqual({ kind: "cgo" });
    expect(resolveImport("example.com/unknown", shop, graph([shop]))).toEqual({
      kind: "unlisted",
    });
  });

  it("resolves a required module by the longest path that provides the package", () => {
    expect(
      resolveImport("example.com/kit/v2/cart", shop, graph([shop])),
    ).toEqual({
      kind: "external",
      module: "example.com/kit/v2",
      version: "v2.1.0",
      subpath: "cart",
      replacedBy: null,
    });
    expect(resolveImport("example.com/kit/v3", shop, graph([shop]))).toEqual({
      kind: "external",
      module: "example.com/kit",
      version: "v1.9.0",
      subpath: "v3",
      replacedBy: null,
    });
  });

  it("follows a replace to a folder or to another module", () => {
    expect(
      resolveImport("example.com/ledger/entries", shop, graph([shop])),
    ).toEqual({
      kind: "local",
      dir: path.resolve(ROOT, "../ledger/entries"),
      module: null,
      via: "replace",
      version: "v1.4.0",
    });
    expect(resolveImport("example.com/clock", shop, graph([shop]))).toEqual({
      kind: "external",
      module: "example.com/clock",
      version: "v1.0.0",
      subpath: "",
      replacedBy: { module: "example.com/fork/clock", version: "v1.0.1" },
    });
  });

  it("applies a replace for one version only to that version", () => {
    expect(resolveImport("example.com/tax", shop, graph([shop]))).toMatchObject(
      {
        kind: "external",
        version: "v0.3.0",
        replacedBy: null,
      },
    );
  });

  it("resolves a workspace member's package and takes the highest version the members require", () => {
    const api = moduleFrom(
      path.join(ROOT, "api"),
      "module example.com/shop/api\nrequire example.com/kit v1.10.0\n",
    );
    const worker = moduleFrom(
      path.join(ROOT, "worker"),
      "module example.com/worker\nrequire example.com/kit v1.2.0\n",
    );
    const workspace: GoWorkspace = {
      file: path.join(ROOT, "go.work"),
      goVersion: "1.26",
      toolchain: null,
      members: [shop, api, worker],
      replaces: [],
    };
    const all = graph([shop, api, worker], workspace);

    expect(resolveImport("example.com/worker/jobs", api, all)).toEqual({
      kind: "local",
      dir: path.join(ROOT, "worker", "jobs"),
      module: worker,
      via: "workspace",
      version: null,
    });
    expect(
      resolveImport("example.com/shop/api/routes", shop, all),
    ).toMatchObject({ kind: "local", module: api, via: "workspace" });
    expect(resolveImport("example.com/kit", worker, all)).toMatchObject({
      kind: "external",
      version: "v1.10.0",
    });
  });

  it("lets go.work's replace win over a member's", () => {
    const workspace: GoWorkspace = {
      file: path.join(ROOT, "go.work"),
      goVersion: "1.26",
      toolchain: null,
      members: [shop],
      replaces: parseModFile(
        "replace example.com/ledger => ./vendored-ledger\n",
        ROOT,
      ).replaces,
    };
    expect(
      resolveImport("example.com/ledger", shop, graph([shop], workspace)),
    ).toMatchObject({
      kind: "local",
      dir: path.join(ROOT, "vendored-ledger"),
      via: "replace",
    });
  });

  it("reads a required module from the repository when the project has its go.mod", () => {
    const sdk = moduleFrom(path.join(ROOT, "sdk"), "module example.com/kit\n");
    expect(
      resolveImport("example.com/kit/cart", shop, graph([shop, sdk])),
    ).toEqual({
      kind: "local",
      dir: path.join(ROOT, "sdk", "cart"),
      module: sdk,
      via: "repository",
      version: "v1.9.0",
    });

    const copy = moduleFrom(
      path.join(ROOT, "testdata", "kit"),
      "module example.com/kit\n",
    );
    expect(
      resolveImport("example.com/kit/cart", shop, graph([shop, sdk, copy])),
    ).toMatchObject({ kind: "external", module: "example.com/kit" });
  });

  it("resolves only the standard library for a file in no module", () => {
    expect(resolveImport("fmt", null, graph([shop]))).toEqual({
      kind: "standard",
    });
    expect(
      resolveImport("example.com/shop/internal", null, graph([shop])),
    ).toEqual({ kind: "unlisted" });
  });
});

describe("compareModuleVersions", () => {
  it("orders versions by semantic version precedence", () => {
    const sorted = [
      "v1.10.0",
      "v1.2.0",
      "v1.2.0-rc.1",
      "v1.2.0-beta.2",
      "v1.2.0-beta.11",
      "v0.0.0-20250101000000-abcdef012345",
      "v0.0.0-20240101000000-abcdef012345",
      "v2.0.0+incompatible",
    ].sort(compareModuleVersions);
    expect(sorted).toEqual([
      "v0.0.0-20240101000000-abcdef012345",
      "v0.0.0-20250101000000-abcdef012345",
      "v1.2.0-beta.2",
      "v1.2.0-beta.11",
      "v1.2.0-rc.1",
      "v1.2.0",
      "v1.10.0",
      "v2.0.0+incompatible",
    ]);
    expect(compareModuleVersions("v1.2.0", "v1.2.0")).toBe(0);
  });

  it("puts a number before a word in a prerelease, and the shorter of two that start the same first", () => {
    const sorted = [
      "v1.0.0-alpha.beta",
      "v1.0.0-alpha",
      "v1.0.0-alpha.1",
      "v1.0.0-1",
    ].sort(compareModuleVersions);
    expect(sorted).toEqual([
      "v1.0.0-1",
      "v1.0.0-alpha",
      "v1.0.0-alpha.1",
      "v1.0.0-alpha.beta",
    ]);
  });
});
