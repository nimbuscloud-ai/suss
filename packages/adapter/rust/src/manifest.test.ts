import { describe, expect, it } from "vitest";

import { lockedVersion, parseLockFile, parseManifest } from "./manifest.js";

describe("parseManifest", () => {
  it("reads a package, its targets, and every kind of dependency table, without an entry that is a number", () => {
    const manifest = parseManifest(
      [
        "[package]",
        'name = "shop-api"',
        "version.workspace = true",
        'edition = "2021"',
        'build = "tools/build.rs"',
        "autobins = false",
        "",
        "[lib]",
        'name = "shop_core"',
        'path = "src/core.rs"',
        "proc-macro = true",
        "",
        "[[bin]]",
        'name = "shop-admin"',
        'path = "src/admin.rs"',
        "",
        "[dependencies]",
        'serde = "1.0"',
        'http-types = { package = "http", version = "1.1", features = ["std"] }',
        "ledger = { workspace = true }",
        'basket = { path = "../basket" }',
        "broken = 1",
        "",
        "[dev-dependencies]",
        'mockito = { git = "https://example.com/mockito.git" }',
        "",
        "[target.'cfg(unix)'.dependencies]",
        'nix = "0.29"',
        "",
        "[patch.crates-io]",
        'tower = { path = "vendor/tower" }',
        'hyper = { git = "https://example.com/hyper.git" }',
        "",
      ].join("\n"),
    );

    expect(manifest.package).toMatchObject({
      name: "shop-api",
      version: { workspace: true },
      edition: "2021",
      build: "tools/build.rs",
      autodiscover: { bins: false, tests: null },
    });
    expect([...manifest.listed]).toEqual(["lib", "bins"]);
    expect(manifest.lib).toEqual({
      name: "shop_core",
      path: "src/core.rs",
      procMacro: true,
    });
    expect(manifest.bins).toEqual([
      { name: "shop-admin", path: "src/admin.rs", procMacro: false },
    ]);
    expect(
      manifest.dependencies.map((dep) => [
        dep.key,
        dep.package,
        dep.kind,
        dep.platform,
        dep.requirement,
        dep.path,
        dep.git,
        dep.inherited,
      ]),
    ).toEqual([
      ["serde", "serde", "normal", null, "1.0", null, null, false],
      ["http-types", "http", "normal", null, "1.1", null, null, false],
      ["ledger", "ledger", "normal", null, null, null, null, true],
      ["basket", "basket", "normal", null, null, "../basket", null, false],
      [
        "mockito",
        "mockito",
        "dev",
        null,
        null,
        null,
        "https://example.com/mockito.git",
        false,
      ],
      ["nix", "nix", "normal", "cfg(unix)", "0.29", null, null, false],
    ]);
    expect(manifest.patches).toEqual([
      { registry: "crates-io", package: "tower", path: "vendor/tower" },
    ]);
  });

  it("reads a workspace's members, exclusions, shared fields and shared dependencies", () => {
    const manifest = parseManifest(
      [
        "[workspace]",
        'members = ["crates/*", "tools/cli"]',
        'exclude = ["crates/legacy"]',
        "",
        "[workspace.package]",
        'version = "2.4.0"',
        'edition = "2024"',
        "",
        "[workspace.dependencies]",
        'ledger = { path = "crates/ledger", version = "2.4.0" }',
        'tokio = "1.40"',
        "",
      ].join("\n"),
    );

    expect(manifest.package).toBeNull();
    expect(manifest.workspace).toMatchObject({
      members: ["crates/*", "tools/cli"],
      exclude: ["crates/legacy"],
      version: "2.4.0",
      edition: "2024",
    });
    expect(
      manifest.workspace?.dependencies.map((dep) => [dep.key, dep.path]),
    ).toEqual([
      ["ledger", "crates/ledger"],
      ["tokio", null],
    ]);
  });
});

function on(
  name: string,
  requirement: string | null,
): { package: string; requirement: string | null } {
  return { package: name, requirement };
}

describe("lockedVersion", () => {
  const lock = parseLockFile(
    [
      "version = 4",
      "",
      "[[package]]",
      'name = "basket"',
      'version = "0.3.0"',
      'dependencies = ["http 1.1.0", "serde", "ledger"]',
      "",
      "[[package]]",
      'name = "ledger"',
      'version = "0.3.0"',
      'dependencies = ["http 0.2.12"]',
      "",
      "[[package]]",
      'name = "http"',
      'version = "0.2.12"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      "",
      "[[package]]",
      'name = "http"',
      'version = "1.1.0"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      "",
      "[[package]]",
      'name = "serde"',
      'version = "1.0.210"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      "",
    ].join("\n"),
  );

  it("takes the version the package's own entry writes when the lock has several", () => {
    const basket = { name: "basket", version: "0.3.0" };
    const ledger = { name: "ledger", version: "0.3.0" };
    expect(lockedVersion(lock, basket, on("http", "1"))).toBe("1.1.0");
    expect(lockedVersion(lock, ledger, on("http", "0.2"))).toBe("0.2.12");
  });

  it("takes the only version when the entry writes the name alone", () => {
    const basket = { name: "basket", version: "0.3.0" };
    expect(lockedVersion(lock, basket, on("serde", "1"))).toBe("1.0.210");
  });

  it("leaves out the parts of a lock file it cannot use", () => {
    const entries = ["[[package]]", 'name = "basket"', "", "[[package]]"];

    expect(parseLockFile("version = 4\n")).toEqual([]);
    expect(
      parseLockFile([...entries, 'version = "1.0.0"', ""].join("\n")),
    ).toEqual([]);
  });

  it("gives null for a dependency the package's entry does not list", () => {
    const basket = { name: "basket", version: "0.3.0" };
    const missing = { name: "missing", version: null };
    expect(lockedVersion(lock, basket, on("tokio", "1"))).toBeNull();
    expect(lockedVersion(lock, missing, on("serde", "1"))).toBeNull();
  });

  describe("with two versions of one crate in the package's entry", () => {
    const registry = "registry+https://github.com/rust-lang/crates.io-index";
    const shop = { name: "shop", version: "0.1.0" };
    const two = parseLockFile(
      [
        "[[package]]",
        'name = "shop"',
        'version = "0.1.0"',
        'dependencies = ["http 0.2.12", "http 1.1.0", "http-body 1.0.1"]',
        "",
        "[[package]]",
        'name = "http"',
        'version = "0.2.12"',
        `source = "${registry}"`,
        "",
        "[[package]]",
        'name = "http"',
        'version = "1.1.0"',
        `source = "${registry}"`,
        "",
        "[[package]]",
        'name = "http-body"',
        'version = "1.0.1"',
        `source = "${registry}"`,
        "",
      ].join("\n"),
    );

    it.each([
      ["0.2", "0.2.12"],
      ["1", "1.1.0"],
      ["^1.0", "1.1.0"],
      ["~0.2.10", "0.2.12"],
      ["=1.1", "1.1.0"],
      ["1.*", "1.1.0"],
      [">=0.2, <1", "0.2.12"],
      ["> 0.2", "1.1.0"],
    ])("chooses by the requirement %j", (requirement, version) => {
      expect(lockedVersion(two, shop, on("http", requirement))).toBe(version);
    });

    it.each([
      ["both versions meet", ">=0.2"],
      ["neither version meets", "2"],
      ["Cargo would reject", "latest"],
      ["is not written", null],
    ])("gives nothing for a requirement that %s", (_, requirement) => {
      expect(lockedVersion(two, shop, on("http", requirement))).toBeNull();
    });
  });

  it("gives the version two sources of one crate share, and nothing when they differ", () => {
    const sources = parseLockFile(
      [
        "[[package]]",
        'name = "shop"',
        'version = "0.1.0"',
        "dependencies = [",
        '  "ledger 1.0.0 (git+https://example.com/ledger.git#abc)",',
        '  "ledger 1.0.0 (registry+https://example.com/index)",',
        '  "basket 1.0.0 (git+https://example.com/basket.git#abc)",',
        '  "basket 1.4.0 (registry+https://example.com/index)",',
        "]",
        "",
      ].join("\n"),
    );
    const shop = { name: "shop", version: "0.1.0" };

    expect(lockedVersion(sources, shop, on("ledger", "1"))).toBe("1.0.0");
    expect(lockedVersion(sources, shop, on("basket", "1"))).toBeNull();
  });

  it("gives nothing when the lock has two versions of the package itself and the version is unknown", () => {
    const owners = parseLockFile(
      [
        "[[package]]",
        'name = "shop"',
        'version = "0.1.0"',
        'dependencies = ["http 0.2.12"]',
        "",
        "[[package]]",
        'name = "shop"',
        'version = "0.2.0"',
        'dependencies = ["http 1.1.0"]',
        "",
      ].join("\n"),
    );
    const at = (version: string | null): string | null =>
      lockedVersion(owners, { name: "shop", version }, on("http", "1"));

    expect(at("0.2.0")).toBe("1.1.0");
    expect(at(null)).toBeNull();
  });
});
