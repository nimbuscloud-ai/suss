import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { moduleNameOf } from "./moduleName.js";

let dir: string;

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-module-name-")),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeManifest(folder: string, manifest: object): string {
  const file = path.join(dir, folder, "package.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(manifest));
  return file;
}

describe("moduleNameOf", () => {
  it("spells a project's module from its package, past a manifest with no name", () => {
    const manifest = writeManifest("packages/orders", { name: "@shop/orders" });
    writeManifest("packages/orders/dist", { type: "module" });

    expect(moduleNameOf(path.join(dir, "packages/orders/dist/index"))).toEqual({
      name: "@shop/orders/dist/index",
      manifest,
    });
  });

  it("spells an installed module from inside node_modules", () => {
    writeManifest("", { name: "shop" });

    expect(
      moduleNameOf(
        path.join(dir, "node_modules/.pnpm/pg@8/node_modules/pg/lib/index"),
      ),
    ).toEqual({ name: "pg/lib/index", manifest: null });
  });

  it("spells a module from the repository's folder when no package has a name", () => {
    writeManifest("web", { private: true });
    fs.mkdirSync(path.join(dir, ".git"));

    expect(moduleNameOf(path.join(dir, "web/src/orders"))).toEqual({
      name: "web/src/orders",
      manifest: null,
    });
  });

  it.each(["pg", "./orders.js"])("leaves %s as it is", (written) => {
    expect(moduleNameOf(written)).toEqual({ name: written, manifest: null });
  });
});
