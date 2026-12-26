import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { discoverRustProject, withFiles, withoutTestFiles } from "./project.js";

import type { CargoPackage, RustProject } from "./project.js";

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

function cargo(lines: string[]): string {
  return `${lines.join("\n")}\n`;
}

function relative(file: string | null): string | null {
  return file === null ? null : path.relative(root, file);
}

function packageAt(project: RustProject, dir: string): CargoPackage {
  const pkg = project.packages.get(path.join(root, dir));
  if (pkg === undefined) {
    throw new Error(`no package at ${dir}`);
  }
  return pkg;
}

function targetsOf(pkg: CargoPackage): string[][] {
  return pkg.targets.map((target) => [
    target.kind,
    target.name,
    target.crateName,
    relative(target.root) ?? "",
  ]);
}

function filesOf(project: RustProject): Record<string, string | null> {
  return Object.fromEntries(
    project.files.map((file) => [relative(file.path), file.testCode]),
  );
}

describe("discoverRustProject", () => {
  it("finds a package's crates in Cargo's default places", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop-api"',
        'version = "0.1.0"',
        'edition = "2021"',
      ]),
      "build.rs": "fn main() {}\n",
      "src/lib.rs": "pub mod basket;\n",
      "src/basket.rs": "",
      "src/main.rs": "fn main() {}\n",
      "src/bin/admin.rs": "fn main() {}\n",
      "src/bin/worker/main.rs": "mod queue;\nfn main() {}\n",
      "src/bin/worker/queue.rs": "",
      "tests/orders.rs": "mod common;\n",
      "tests/common/mod.rs": "",
      "benches/load.rs": "",
      "examples/demo.rs": "fn main() {}\n",
      "target/debug/build/shop-api/out/generated.rs": "",
    });
    const project = discoverRustProject(root);
    const pkg = packageAt(project, ".");

    expect([pkg.name, pkg.version, pkg.edition, pkg.workspace]).toEqual([
      "shop-api",
      "0.1.0",
      "2021",
      null,
    ]);
    expect(targetsOf(pkg)).toEqual([
      ["lib", "shop-api", "shop_api", "src/lib.rs"],
      ["bin", "shop-api", "shop_api", "src/main.rs"],
      ["bin", "admin", "admin", "src/bin/admin.rs"],
      ["bin", "worker", "worker", "src/bin/worker/main.rs"],
      ["test", "orders", "orders", "tests/orders.rs"],
      ["bench", "load", "load", "benches/load.rs"],
      ["example", "demo", "demo", "examples/demo.rs"],
    ]);
    expect(project.buildScripts.map(relative)).toEqual(["build.rs"]);
    expect(filesOf(project)).toEqual({
      "benches/load.rs": "testTarget",
      "examples/demo.rs": "testTarget",
      "src/basket.rs": null,
      "src/bin/admin.rs": null,
      "src/bin/worker/main.rs": null,
      "src/bin/worker/queue.rs": null,
      "src/lib.rs": null,
      "src/main.rs": null,
      "tests/common/mod.rs": "testTarget",
      "tests/orders.rs": "testTarget",
    });
  });

  it("takes the targets Cargo.toml lists, and finds no others where auto discovery is off", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "ledger"',
        'edition = "2021"',
        "autotests = false",
        "build = false",
        "",
        "[lib]",
        'name = "ledger_core"',
        'path = "src/core/lib.rs"',
        "",
        "[[bin]]",
        'name = "ledger-cli"',
        'path = "./src/cli.rs"',
        "",
        "[[bin]]",
        'name = "ledger-sync"',
        "",
        "[[test]]",
        'name = "integration"',
        'path = "checks/integration.rs"',
      ]),
      "build.rs": "fn main() {}\n",
      "src/core/lib.rs": "",
      "src/cli.rs": "",
      "src/bin/ledger-sync/main.rs": "",
      "src/bin/ledger-cli.rs": "",
      "tests/ignored.rs": "",
      "checks/integration.rs": "",
    });
    const project = discoverRustProject(root);

    expect(targetsOf(packageAt(project, "."))).toEqual([
      ["lib", "ledger_core", "ledger_core", "src/core/lib.rs"],
      ["bin", "ledger-cli", "ledger_cli", "src/cli.rs"],
      ["bin", "ledger-sync", "ledger_sync", "src/bin/ledger-sync/main.rs"],
      ["test", "integration", "integration", "checks/integration.rs"],
    ]);
    expect(project.buildScripts).toEqual([]);
    expect(filesOf(project)["checks/integration.rs"]).toBe("testTarget");
    expect(filesOf(project)["build.rs"]).toBeNull();
  });

  describe("finding targets by place beside listed ones", () => {
    const layout = {
      "src/lib.rs": "",
      "src/main.rs": "",
      "src/cli.rs": "",
      "src/bin/admin.rs": "",
      "tests/listed.rs": "",
      "tests/orders.rs": "",
      "benches/load.rs": "",
      "examples/demo.rs": "",
    };
    const bin = ["[[bin]]", 'name = "cli"', 'path = "src/cli.rs"'];
    const test = ["[[test]]", 'name = "listed"', 'path = "tests/listed.rs"'];
    const lib = ["[lib]", 'name = "shop_core"', 'path = "src/lib.rs"'];

    function namesIn(edition: string | null, ...rest: string[]): string {
      write({
        ...layout,
        "Cargo.toml": cargo([
          "[package]",
          'name = "shop"',
          ...(edition === null ? [] : [`edition = "${edition}"`]),
          ...rest,
        ]),
      });
      const pkg = packageAt(discoverRustProject(root), ".");
      return pkg.targets
        .map((target) => `${target.kind}:${target.name}`)
        .join(" ");
    }

    const rest = "bench:load example:demo";

    it.each([null, "2015"])(
      "leaves out the rest of a listed kind in the 2015 edition (written as %j)",
      (edition) => {
        expect(namesIn(edition)).toBe(
          `lib:shop bin:shop bin:admin test:listed test:orders ${rest}`,
        );
        expect(namesIn(edition, ...bin)).toBe(
          `lib:shop bin:cli test:listed test:orders ${rest}`,
        );
        expect(namesIn(edition, ...test)).toBe(
          `lib:shop bin:shop bin:admin test:listed ${rest}`,
        );
        expect(namesIn(edition, ...lib)).toBe(
          `lib:shop_core bin:shop bin:admin test:listed test:orders ${rest}`,
        );
      },
    );

    it("finds both in the 2015 edition when autobins is true", () => {
      expect(namesIn("2015", "autobins = true", ...bin)).toBe(
        `lib:shop bin:cli bin:shop bin:admin test:listed test:orders ${rest}`,
      );
    });

    it("counts an empty list as listing the kind", () => {
      write({
        ...layout,
        "Cargo.toml": cargo(["bin = []", "[package]", 'name = "shop"']),
      });
      const pkg = packageAt(discoverRustProject(root), ".");

      expect(pkg.targets.map((target) => target.kind)).toEqual([
        "lib",
        "test",
        "test",
        "bench",
        "example",
      ]);
    });

    it("takes the edition a package inherits from its workspace", () => {
      write({
        ...layout,
        "Cargo.toml": cargo([
          "[workspace]",
          "[workspace.package]",
          'edition = "2015"',
          "[package]",
          'name = "shop"',
          "edition.workspace = true",
          ...bin,
        ]),
      });
      const pkg = packageAt(discoverRustProject(root), ".");

      expect(
        pkg.targets
          .filter((target) => target.kind === "bin")
          .map((target) => target.name),
      ).toEqual(["cli"]);
    });

    it.each(["2018", "2021", "2024"])("finds both in edition %s", (edition) => {
      expect(namesIn(edition, ...bin)).toBe(
        `lib:shop bin:cli bin:shop bin:admin test:listed test:orders ${rest}`,
      );
      expect(namesIn(edition, ...test)).toBe(
        `lib:shop bin:shop bin:admin test:listed test:orders ${rest}`,
      );
      expect(namesIn(edition, "autobins = false", ...bin)).toBe(
        `lib:shop bin:cli test:listed test:orders ${rest}`,
      );
    });

    it("leaves out hidden files", () => {
      write({
        "Cargo.toml": cargo(["[package]", 'name = "shop"', 'edition = "2021"']),
        "tests/.draft.rs": "",
        "tests/.old/main.rs": "",
        "tests/mod.rs": "",
      });

      expect(targetsOf(packageAt(discoverRustProject(root), "."))).toEqual([
        ["test", "mod", "mod", "tests/mod.rs"],
      ]);
    });
  });

  describe("the place of a listed target with no path", () => {
    function rootsIn(
      edition: string,
      listed: string[],
      files: string[],
    ): string[][] {
      write({
        "Cargo.toml": cargo([
          "[package]",
          'name = "shop"',
          `edition = "${edition}"`,
          ...listed,
        ]),
        ...Object.fromEntries(files.map((file) => [file, ""])),
      });
      return targetsOf(packageAt(discoverRustProject(root), ".")).map(
        ([kind, name, , file]) => [kind ?? "", name ?? "", file ?? ""],
      );
    }

    const cli = ["[[bin]]", 'name = "cli"'];

    it("is src/<name>.rs for a library in the 2015 edition when there is no src/lib.rs", () => {
      expect(
        rootsIn("2015", ["[lib]", 'name = "shop_core"'], ["src/shop_core.rs"]),
      ).toEqual([["lib", "shop_core", "src/shop_core.rs"]]);
    });

    it.each([
      [["src/cli.rs"], "src/cli.rs"],
      [["src/main.rs"], "src/main.rs"],
      [["src/bin/main.rs"], "src/bin/main.rs"],
      [["src/bin/cli.rs", "src/cli.rs"], "src/bin/cli.rs"],
      [["src/bin/cli/main.rs"], "src/bin/cli/main.rs"],
    ])("finds a 2015 binary among %j", (files, place) => {
      expect(rootsIn("2015", cli, files)).toEqual([["bin", "cli", place]]);
    });

    it("looks only in the usual places in later editions, and beside a library", () => {
      expect(rootsIn("2018", cli, ["src/cli.rs"])).toEqual([
        ["bin", "cli", "src/bin/cli.rs"],
      ]);
      expect(rootsIn("2015", cli, ["src/lib.rs", "src/cli.rs"])).toEqual([
        ["lib", "shop", "src/lib.rs"],
        ["bin", "cli", "src/bin/cli.rs"],
      ]);
    });
  });

  it("marks a proc-macro library", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop-derive"',
        "",
        "[lib]",
        "proc-macro = true",
      ]),
      "src/lib.rs": "",
    });
    const pkg = packageAt(discoverRustProject(root), ".");

    expect(
      pkg.targets.map((target) => [target.kind, target.procMacro]),
    ).toEqual([["lib", true]]);
    expect(pkg.edition).toBe("2015");
  });

  it("reads a workspace's members, exclusions and the packages its members reach by path", () => {
    write({
      "Cargo.toml": cargo([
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
        'serde = "1.0"',
      ]),
      "crates/basket/Cargo.toml": cargo([
        "[package]",
        'name = "basket"',
        "version.workspace = true",
        "edition.workspace = true",
        "",
        "[dependencies]",
        "ledger = { workspace = true }",
        'util = { path = "../../shared/util" }',
        "serde = { workspace = true }",
      ]),
      "crates/basket/src/lib.rs": "",
      "crates/ledger/Cargo.toml": cargo([
        "[package]",
        'name = "ledger"',
        'version = "2.4.0"',
      ]),
      "crates/ledger/src/lib.rs": "",
      "crates/legacy/Cargo.toml": cargo(["[package]", 'name = "legacy"']),
      "crates/legacy/src/lib.rs": "",
      "crates/notes.md": "not a package\n",
      "shared/util/Cargo.toml": cargo(["[package]", 'name = "util"']),
      "shared/util/src/lib.rs": "",
      "tools/cli/Cargo.toml": cargo(["[package]", 'name = "shop-cli"']),
      "tools/cli/src/main.rs": "",
      "tools/scratch/Cargo.toml": cargo(["[package]", 'name = "scratch"']),
      "tools/scratch/src/main.rs": "",
    });
    const project = discoverRustProject(root);

    expect(project.workspaces.map((ws) => relative(ws.root))).toEqual([""]);
    expect(
      project.workspaces[0]?.members.map((member) => relative(member.dir)),
    ).toEqual(["crates/basket", "crates/ledger", "shared/util", "tools/cli"]);
    expect(packageAt(project, "crates/legacy").workspace).toBeNull();
    expect(packageAt(project, "tools/scratch").workspace).toBeNull();

    const basket = packageAt(project, "crates/basket");
    expect([basket.version, basket.edition]).toEqual(["2.4.0", "2024"]);
    expect(
      basket.dependencies.map((dep) => [
        dep.name,
        dep.requirement,
        relative(dep.path),
      ]),
    ).toEqual([
      ["ledger", "2.4.0", "crates/ledger"],
      ["util", null, "shared/util"],
      ["serde", "1.0", null],
    ]);
    expect(packageAt(project, "crates/ledger").edition).toBe("2015");
    expect(project.unread).toEqual([]);
  });

  it("lets a members entry without a wildcard win over an exclusion below it", () => {
    write({
      "Cargo.toml": cargo([
        "[workspace]",
        'members = ["services"]',
        'exclude = ["services"]',
      ]),
      "services/Cargo.toml": cargo(["[package]", 'name = "services"']),
      "services/src/lib.rs": "",
    });
    const project = discoverRustProject(root);

    expect(packageAt(project, "services").workspace?.root).toBe(root);
  });

  it("matches members with ** across folders and [..] classes", () => {
    write({
      "Cargo.toml": cargo([
        "[workspace]",
        'members = ["services/**/api-[ab]"]',
      ]),
      "services/eu/west/api-a/Cargo.toml": cargo(["[package]", 'name = "a"']),
      "services/api-b/Cargo.toml": cargo(["[package]", 'name = "b"']),
      "services/eu/api-c/Cargo.toml": cargo(["[package]", 'name = "c"']),
    });
    const project = discoverRustProject(root);

    expect(
      project.workspaces[0]?.members.map((member) => member.name).sort(),
    ).toEqual(["a", "b"]);
  });

  it.each([
    ["services/**", ["eu", "us", "west"]],
    ["services/**/", ["eu", "us", "west"]],
    ["services/**/*", ["eu", "us", "west"]],
    ["services/*/", ["eu", "us"]],
    ["services/[!e]*", ["us"]],
    ["services/?s", ["us"]],
    ["**", ["eu", "services", "us", "west"]],
  ])("matches members with %s", (entry, names) => {
    write({
      "Cargo.toml": cargo(["[workspace]", `members = ["${entry}"]`]),
      "services/Cargo.toml": cargo(["[package]", 'name = "services"']),
      "services/eu/Cargo.toml": cargo(["[package]", 'name = "eu"']),
      "services/eu/west/Cargo.toml": cargo(["[package]", 'name = "west"']),
      "services/us/Cargo.toml": cargo(["[package]", 'name = "us"']),
    });
    const project = discoverRustProject(root);

    expect(
      project.workspaces[0]?.members.map((member) => member.name).sort(),
    ).toEqual(names);
    expect(project.unread).toEqual([]);
  });

  it("puts a package in the workspace its package.workspace gives, past a nearer one", () => {
    write({
      "app/Cargo.toml": cargo([
        "[workspace]",
        'members = ["tools/fmt", "../shared"]',
      ]),
      "app/tools/Cargo.toml": cargo(["[workspace]"]),
      "app/tools/fmt/Cargo.toml": cargo([
        "[package]",
        'name = "fmt"',
        'workspace = "../.."',
      ]),
      "shared/Cargo.toml": cargo([
        "[package]",
        'name = "shared"',
        'workspace = "../app"',
      ]),
      "other/Cargo.toml": cargo([
        "[package]",
        'name = "other"',
        'workspace = "../missing"',
      ]),
    });
    const project = discoverRustProject(root);

    expect(
      project.workspaces.map((ws) => [
        relative(ws.root),
        ws.members.map((member) => member.name).sort(),
      ]),
    ).toEqual([["app", ["fmt", "shared"]]]);
    expect(packageAt(project, "other").workspace).toBeNull();
  });

  it("takes the build script from the path Cargo.toml writes", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop"',
        'build = "tools/generate.rs"',
      ]),
      "build.rs": "",
      "src/lib.rs": "",
      "tools/generate.rs": "",
    });
    const project = discoverRustProject(root);

    expect(project.buildScripts.map(relative)).toEqual(["tools/generate.rs"]);
  });

  it("reports a lock file it cannot read once, and leaves the locked versions unknown", () => {
    const member = (name: string): string =>
      cargo(["[package]", `name = "${name}"`, "[dependencies]", 'http = "1"']);
    write({
      "Cargo.toml": cargo(["[workspace]", 'members = ["basket", "ledger"]']),
      "Cargo.lock": "[[package\nname = ",
      "basket/Cargo.toml": member("basket"),
      "ledger/Cargo.toml": member("ledger"),
    });
    const project = discoverRustProject(root);

    expect(project.unread).toEqual([
      {
        where: "Cargo.lock",
        reason: expect.stringContaining("it is not valid TOML"),
      },
    ]);
    expect(
      ["basket", "ledger"].map(
        (dir) => packageAt(project, dir).dependencies[0]?.locked,
      ),
    ).toEqual([null, null]);
  });

  it("reports a version the workspace does not have", () => {
    write({
      "Cargo.toml": cargo(["[workspace]", 'members = ["basket"]']),
      "basket/Cargo.toml": cargo([
        "[package]",
        'name = "basket"',
        "version.workspace = true",
      ]),
    });
    const project = discoverRustProject(root);

    expect(project.unread).toEqual([
      {
        where: "basket/Cargo.toml",
        reason:
          "it takes package.version from its workspace, which has no value for them",
      },
    ]);
  });

  it("puts a package in the nearest workspace above it, and a nested workspace's packages in that one", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop"',
        "",
        "[workspace]",
        'members = ["plugins/*"]',
      ]),
      "src/main.rs": "",
      "plugins/tax/Cargo.toml": cargo(["[package]", 'name = "tax"']),
      "plugins/tax/src/lib.rs": "",
      "wasm/Cargo.toml": cargo(["[workspace]", 'members = ["parser"]']),
      "wasm/parser/Cargo.toml": cargo(["[package]", 'name = "parser"']),
      "wasm/parser/src/lib.rs": "",
    });
    const project = discoverRustProject(root);

    expect(
      project.workspaces.map((ws) => [
        relative(ws.root),
        ws.members.map((member) => member.name),
      ]),
    ).toEqual([
      ["", ["shop", "tax"]],
      ["wasm", ["parser"]],
    ]);
  });

  it("takes each dependency's version from its workspace's lock file", () => {
    write({
      "Cargo.toml": cargo(["[workspace]", 'members = ["basket", "ledger"]']),
      "Cargo.lock": cargo([
        "version = 4",
        "",
        "[[package]]",
        'name = "basket"',
        'version = "0.1.0"',
        'dependencies = ["http 1.1.0", "serde"]',
        "",
        "[[package]]",
        'name = "ledger"',
        'version = "0.1.0"',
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
      ]),
      "basket/Cargo.toml": cargo([
        "[package]",
        'name = "basket"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'web = { package = "http", version = "1" }',
        'serde = "1.0"',
      ]),
      "basket/src/lib.rs": "",
      "ledger/Cargo.toml": cargo([
        "[package]",
        'name = "ledger"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'http = "0.2"',
      ]),
      "ledger/src/lib.rs": "",
    });
    const project = discoverRustProject(root);

    expect(project.workspaces[0]?.lockFile).toBe(path.join(root, "Cargo.lock"));
    expect(
      packageAt(project, "basket").dependencies.map((dep) => [
        dep.name,
        dep.package,
        dep.requirement,
        dep.locked,
      ]),
    ).toEqual([
      ["web", "http", "1", "1.1.0"],
      ["serde", "serde", "1.0", "1.0.210"],
    ]);
    expect(
      packageAt(project, "ledger").dependencies.map((dep) => dep.locked),
    ).toEqual(["0.2.12"]);
  });

  it("keeps two versions of one crate apart, whichever key or table they are under", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop"',
        'version = "0.1.0"',
        "",
        "[dependencies]",
        'http_02 = { package = "http", version = "0.2" }',
        'http = "1"',
        "",
        "[target.'cfg(windows)'.dependencies]",
        'windows-sys = "0.52"',
        "",
        "[target.'cfg(unix)'.dev-dependencies]",
        'windows_new = { package = "windows-sys", version = "~0.59" }',
      ]),
      "Cargo.lock": cargo([
        "[[package]]",
        'name = "shop"',
        'version = "0.1.0"',
        'dependencies = ["http 0.2.12", "http 1.1.0", "windows-sys 0.52.0", "windows-sys 0.59.0"]',
      ]),
      "src/lib.rs": "",
    });

    expect(
      packageAt(discoverRustProject(root), ".").dependencies.map((dep) => [
        dep.name,
        dep.locked,
      ]),
    ).toEqual([
      ["http_02", "0.2.12"],
      ["http", "1.1.0"],
      ["windows_sys", "0.52.0"],
      ["windows_new", "0.59.0"],
    ]);
  });

  it("reports manifests it cannot read and entries that point at nothing", () => {
    write({
      "Cargo.toml": cargo(["[workspace]", 'members = ["basket", "missing/*"]']),
      "basket/Cargo.toml": cargo([
        "[package]",
        'name = "basket"',
        "",
        "[dependencies]",
        'outside = { path = "../../elsewhere" }',
        "ledger = { workspace = true }",
      ]),
      "basket/src/lib.rs": "",
      "broken/Cargo.toml": "[package\nname = ",
    });
    const project = discoverRustProject(root);

    expect(project.unread.map((entry) => entry.where)).toEqual([
      "broken/Cargo.toml",
      "basket/Cargo.toml",
      "basket/Cargo.toml",
      "Cargo.toml",
    ]);
    expect(project.unread.map((entry) => entry.reason)).toEqual([
      expect.stringContaining("it is not valid TOML"),
      expect.stringContaining(
        "the path dependency outside points at ../elsewhere",
      ),
      "it takes ledger from its workspace, which has no value for them",
      'its members entry "missing/*" doesn\'t match a package',
    ]);
    expect(
      packageAt(project, "basket").dependencies.map((dep) => [
        dep.name,
        dep.package,
        dep.requirement,
      ]),
    ).toEqual([
      ["outside", "outside", null],
      ["ledger", "ledger", null],
    ]);
  });

  it("leaves a crate's edition unknown when its workspace is above the project root", () => {
    write({
      "Cargo.toml": cargo([
        "[workspace]",
        'members = ["crates/*"]',
        "",
        "[workspace.package]",
        'edition = "2021"',
        "",
        "[workspace.dependencies]",
        'serde = "1.0"',
      ]),
      "crates/basket/Cargo.toml": cargo([
        "[package]",
        'name = "basket"',
        "edition.workspace = true",
        "",
        "[dependencies]",
        "serde = { workspace = true }",
      ]),
      "crates/basket/src/lib.rs": "",
    });
    const inner = path.join(root, "crates", "basket");
    const project = discoverRustProject(inner);
    const basket = project.packages.get(inner);

    expect(basket?.edition).toBeNull();
    expect(basket?.workspace).toBeNull();
    expect(basket?.dependencies.map((dep) => dep.name)).toEqual(["serde"]);
    expect(project.unread).toEqual([
      {
        where: "Cargo.toml",
        reason:
          "it takes package.edition, serde from a workspace, and the project has no workspace root at or above it",
      },
    ]);
  });

  it("leaves out a crate only a [patch] entry reaches, and a cargo vendor copy", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop"',
        "",
        "[patch.crates-io]",
        'tower = { path = "forks/tower" }',
      ]),
      "src/main.rs": "",
      "forks/tower/Cargo.toml": cargo(["[package]", 'name = "tower"']),
      "forks/tower/src/lib.rs": "",
      "third_party/serde/Cargo.toml": cargo(["[package]", 'name = "serde"']),
      "third_party/serde/.cargo-checksum.json": "{}",
      "third_party/serde/src/lib.rs": "",
    });
    const project = discoverRustProject(root);

    expect(
      project.carried.map((crate) => [relative(crate.dir), crate.reason]),
    ).toEqual([
      ["forks/tower", "patch"],
      ["third_party/serde", "vendored"],
    ]);
    expect([...project.packages.values()].map((pkg) => pkg.name)).toEqual([
      "shop",
    ]);
    expect(Object.keys(filesOf(project))).toEqual(["src/main.rs"]);
  });

  it("reads a patched crate that a member also depends on by path", () => {
    write({
      "Cargo.toml": cargo([
        "[package]",
        'name = "shop"',
        "",
        "[dependencies]",
        'tower = { path = "forks/tower" }',
        "",
        "[patch.crates-io]",
        'tower = { path = "forks/tower" }',
      ]),
      "src/main.rs": "",
      "forks/tower/Cargo.toml": cargo(["[package]", 'name = "tower"']),
      "forks/tower/src/lib.rs": "",
    });
    const project = discoverRustProject(root);

    expect(project.carried).toEqual([]);
    expect(project.packages.size).toBe(2);
  });

  it("skips Cargo's output folder, and keeps a module folder named target", () => {
    write({
      "Cargo.toml": cargo(["[package]", 'name = "deploy"']),
      "src/lib.rs": "mod target;\n",
      "src/target/mod.rs": "",
      "target/release/build/out.rs": "",
      "out/elsewhere/CACHEDIR.TAG": "",
      "out/elsewhere/debug/gen.rs": "",
      "out/target/CACHEDIR.TAG":
        "Signature: 8a477f597d28d172789f06886806bc55\n",
      "out/target/debug/gen.rs": "",
      "node_modules/pkg/wasm.rs": "",
      ".cargo/registry/src/lib.rs": "",
    });
    const project = discoverRustProject(root);

    expect(Object.keys(filesOf(project))).toEqual([
      "out/elsewhere/debug/gen.rs",
      "src/lib.rs",
      "src/target/mod.rs",
    ]);
  });

  it("counts a fixture crate inside another package's tests folder as test code", () => {
    write({
      "Cargo.toml": cargo(["[package]", 'name = "shop"']),
      "src/lib.rs": "",
      "tests/fixtures/sample/Cargo.toml": cargo([
        "[package]",
        'name = "sample"',
      ]),
      "tests/fixtures/sample/src/lib.rs": "",
      "src/testing/mod.rs": "",
      "scripts/check.rs": "",
    });
    const project = discoverRustProject(root);

    expect(filesOf(project)).toEqual({
      "scripts/check.rs": null,
      "src/lib.rs": null,
      "src/testing/mod.rs": "testName",
      "tests/fixtures/sample/src/lib.rs": "testTarget",
    });
    expect(
      project.files.find((file) => file.path.endsWith("check.rs"))?.package
        ?.name,
    ).toBe("shop");
  });

  it("gives a file outside every package no package", () => {
    write({
      "Cargo.toml": cargo(["[workspace]", 'members = ["shop"]']),
      "shop/Cargo.toml": cargo(["[package]", 'name = "shop"']),
      "shop/src/lib.rs": "",
      "demo/snippet.rs": "",
    });
    const project = discoverRustProject(root);

    expect(
      project.files.map((file) => [relative(file.path), file.package?.name]),
    ).toEqual([
      ["demo/snippet.rs", undefined],
      ["shop/src/lib.rs", "shop"],
    ]);
  });
});

describe("a project with some files left out", () => {
  function shop(): RustProject {
    write({
      "Cargo.toml": cargo(["[package]", 'name = "shop"']),
      "examples/demo.rs": "fn main() {}\n",
      "src/lib.rs": "mod testing;\n",
      "src/testing/mod.rs": "",
      "tests/orders.rs": "",
    });
    return discoverRustProject(root);
  }

  it("loses its test and example crates, and keeps a testing folder that other modules use", () => {
    const project = shop();
    const without = withoutTestFiles(project);

    expect(Object.keys(filesOf(without))).toEqual([
      "src/lib.rs",
      "src/testing/mod.rs",
    ]);
    expect(without.packages).toBe(project.packages);
  });

  it("keeps the files a run asks for", () => {
    const asked = withFiles(shop(), (file) => file.path.endsWith("lib.rs"));

    expect(Object.keys(filesOf(asked))).toEqual(["src/lib.rs"]);
  });
});
