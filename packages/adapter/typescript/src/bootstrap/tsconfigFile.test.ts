/**
 * A package in a monorepo extends a shared config by its workspace
 * package name. Before an install links that package into
 * `node_modules`, TypeScript reads the name as a missing file and falls
 * back to its default options. These checkouts have no `node_modules`
 * anywhere, the way a fresh clone does.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ts } from "ts-morph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "../adapter.js";
import { compilerSettingsText, readTsconfigFile } from "./tsconfigFile.js";
import { readTsconfig } from "./tsconfigRead.js";

let repo: string;

beforeEach(() => {
  repo = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-tsconfig-extends-")),
  );
});

afterEach(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

function write(relative: string, value: unknown): string {
  const file = path.join(repo, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    typeof value === "string" ? value : JSON.stringify(value, null, 2),
  );
  return file;
}

/** A workspace with a shared config package and one package that extends it. */
function workspaceExtending(
  extendsValue: string,
  configPackage: Record<string, unknown> = { name: "@acme/config" },
): string {
  write("package.json", { private: true, workspaces: ["packages/*"] });
  write("packages/config/package.json", configPackage);
  write("packages/config/library.json", {
    extends: "./base.json",
    compilerOptions: { lib: ["ES2015", "DOM"], target: "ES2022" },
  });
  write("packages/config/base.json", { compilerOptions: { strict: true } });
  write("packages/widgets/package.json", { name: "@acme/widgets" });
  write("packages/widgets/src/index.ts", "export const ready = true;\n");
  return write("packages/widgets/tsconfig.json", {
    extends: extendsValue,
    include: ["src"],
  });
}

describe("a tsconfig that extends a workspace config package nobody installed", () => {
  it("reads the options the config package sets", () => {
    const tsconfig = workspaceExtending("@acme/config/library.json");

    const read = readTsconfig(tsconfig);

    expect(read.options.target).toBe(ts.ScriptTarget.ES2022);
    expect(read.options.lib).toEqual(["lib.es2015.d.ts", "lib.dom.d.ts"]);
    expect(read.options.strict).toBe(true);
    expect(read.problems).toEqual([]);
  });

  it("finds the config through the package's exports", () => {
    const tsconfig = workspaceExtending("@acme/config/library", {
      name: "@acme/config",
      exports: { "./library": "./library.json" },
    });

    expect(readTsconfig(tsconfig).options.target).toBe(ts.ScriptTarget.ES2022);
  });

  it("reads a workspace pnpm declares", () => {
    const tsconfig = workspaceExtending("@acme/config/library.json");
    write("package.json", { private: true });
    write("pnpm-workspace.yaml", 'packages:\n  - "packages/*"\n');

    expect(readTsconfig(tsconfig).options.target).toBe(ts.ScriptTarget.ES2022);
  });

  it("gives the project it builds the same options", () => {
    const tsconfig = workspaceExtending("@acme/config/library.json");

    const adapter = createTypeScriptAdapter({
      tsConfigFilePath: tsconfig,
      frameworks: [],
      cacheDir: null,
    });

    const options = adapter.tsProject.getCompilerOptions();
    expect(options.target).toBe(ts.ScriptTarget.ES2022);
    expect(options.strict).toBe(true);
  });

  it("reads an installed copy over the workspace one, as the install left it", () => {
    const tsconfig = workspaceExtending("@acme/config/library.json");
    write("node_modules/@acme/config/package.json", { name: "@acme/config" });
    write("node_modules/@acme/config/library.json", {
      compilerOptions: { target: "ES2017" },
    });

    const read = readTsconfigFile(tsconfig);

    expect(read.parsed?.options.target).toBe(ts.ScriptTarget.ES2017);
    expect(read.throughWorkspaceLink).toBe(false);
  });
});

describe("the config files a tsconfig gets its options from", () => {
  const at = (relative: string): string => path.join(repo, relative);

  it("lists every config in the chain, in a package or not", () => {
    write("node_modules/@tsconfig/shop/package.json", {
      name: "@tsconfig/shop",
    });
    write("node_modules/@tsconfig/shop/tsconfig.json", {});
    write("config/web.json", { extends: "./base.json" });
    write("config/base.json", {});
    const tsconfig = write("app/tsconfig.json", {
      extends: ["@tsconfig/shop", "../config/web"],
    });

    expect(readTsconfig(tsconfig).configFiles.sort()).toEqual([
      at("app/package.json"),
      tsconfig,
      at("config/base.json"),
      at("config/web.json"),
      at("node_modules/@tsconfig/shop/tsconfig.json"),
    ]);
  });

  it("lists one that isn't there, written with its ending or without", () => {
    const tsconfig = write("app/tsconfig.json", {
      extends: ["../base.json", "../strict"],
    });

    expect(readTsconfig(tsconfig).configFiles).toEqual([
      tsconfig,
      at("base.json"),
      at("strict.json"),
      at("app/package.json"),
    ]);
  });

  it("lists the package.json of the folder a run reads, there or not", () => {
    const tsconfig = write("tsconfig.json", {});
    write("shop/index.ts", "export const ready = true;\n");

    expect(readTsconfig(tsconfig, at("shop")).configFiles).toEqual([
      tsconfig,
      at("shop/package.json"),
    ]);
  });

  it("lists a workspace package's config where it is, when nobody installed the package", () => {
    const tsconfig = workspaceExtending("@acme/config/library.json");

    expect(readTsconfig(tsconfig).configFiles).toEqual([
      tsconfig,
      at("packages/config/library.json"),
      at("packages/config/base.json"),
      at("packages/widgets/package.json"),
    ]);
  });

  it("lists the tsconfigs a solution references, with what they extend", () => {
    write("app/base.json", {});
    write("app/src/index.ts", "export const ready = true;\n");
    write("app/tsconfig.json", { extends: "./base.json", include: ["src"] });
    const tsconfig = write("tsconfig.json", {
      files: [],
      references: [{ path: "./app" }],
    });

    expect(readTsconfig(tsconfig).configFiles).toEqual([
      tsconfig,
      at("app/tsconfig.json"),
      at("app/base.json"),
      at("package.json"),
    ]);
  });
});

describe("a tsconfig whose extends resolves to nothing", () => {
  it("reads with TypeScript's defaults and reports the file and the extends value", () => {
    const tsconfig = workspaceExtending("@acme/missing/library.json");

    const read = readTsconfig(tsconfig);

    expect(read.options.target).toBeUndefined();
    expect(read.fileNames).toEqual([
      path.join(repo, "packages/widgets/src/index.ts"),
    ]);
    expect(read.problems).toEqual([
      {
        file: tsconfig,
        extends: "@acme/missing/library.json",
        code: 6053,
        message: "File '@acme/missing/library.json' not found.",
      },
    ]);
  });

  it("reports the config that has the bad extends when it is one the tsconfig extends", () => {
    const tsconfig = workspaceExtending("@acme/config/library.json");
    write("packages/config/library.json", {
      extends: "@acme/absent/base.json",
      compilerOptions: { target: "ES2022" },
    });

    const read = readTsconfig(tsconfig);

    expect(read.options.target).toBe(ts.ScriptTarget.ES2022);
    expect(read.problems).toEqual([
      {
        file: path.join(repo, "packages/config/library.json"),
        extends: "@acme/absent/base.json",
        code: 6053,
        message: "File '@acme/absent/base.json' not found.",
      },
    ]);
  });

  it("gives TypeScript's code for an option name it doesn't know, so a check can tell that kind apart", () => {
    write("package.json", { name: "plain" });
    write("src/index.ts", "export const ready = true;\n");
    const tsconfig = write("tsconfig.json", {
      compilerOptions: { target: "ES2022", fancyNewOption: true },
    });

    expect(readTsconfig(tsconfig).problems).toEqual([
      {
        file: tsconfig,
        code: 5023,
        message: "Unknown compiler option 'fancyNewOption'.",
      },
    ]);
  });

  it("reports nothing for a tsconfig TypeScript reads without an error", () => {
    write("package.json", { name: "plain" });
    write("src/index.ts", "export const ready = true;\n");
    const tsconfig = write("tsconfig.json", {
      compilerOptions: { target: "ES2022" },
    });

    expect(readTsconfig(tsconfig).problems).toEqual([]);
  });

  it("gives other settings for another option in the config it extends, and for another compiler", () => {
    const tsconfig = write("tsconfig.json", { extends: "./base.json" });
    const settingsWith = (base: object): string => {
      write("base.json", { compilerOptions: base });
      return compilerSettingsText(readTsconfig(tsconfig).options);
    };

    const strict = settingsWith({ strict: true });

    expect(settingsWith({ strict: false })).not.toBe(strict);
    expect(settingsWith({ strict: true })).toBe(strict);
    expect(strict).toContain(ts.version);
  });

  it("reads a referenced tsconfig that is not there as no files, and says so", () => {
    write("package.json", { name: "solution" });
    const tsconfig = write("tsconfig.json", {
      files: [],
      references: [{ path: "./app" }],
    });

    const read = readTsconfig(tsconfig);

    expect(read.fileNames).toEqual([]);
    expect(read.problems).toEqual([
      {
        file: path.join(repo, "app/tsconfig.json"),
        code: 5083,
        message: `Cannot read file '${path.join(repo, "app/tsconfig.json")}'.`,
      },
    ]);
  });
});
