import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  crateModules,
  innerModule,
  readModules,
  resolveUsePath,
  testCodeIn,
  usePathsIn,
} from "./modules.js";
import { parseRust } from "./parser.js";
import { discoverRustProject } from "./project.js";

import type { CrateModules, RustModule, UseTarget } from "./modules.js";
import type { CrateTarget, RustProject } from "./project.js";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-rust-")));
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

function lines(...text: string[]): string {
  return `${text.join("\n")}\n`;
}

function relative(file: string): string {
  return path.relative(root, file);
}

function targetOf(
  project: RustProject,
  kind: string,
  name?: string,
): CrateTarget {
  for (const pkg of project.packages.values()) {
    const found = pkg.targets.find(
      (target) =>
        target.kind === kind && (name === undefined || target.name === name),
    );
    if (found !== undefined) {
      return found;
    }
  }
  throw new Error(`no ${kind} target ${name ?? ""}`);
}

function moduleFiles(crate: CrateModules): Record<string, string> {
  return Object.fromEntries(
    crate.modules.map((module) => [
      ["crate", ...module.path].join("::"),
      `${relative(module.file)}${module.inline ? " (inline)" : ""}${module.testOnly ? " (test)" : ""}`,
    ]),
  );
}

function moduleAt(crate: CrateModules, written: string): RustModule {
  const found = crate.modules.find(
    (module) => ["crate", ...module.path].join("::") === written,
  );
  if (found === undefined) {
    throw new Error(`no module ${written}`);
  }
  return found;
}

/** A target, written so a test can compare it without the objects around it. */
function brief(target: UseTarget): Record<string, unknown> {
  const rest = target.rest.join("::");
  const describe: Record<UseTarget["kind"], () => Record<string, unknown>> = {
    module: () => {
      const module = target as Extract<UseTarget, { kind: "module" }>;
      return {
        kind: "module",
        via: module.via,
        module: ["crate", ...module.module.path].join("::"),
        rest,
      };
    },
    local: () => {
      const local = target as Extract<UseTarget, { kind: "local" }>;
      return {
        kind: "local",
        via: local.via,
        package: local.package.name,
        crate: local.target?.crateName,
        rest,
      };
    },
    external: () => {
      const external = target as Extract<UseTarget, { kind: "external" }>;
      return {
        kind: "external",
        package: external.dependency.package,
        requirement: external.dependency.requirement,
        locked: external.dependency.locked,
        rest,
      };
    },
    standard: () => ({
      kind: "standard",
      crate: (target as Extract<UseTarget, { kind: "standard" }>).crate,
      rest,
    }),
    missingModule: () => {
      const missing = target as Extract<UseTarget, { kind: "missingModule" }>;
      return {
        kind: "missingModule",
        module: missing.declaration.path.join("::"),
        cfg: missing.declaration.cfg,
        rest,
      };
    },
    unlisted: () => ({
      kind: "unlisted",
      name: (target as Extract<UseTarget, { kind: "unlisted" }>).name,
      rest,
    }),
  };
  return describe[target.kind]();
}

describe("crateModules", () => {
  it("follows mod declarations to x.rs and x/mod.rs, from a mod.rs file and from any other file", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"', 'edition = "2021"'),
      "src/lib.rs": lines("mod basket;", "pub mod ledger;", "mod r#type;"),
      "src/basket.rs": lines("mod pricing;"),
      "src/basket/pricing.rs": "",
      "src/ledger/mod.rs": lines("mod entries;"),
      "src/ledger/entries/mod.rs": "",
      "src/type.rs": "",
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));

    expect(moduleFiles(crate)).toEqual({
      crate: "src/lib.rs",
      "crate::basket": "src/basket.rs",
      "crate::basket::pricing": "src/basket/pricing.rs",
      "crate::ledger": "src/ledger/mod.rs",
      "crate::ledger::entries": "src/ledger/entries/mod.rs",
      "crate::type": "src/type.rs",
    });
    expect(crate.unresolved).toEqual([]);
  });

  it("follows inline modules and #[path] attributes the way rustc places them", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/main.rs": lines(
        '#[path = "generated/routes.rs"]',
        "mod routes;",
        "mod api {",
        "    mod orders;",
        '    #[path = "v2_impl.rs"]',
        "    mod v2;",
        "}",
        "mod checkout;",
      ),
      "src/generated/routes.rs": lines("mod table;"),
      "src/generated/table.rs": "",
      "src/api/orders.rs": "",
      "src/api/v2_impl.rs": "",
      "src/checkout.rs": lines(
        '#[path = "shared.rs"]',
        "mod shared;",
        "mod steps {",
        '    #[path = "pay.rs"]',
        "    mod pay;",
        "}",
      ),
      "src/shared.rs": "",
      "src/checkout/steps/pay.rs": "",
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "bin"));

    expect(moduleFiles(crate)).toEqual({
      crate: "src/main.rs",
      "crate::routes": "src/generated/routes.rs",
      "crate::routes::table": "src/generated/table.rs",
      "crate::api": "src/main.rs (inline)",
      "crate::api::orders": "src/api/orders.rs",
      "crate::api::v2": "src/api/v2_impl.rs",
      "crate::checkout": "src/checkout.rs",
      "crate::checkout::shared": "src/shared.rs",
      "crate::checkout::steps": "src/checkout.rs (inline)",
      "crate::checkout::steps::pay": "src/checkout/steps/pay.rs",
    });
  });

  it("marks modules under a cfg that is true only when compiling tests, and the modules below them", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines(
        "#[cfg(test)]",
        "// helpers for the tests below",
        "mod tests;",
        '#[cfg(all(test, feature = "slow"))]',
        "mod slow_tests;",
        '#[cfg(any(test, feature = "fixtures"))]',
        "pub mod fixtures;",
        "#[cfg(not(test))]",
        "mod live;",
        "mod checks;",
        "#[cfg(test)]",
        "mod inline_tests { mod nested; }",
      ),
      "src/tests.rs": lines("mod helpers;"),
      "src/tests/helpers.rs": "",
      "src/slow_tests.rs": "",
      "src/fixtures.rs": "",
      "src/live.rs": "",
      "src/checks.rs": lines("#![cfg(test)]", "fn check() {}"),
      "src/inline_tests/nested.rs": "",
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));

    expect(moduleFiles(crate)).toEqual({
      crate: "src/lib.rs",
      "crate::tests": "src/tests.rs (test)",
      "crate::tests::helpers": "src/tests/helpers.rs (test)",
      "crate::slow_tests": "src/slow_tests.rs (test)",
      "crate::fixtures": "src/fixtures.rs",
      "crate::live": "src/live.rs",
      "crate::checks": "src/checks.rs (test)",
      "crate::inline_tests": "src/lib.rs (inline) (test)",
      "crate::inline_tests::nested": "src/inline_tests/nested.rs (test)",
    });
  });

  it("reports a mod declaration with no file, with its cfg, and one with two", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines(
        '#[cfg(feature = "private")]',
        "mod billing_ee;",
        "mod both;",
        '#[path = "lib.rs"]',
        "mod again;",
      ),
      "src/both.rs": "",
      "src/both/mod.rs": "",
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));

    expect(
      crate.unresolved.map((entry) => [
        entry.path.join("::"),
        relative(entry.declaredIn),
        entry.line,
        entry.cfg,
        entry.reason,
      ]),
    ).toEqual([
      [
        "billing_ee",
        "src/lib.rs",
        2,
        ['feature = "private"'],
        "neither billing_ee.rs nor billing_ee/mod.rs exists",
      ],
      ["both", "src/lib.rs", 3, [], "both both.rs and both/mod.rs exist"],
      ["again", "src/lib.rs", 5, [], "it would include its own file"],
    ]);
    expect(crate.root?.missingChildren.has("billing_ee")).toBe(true);
  });

  it("reports a crate root that does not exist", async () => {
    write({
      "Cargo.toml": lines(
        "[package]",
        'name = "shop"',
        "",
        "[lib]",
        'path = "src/gone.rs"',
      ),
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));

    expect(crate.root).toBeNull();
    expect(crate.unresolved[0]?.reason).toMatch(/^gone\.rs: it cannot be read/);
  });

  it("parses each file through the parse a caller passes", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines("mod basket;"),
      "src/basket.rs": "",
    });
    const parsed: string[] = [];
    const project = discoverRustProject(root);
    await crateModules(targetOf(project, "lib"), {
      parse: (source) => {
        parsed.push(source);
        return parseRust(source);
      },
    });

    expect(parsed).toEqual(["mod basket;\n", ""]);
  });
});

describe("readModules", () => {
  it("lists the files no crate reaches, leaving out build scripts", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "build.rs": "fn main() {}\n",
      "src/lib.rs": lines("mod basket;"),
      "src/basket.rs": "",
      "src/orphan.rs": "",
      "src/main.rs": lines("mod basket;", "fn main() {}"),
    });
    const project = discoverRustProject(root);
    const modules = await readModules(project);

    expect(modules.unreached.map((file) => relative(file.path))).toEqual([
      "src/orphan.rs",
    ]);
    expect(
      modules.modulesByFile
        .get(path.join(root, "src/basket.rs"))
        ?.map((module) => module.crate.kind),
    ).toEqual(["lib", "bin"]);
  });
});

describe("testCodeIn", () => {
  it("adds files only test modules reach, and files only test crates reach", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines("#[cfg(test)]", "mod tests;", "mod basket;"),
      "src/tests.rs": "",
      "src/basket.rs": "",
      "src/support.rs": "",
      "tests/orders.rs": lines('#[path = "../src/support.rs"]', "mod support;"),
    });
    const project = discoverRustProject(root);
    const reasons = testCodeIn(project, await readModules(project));

    expect(
      Object.fromEntries(
        [...reasons].map(([file, reason]) => [relative(file), reason]),
      ),
    ).toEqual({
      "src/tests.rs": "cfgTest",
      "src/support.rs": "testTarget",
      "tests/orders.rs": "testTarget",
    });
  });
});

describe("usePathsIn", () => {
  it("opens each use tree out into one path per name", async () => {
    const tree = await parseRust(
      lines(
        "use axum::{routing::{get, post}, Router};",
        "use crate::basket::Basket as Cart;",
        "use super::*;",
        "use self::ledger::{self, Entry};",
        "use ::serde::Serialize;",
        "pub(crate) use pricing::{self as prices};",
        "use {tokio, std::sync::Arc};",
        "use ::{alpha, beta::Gamma};",
        "mod api {",
        "    pub use orders::Order;",
        "}",
      ),
    );

    expect(
      usePathsIn(tree.rootNode).map((use) => [
        use.segments.join("::"),
        use.alias,
        use.glob,
        use.absolute,
        use.visibility,
        use.inlineModules.join("::"),
        use.line,
      ]),
    ).toEqual([
      ["axum::routing::get", null, false, false, null, "", 1],
      ["axum::routing::post", null, false, false, null, "", 1],
      ["axum::Router", null, false, false, null, "", 1],
      ["crate::basket::Basket", "Cart", false, false, null, "", 2],
      ["super", null, true, false, null, "", 3],
      ["self::ledger", null, false, false, null, "", 4],
      ["self::ledger::Entry", null, false, false, null, "", 4],
      ["serde::Serialize", null, false, true, null, "", 5],
      ["pricing", "prices", false, false, "pub(crate)", "", 6],
      ["tokio", null, false, false, null, "", 7],
      ["std::sync::Arc", null, false, false, null, "", 7],
      ["alpha", null, false, true, null, "", 8],
      ["beta::Gamma", null, false, true, null, "", 8],
      ["orders::Order", null, false, false, "pub", "api", 10],
    ]);
  });

  it("marks a use that compiles only for tests", async () => {
    const tree = await parseRust(
      lines(
        "use serde::Serialize;",
        "#[cfg(test)]",
        "use mockito::Server;",
        "#[test]",
        "fn totals() { use proptest::prelude::*; }",
        "#[tokio::test]",
        "async fn checkout() { use wiremock::MockServer; }",
        "#[cfg(test)]",
        "mod tests {",
        "    fn helper() { use fake::Faker; }",
        "}",
        "fn live() { use reqwest::Client; }",
      ),
    );

    expect(
      usePathsIn(tree.rootNode).map((use) => [use.segments[0], use.cfgTest]),
    ).toEqual([
      ["serde", false],
      ["mockito", true],
      ["proptest", true],
      ["wiremock", true],
      ["fake", true],
      ["reqwest", false],
    ]);
  });
});

describe("resolveUsePath", () => {
  async function setUp(): Promise<{
    project: RustProject;
    lib: CrateModules;
    bin: CrateModules;
    test: CrateModules;
  }> {
    write({
      "Cargo.toml": lines(
        "[workspace]",
        'members = ["shop", "ledger"]',
        "",
        "[workspace.dependencies]",
        'ledger = { path = "ledger" }',
      ),
      "Cargo.lock": lines(
        "version = 4",
        "",
        "[[package]]",
        'name = "shop"',
        'version = "0.1.0"',
        'dependencies = ["axum", "http", "ledger", "mockito"]',
        "",
        "[[package]]",
        'name = "axum"',
        'version = "0.8.4"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
        "",
        "[[package]]",
        'name = "http"',
        'version = "1.1.0"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
        "",
        "[[package]]",
        'name = "mockito"',
        'version = "1.5.0"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
      ),
      "shop/Cargo.toml": lines(
        "[package]",
        'name = "shop"',
        'version = "0.1.0"',
        'edition = "2021"',
        "",
        "[dependencies]",
        'axum = "0.8"',
        'web = { package = "http", version = "1" }',
        "ledger = { workspace = true }",
        "",
        "[dev-dependencies]",
        'mockito = "1"',
      ),
      "shop/src/lib.rs": lines(
        "pub mod api;",
        "mod basket;",
        '#[cfg(feature = "private")]',
        "mod billing_ee;",
        "#[cfg(test)]",
        "mod tests;",
      ),
      "shop/src/api.rs": lines("pub mod orders;"),
      "shop/src/api/orders.rs": "",
      "shop/src/basket.rs": "",
      "shop/src/tests.rs": "",
      "shop/src/main.rs": "fn main() {}\n",
      "shop/tests/checkout.rs": "",
      "ledger/Cargo.toml": lines(
        "[package]",
        'name = "ledger"',
        "",
        "[lib]",
        'name = "ledger_core"',
      ),
      "ledger/src/lib.rs": "",
    });
    const project = discoverRustProject(root);
    const [lib, bin, test] = await Promise.all([
      crateModules(targetOf(project, "lib", "shop")),
      crateModules(targetOf(project, "bin")),
      crateModules(targetOf(project, "test")),
    ]);
    return { project, lib, bin, test };
  }

  function resolve(
    project: RustProject,
    from: RustModule,
    written: string,
    cfgTest = false,
  ): Record<string, unknown> {
    const absolute = written.startsWith("::");
    const segments = written.replace(/^::/, "").split("::");
    return brief(
      resolveUsePath({ segments, absolute, cfgTest }, from, project),
    );
  }

  it("follows crate, self and super down the crate's modules", async () => {
    const { project, lib } = await setUp();
    const orders = moduleAt(lib, "crate::api::orders");
    const api = moduleAt(lib, "crate::api");

    expect(resolve(project, orders, "crate::basket::Basket")).toEqual({
      kind: "module",
      via: "crate",
      module: "crate::basket",
      rest: "Basket",
    });
    expect(resolve(project, orders, "super::orders::Order")).toEqual({
      kind: "module",
      via: "super",
      module: "crate::api::orders",
      rest: "Order",
    });
    expect(resolve(project, orders, "super::super::basket")).toEqual({
      kind: "module",
      via: "super",
      module: "crate::basket",
      rest: "",
    });
    expect(resolve(project, api, "self::orders::Order")).toEqual({
      kind: "module",
      via: "self",
      module: "crate::api::orders",
      rest: "Order",
    });
    expect(resolve(project, api, "orders::Order")).toEqual({
      kind: "module",
      via: "child",
      module: "crate::api::orders",
      rest: "Order",
    });
    expect(resolve(project, lib.root as RustModule, "super::Thing")).toEqual({
      kind: "unlisted",
      name: "super",
      rest: "Thing",
    });
  });

  it("resolves a dependency to an outside crate with its versions, or to a crate in the repository", async () => {
    const { project, lib } = await setUp();
    const api = moduleAt(lib, "crate::api");

    expect(resolve(project, api, "axum::routing::get")).toEqual({
      kind: "external",
      package: "axum",
      requirement: "0.8",
      locked: "0.8.4",
      rest: "routing::get",
    });
    expect(resolve(project, api, "web::StatusCode")).toEqual({
      kind: "external",
      package: "http",
      requirement: "1",
      locked: "1.1.0",
      rest: "StatusCode",
    });
    expect(resolve(project, api, "ledger_core::Entry")).toEqual({
      kind: "local",
      via: "path",
      package: "ledger",
      crate: "ledger_core",
      rest: "Entry",
    });
    expect(resolve(project, api, "::std::sync::Arc")).toEqual({
      kind: "standard",
      crate: "std",
      rest: "sync::Arc",
    });
    expect(resolve(project, api, "Method::Get")).toEqual({
      kind: "unlisted",
      name: "Method",
      rest: "Get",
    });
  });

  it("puts dev dependencies in reach only where the code compiles for tests", async () => {
    const { project, lib, test } = await setUp();
    const basket = moduleAt(lib, "crate::basket");

    expect(resolve(project, basket, "mockito::Server").kind).toBe("unlisted");
    expect(resolve(project, basket, "mockito::Server", true).kind).toBe(
      "external",
    );
    expect(
      resolve(project, moduleAt(lib, "crate::tests"), "mockito::Server").kind,
    ).toBe("external");
    expect(
      resolve(project, test.root as RustModule, "mockito::Server").kind,
    ).toBe("external");
  });

  it("resolves the package's own library from its binaries and tests", async () => {
    const { project, lib, bin, test } = await setUp();

    expect(resolve(project, bin.root as RustModule, "shop::api")).toEqual({
      kind: "local",
      via: "ownLibrary",
      package: "shop",
      crate: "shop",
      rest: "api",
    });
    expect(resolve(project, test.root as RustModule, "shop::api").kind).toBe(
      "local",
    );
    expect(resolve(project, lib.root as RustModule, "shop::api").kind).toBe(
      "unlisted",
    );
  });

  it("resolves a module whose file is missing to its declaration", async () => {
    const { project, lib } = await setUp();
    const root = lib.root as RustModule;

    expect(resolve(project, root, "billing_ee::Invoice")).toEqual({
      kind: "missingModule",
      module: "billing_ee",
      cfg: ['feature = "private"'],
      rest: "Invoice",
    });
    expect(
      resolve(
        project,
        moduleAt(lib, "crate::api"),
        "crate::billing_ee::Invoice",
      ),
    ).toMatchObject({ kind: "missingModule", rest: "Invoice" });
  });

  it("finds the module of a use inside inline modules", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines(
        "mod api {",
        "    mod v1 {",
        "        use super::x;",
        "    }",
        "}",
      ),
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));
    const tree = await parseRust(
      fs.readFileSync(path.join(root, "src/lib.rs"), "utf8"),
    );
    const [use] = usePathsIn(tree.rootNode);
    const from = innerModule(
      crate.root as RustModule,
      use?.inlineModules ?? [],
    );

    expect(from?.path).toEqual(["api", "v1"]);
  });

  it("reads a 2015 edition use path from the crate root", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"', 'edition = "2015"'),
      "src/lib.rs": lines("mod basket;", "mod api;"),
      "src/basket.rs": "",
      "src/api.rs": "",
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));
    const api = moduleAt(crate, "crate::api");

    expect(resolve(project, api, "basket::Basket")).toMatchObject({
      kind: "module",
      module: "crate::basket",
    });
    expect(resolve(project, api, "::basket::Basket")).toMatchObject({
      kind: "module",
      via: "crate",
      module: "crate::basket",
    });
  });
});
