import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { packageNameIn, packagesFound } from "./installedPackages.js";

let root = "";
const at = (name: string): string => path.join(root, name);

function install(folder: string, name: string, version: string): void {
  const dir = at(path.join(folder, "node_modules", name));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, version }),
  );
}

/** Links a package the way pnpm does, to a folder with its version in the name. */
function installFromStore(
  name: string,
  version: string,
  from = "app",
  suffix = "",
): void {
  const store = `app/node_modules/.pnpm/${name}@${version}${suffix}`;
  install(store, name, version);
  link(`${store}/node_modules/${name}`, `${from}/node_modules/${name}`);
}

function link(target: string, from: string): void {
  fs.mkdirSync(path.dirname(at(from)), { recursive: true });
  fs.rmSync(at(from), { recursive: true, force: true });
  fs.symlinkSync(path.relative(path.dirname(at(from)), at(target)), at(from));
}

const hashFrom = (folder: string, names: readonly string[]): string =>
  packagesFound({ from: [at(folder)], names }).hash;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "packages-")));
  fs.mkdirSync(at("app/src/routes"), { recursive: true });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("packagesFound", () => {
  /** Whether the hash is another one after `edit`, looking for `pricing` and `found`. */
  function changes(edit: () => void, from = "app/src/routes"): boolean {
    const names = ["pricing", "found", "@shop/parcels"];
    const before = hashFrom(from, names);
    edit();
    return hashFrom(from, names) !== before;
  }

  it.each([
    ["another version", () => install("app", "pricing", "1.0.1")],
    ["a scoped package", () => install("app", "@shop/parcels", "1.0.0")],
    ["the types of a package", () => install("app", "@types/found", "1.0.0")],
    [
      "the types of a scoped package",
      () => install("app", "@types/shop__parcels", "1.0.0"),
    ],
    ["a nearer copy", () => install("app/src", "pricing", "1.0.0")],
    [
      "a package's own copy of another",
      () => install("app/node_modules/pricing", "found", "1.0.0"),
    ],
  ])("notices %s", (_name, edit) => {
    install("app", "pricing", "1.0.0");
    expect(changes(edit)).toBe(true);
  });

  it.each([
    ["a package nobody asks for", () => install("app", "other", "1.0.0")],
    ["the same version again", () => install("app", "pricing", "1.0.0")],
    [
      "a folder with no packages",
      () => fs.mkdirSync(at("app/src/node_modules")),
    ],
    ["a copy no file looks in", () => install("other", "pricing", "2.0.0")],
  ])("leaves out %s", (_name, edit) => {
    install("app", "pricing", "1.0.0");
    expect(changes(edit)).toBe(false);
  });

  it("notices any package in a scope when every one of them is asked for", () => {
    const before = hashFrom("app", ["@types/*"]);
    install("app", "@types/shop", "1.0.0");
    expect(hashFrom("app", ["@types/*"])).not.toBe(before);
  });

  describe("in a store of links", () => {
    beforeEach(() => {
      installFromStore("pricing", "1.0.0");
      installFromStore(
        "found",
        "1.0.0",
        "app/node_modules/.pnpm/pricing@1.0.0",
      );
    });

    it.each([
      ["another version", () => installFromStore("pricing", "2.0.0")],
      [
        "a patch to the same version",
        () => installFromStore("pricing", "1.0.0", "app", "_patch_hash=a1"),
      ],
      [
        "another version of a package only a package imports",
        () =>
          installFromStore(
            "found",
            "1.0.1",
            "app/node_modules/.pnpm/pricing@1.0.0",
          ),
      ],
    ])("notices %s", (_name, edit) => {
      expect(changes(edit)).toBe(true);
    });

    it("goes on when an install removes a link before it's read", () => {
      const read = vi.spyOn(fs, "readlinkSync").mockImplementation(() => {
        throw new Error("ENOENT");
      });
      try {
        expect(hashFrom("app", ["pricing"])).not.toBe(hashFrom("app", []));
      } finally {
        read.mockRestore();
      }
    });

    it("ends when two packages import each other", () => {
      installFromStore(
        "pricing",
        "1.0.0",
        "app/node_modules/.pnpm/found@1.0.0",
      );
      expect(changes(() => installFromStore("found", "1.0.1"))).toBe(true);
    });
  });

  it("finds no package in a node_modules that isn't a folder", () => {
    const none = hashFrom("app", ["pricing"]);
    fs.writeFileSync(at("app/node_modules"), "");
    expect(hashFrom("app", ["pricing"])).toBe(none);
  });

  it("notices a package.json in a folder that had none", () => {
    fs.mkdirSync(at("app/node_modules/pricing"), { recursive: true });
    expect(changes(() => install("app", "pricing", "1.0.0"))).toBe(true);
  });

  it("leaves the files of a linked workspace package to the cache", () => {
    install("app", "pricing", "1.0.0");
    const manifest = at("parcels/package.json");
    fs.mkdirSync(path.dirname(manifest));
    fs.writeFileSync(manifest, "{}");
    link("parcels", "app/node_modules/@shop/parcels");
    expect(
      changes(() => fs.writeFileSync(manifest, '{ "version": "2.0.0" }')),
    ).toBe(false);
  });

  it("finds the same from a worktree inside the checkout as from the checkout", () => {
    install("app", "pricing", "1.0.0");
    install("app/node_modules/pricing", "found", "1.0.0");
    fs.mkdirSync(at("app/worktrees/one/src/routes"), { recursive: true });
    const names = ["pricing", "found"];
    expect(hashFrom("app/worktrees/one/src/routes", names)).toBe(
      hashFrom("app/src/routes", names),
    );
  });

  it("says when what it read last changed", () => {
    const names = ["pricing"];
    install("app", "pricing", "1.0.0");
    const before = packagesFound({ from: [at("app")], names }).changedAt;
    expect(before).toBe(
      fs.statSync(at("app/node_modules/pricing/package.json")).ctimeMs,
    );
    expect(packagesFound({ from: [at("none")], names }).changedAt).toBe(0);
  });
});

describe("packageNameIn", () => {
  it.each([
    ["pricing", "pricing"],
    ["pricing/lib/one.js", "pricing"],
    ["@shop/parcels", "@shop/parcels"],
    ["@shop/parcels/lib/one.js", "@shop/parcels"],
  ])("given %s", (specifier, name) => {
    expect(packageNameIn(specifier)).toBe(name);
  });
});
