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

function moduleName(module: RustModule): string {
  return ["crate", ...module.path].join("::");
}

/** Each module's file and marks, with several for a name declared more than once. */
function moduleFiles(crate: CrateModules): Record<string, string | string[]> {
  const files = new Map<string, string[]>();
  for (const module of crate.modules) {
    const name = moduleName(module);
    const marks = [
      relative(module.file),
      ...(module.inline ? ["(inline)"] : []),
      ...(module.testOnly ? ["(test)"] : []),
      ...(module.normalOnly ? ["(not test)"] : []),
    ];
    files.set(name, [...(files.get(name) ?? []), marks.join(" ")]);
  }
  return Object.fromEntries(
    [...files].map(([name, all]) => [
      name,
      all.length === 1 ? (all[0] ?? "") : all,
    ]),
  );
}

/** A library crate with these lines at its root, and these other files, each empty unless it has lines. */
async function libraryOf(
  rootLines: string[],
  others: Record<string, string[]> = {},
): Promise<CrateModules> {
  write({
    "Cargo.toml": lines("[package]", 'name = "shop"', 'edition = "2021"'),
    "src/lib.rs": lines(...rootLines),
    ...Object.fromEntries(
      Object.entries(others).map(([file, text]) => [file, lines(...text)]),
    ),
  });
  return crateModules(targetOf(discoverRustProject(root), "lib"));
}

function missingIn(crate: CrateModules): unknown[][] {
  return crate.unresolved.map((entry) => [
    entry.path.join("::"),
    entry.cfg,
    entry.reason,
  ]);
}

function moduleAt(
  crate: CrateModules,
  written: string,
  file?: string,
): RustModule {
  const found = crate.modules.find(
    (module) =>
      moduleName(module) === written &&
      (file === undefined || relative(module.file) === file),
  );
  if (found === undefined) {
    throw new Error(`no module ${written}`);
  }
  return found;
}

/** A target, written so a test can compare it without the objects around it. */
function brief(target: UseTarget): Record<string, unknown> {
  const rest = "rest" in target ? target.rest.join("::") : "";
  const describe: Record<UseTarget["kind"], () => Record<string, unknown>> = {
    several: () => ({
      kind: "several",
      targets: (target as Extract<UseTarget, { kind: "several" }>).targets.map(
        brief,
      ),
    }),
    module: () => {
      const module = target as Extract<UseTarget, { kind: "module" }>;
      return {
        kind: "module",
        via: module.via,
        module: moduleName(module.module),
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

  it("reads every escape a #[path] can have", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines(
        '#[path = "\\x72outes.rs"]',
        "mod api;",
        '#[path = "caf\\u{e9}.rs"]',
        "mod menu;",
        '#[cfg_attr(unix, path = "unix/\\',
        '    disk.rs")]',
        "mod store;",
      ),
      "src/routes.rs": "",
      "src/café.rs": "",
      "src/unix/disk.rs": "",
    });
    const project = discoverRustProject(root);
    const crate = await crateModules(targetOf(project, "lib"));

    expect(moduleFiles(crate)).toMatchObject({
      "crate::api": "src/routes.rs",
      "crate::menu": "src/café.rs",
      "crate::store": "src/unix/disk.rs",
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
      "crate::live": "src/live.rs (not test)",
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

  it("settles what a cfg says about test builds through not, all, any and literals", async () => {
    const crate = await libraryOf(
      [
        "#[cfg(not(not(test)))]",
        "mod a;",
        "#[cfg(not(any(test, unix)))]",
        "mod b;",
        "#[cfg(any(test, all(test, unix)))]",
        "mod c;",
        "#[cfg(all(not(test), unix))]",
        "mod d;",
        '#[cfg(all(feature = "x", not(feature = "y")))]',
        "mod e;",
        "#[cfg(true)]",
        "mod f;",
        "#[cfg(unix)]",
        "#[cfg(test /* only here */)]",
        "mod g;",
      ],
      {
        "src/a.rs": [],
        "src/b.rs": [],
        "src/c.rs": [],
        "src/d.rs": [],
        "src/e.rs": [],
        "src/f.rs": [],
        "src/g.rs": [],
      },
    );

    expect(moduleFiles(crate)).toEqual({
      crate: "src/lib.rs",
      "crate::a": "src/a.rs (test)",
      "crate::b": "src/b.rs (not test)",
      "crate::c": "src/c.rs (test)",
      "crate::d": "src/d.rs (not test)",
      "crate::e": "src/e.rs",
      "crate::f": "src/f.rs",
      "crate::g": "src/g.rs (test)",
    });
  });

  it("leaves out a module that is in no build", async () => {
    const crate = await libraryOf(
      [
        "#[cfg(any())]",
        "mod a;",
        "#[cfg(false)]",
        "mod b { mod inner; }",
        "#[cfg(not(test))]",
        "mod live;",
        "mod stub;",
      ],
      {
        "src/a.rs": [],
        "src/live.rs": ["#[cfg(test)]", "mod tests;"],
        "src/live/tests.rs": [],
        "src/stub.rs": ["#![cfg(all(test, not(test)))]"],
      },
    );

    expect(moduleFiles(crate)).toEqual({
      crate: "src/lib.rs",
      "crate::live": "src/live.rs (not test)",
    });
    expect(crate.unresolved).toEqual([]);
  });

  it("leaves out a module whose cfg can't be true under the cfg of a module above it, however it is spelled", async () => {
    const crate = await libraryOf(
      [
        "#[cfg(unix)]",
        "mod sys {",
        "    #[cfg(not(unix))]",
        "    mod never;",
        '    #[cfg(not(target_family="unix"))]',
        "    mod windows;",
        '    #[cfg(all(target_family = "unix", feature = "tls"))]',
        "    mod tls;",
        "    #[cfg(windows)]",
        "    mod pipes;",
        '    #[cfg(target_os = "linux")]',
        "    mod linux {",
        '        #[cfg(target_os = "macos")]',
        "        mod kqueue;",
        "    }",
        "}",
        '#[cfg(feature = "tls")]',
        "mod net;",
      ],
      {
        "src/sys/tls.rs": [],
        "src/sys/pipes.rs": [],
        "src/sys/linux/kqueue.rs": [],
        "src/net.rs": ['#![cfg(not(feature="tls"))]'],
      },
    );

    expect(moduleFiles(crate)).toEqual({
      crate: "src/lib.rs",
      "crate::sys": "src/lib.rs (inline)",
      "crate::sys::tls": "src/sys/tls.rs",
      "crate::sys::linux": "src/lib.rs (inline)",
    });
    expect(crate.unresolved).toEqual([]);
  });

  describe("with one name declared more than once", () => {
    it("reads every declaration's file, and the modules below each", async () => {
      const crate = await libraryOf(
        [
          "#[cfg(unix)]",
          '#[path = "unix.rs"]',
          "mod imp;",
          "#[cfg(windows)]",
          '#[path = "windows/mod.rs"]',
          "mod imp;",
        ],
        {
          "src/unix.rs": ["mod fd;"],
          "src/fd.rs": [],
          "src/windows/mod.rs": ["mod handle;"],
          "src/windows/handle.rs": [],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::imp": ["src/unix.rs", "src/windows/mod.rs"],
        "crate::imp::fd": "src/fd.rs",
        "crate::imp::handle": "src/windows/handle.rs",
      });
      expect(
        crate.root?.children.get("imp")?.map((module) => relative(module.file)),
      ).toEqual(["src/unix.rs", "src/windows/mod.rs"]);
    });

    it("marks the one compiled for tests and the one that is not", async () => {
      const crate = await libraryOf(
        [
          "#[cfg(test)]",
          '#[path = "fake_client.rs"]',
          "mod client;",
          "#[cfg(not(test))]",
          "mod client;",
        ],
        { "src/fake_client.rs": [], "src/client.rs": [] },
      );

      expect(moduleFiles(crate)["crate::client"]).toEqual([
        "src/fake_client.rs (test)",
        "src/client.rs (not test)",
      ]);
    });

    it("makes one module of two declarations of one file", async () => {
      const crate = await libraryOf(
        [
          "#[cfg(test)]",
          "pub mod util;",
          "#[cfg(not(test))]",
          "mod util;",
          "#[cfg(unix)]",
          "mod sys;",
          "#[cfg(windows)]",
          "mod sys;",
        ],
        {
          "src/util.rs": ["mod text;"],
          "src/util/text.rs": [],
          "src/sys.rs": [],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::util": "src/util.rs",
        "crate::util::text": "src/util/text.rs",
        "crate::sys": "src/sys.rs",
      });
    });

    it("keeps two modules of one file whose modules are in different folders", async () => {
      const crate = await libraryOf(
        [
          "#[cfg(unix)]",
          "mod util;",
          "#[cfg(windows)]",
          '#[path = "util.rs"]',
          "mod util;",
        ],
        {
          "src/util.rs": ["mod text;"],
          "src/util/text.rs": [],
          "src/text.rs": [],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::util": ["src/util.rs", "src/util.rs"],
        "crate::util::text": ["src/util/text.rs", "src/text.rs"],
      });
    });

    it("keeps a declaration whose file is missing beside one that was read", async () => {
      const crate = await libraryOf(
        [
          '#[cfg(feature = "private")]',
          "mod billing;",
          '#[cfg(not(feature = "private"))]',
          '#[path = "billing_open.rs"]',
          "mod billing;",
          "#[cfg(unix)]",
          "mod gone;",
          "#[cfg(windows)]",
          "mod gone;",
        ],
        { "src/billing_open.rs": [] },
      );

      expect(moduleFiles(crate)["crate::billing"]).toBe("src/billing_open.rs");
      expect(
        crate.root?.missingChildren.get("billing")?.map((entry) => entry.cfg),
      ).toEqual([['feature = "private"']]);
      expect(
        crate.root?.missingChildren.get("gone")?.map((entry) => entry.cfg),
      ).toEqual([["unix"], ["windows"]]);
    });

    it("tells two inline modules apart by where they start", async () => {
      const crate = await libraryOf([
        "#[cfg(unix)]",
        "mod imp {",
        "    use super::unix_only;",
        "    mod deep { use super::deep_unix; }",
        "}",
        "#[cfg(windows)]",
        "mod imp {",
        "    use super::windows_only;",
        "    mod deep { use super::deep_windows; }",
        "}",
      ]);
      const tree = await parseRust(
        fs.readFileSync(path.join(root, "src/lib.rs"), "utf8"),
      );
      const places = usePathsIn(tree.rootNode).map((use) => {
        const from = innerModule(crate.root as RustModule, use.inlineModules);
        return [
          use.segments[1],
          from === null ? null : moduleName(from),
          crate.modules.indexOf(from as RustModule),
        ];
      });

      expect(places).toEqual([
        ["unix_only", "crate::imp", 1],
        ["deep_unix", "crate::imp::deep", 2],
        ["windows_only", "crate::imp", 3],
        ["deep_windows", "crate::imp::deep", 4],
      ]);
    });
  });

  describe("with a path under a cfg_attr", () => {
    it("reads each file the module can be, the one its name gives included", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(unix, path = "sys/unix.rs")]',
          '#[cfg_attr(windows, path = "sys/windows.rs")]',
          "mod imp;",
        ],
        {
          "src/sys/unix.rs": ["mod fd;"],
          "src/sys/fd.rs": [],
          "src/sys/windows.rs": [],
          "src/imp.rs": [],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::imp": ["src/sys/unix.rs", "src/sys/windows.rs", "src/imp.rs"],
        "crate::imp::fd": "src/sys/fd.rs",
      });
    });

    it("reads the files that exist, and does not expect one its name gives", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(unix, path = "unix.rs")]',
          '#[cfg_attr(windows, path = "windows.rs")]',
          "mod imp;",
        ],
        { "src/unix.rs": [] },
      );

      expect(moduleFiles(crate)["crate::imp"]).toBe("src/unix.rs");
      expect(missingIn(crate)).toEqual([
        ["imp", ["windows"], "its #[path] file windows.rs does not exist"],
      ]);
    });

    it("reports every place when none of them is there", async () => {
      const crate = await libraryOf([
        '#[cfg_attr(feature = "private", path = "imp_ee.rs")]',
        "mod imp;",
      ]);

      expect(missingIn(crate)).toEqual([
        [
          "imp",
          ['feature = "private"'],
          "its #[path] file imp_ee.rs does not exist",
        ],
        ["imp", [], "neither imp.rs nor imp/mod.rs exists"],
      ]);
    });

    it("takes the first path an item has in each build", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(unix, path = "a1.rs")] #[path = "a2.rs"]',
          "mod a;",
          '#[path = "b1.rs"] #[cfg_attr(unix, path = "b2.rs")]',
          "mod b;",
          '#[cfg_attr(all(), path = "c1.rs")]',
          "mod c;",
          '#[cfg_attr(any(), path = "d1.rs")]',
          "mod d;",
        ],
        Object.fromEntries(
          ["a", "a1", "a2", "b", "b1", "b2", "c", "c1", "d", "d1"].map(
            (name) => [`src/${name}.rs`, []],
          ),
        ),
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::a": ["src/a1.rs", "src/a2.rs"],
        "crate::b": "src/b1.rs",
        "crate::c": "src/c1.rs",
        "crate::d": "src/d.rs",
      });
    });

    it("settles test, and what is not under it is left out of tests", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(test, path = "fake_client.rs")]',
          "mod client;",
          '#[cfg_attr(not(test), path = "live_clock.rs")]',
          "mod clock;",
          '#[cfg_attr(all(test, unix), path = "fake_disk.rs")]',
          "mod disk;",
          '#[cfg_attr(test, path = "fake_mail.rs")]',
          "mod mail;",
        ],
        {
          "src/fake_client.rs": [],
          "src/client.rs": [],
          "src/live_clock.rs": [],
          "src/clock.rs": [],
          "src/fake_disk.rs": [],
          "src/disk.rs": [],
          "src/fake_mail.rs": [],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::client": [
          "src/fake_client.rs (test)",
          "src/client.rs (not test)",
        ],
        "crate::clock": ["src/live_clock.rs (not test)", "src/clock.rs (test)"],
        "crate::disk": ["src/fake_disk.rs (test)", "src/disk.rs"],
        "crate::mail": "src/fake_mail.rs (test)",
      });
      expect(missingIn(crate)).toEqual([
        ["mail", [], "neither mail.rs nor mail/mod.rs exists"],
      ]);
    });

    it("opens a cfg_attr out when it is inside another or beside other attributes", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(unix, allow(dead_code), cfg_attr(feature = "x", path = r"a1.rs"))]',
          "mod a;",
          '#[cfg_attr(unix, /* where */ path = "b1.rs",)]',
          "mod b;",
        ],
        { "src/a.rs": [], "src/a1.rs": [], "src/b.rs": [], "src/b1.rs": [] },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::a": ["src/a1.rs", "src/a.rs"],
        "crate::b": ["src/b1.rs", "src/b.rs"],
      });
    });

    it("looks for an inline module's files in each folder the path can be", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(unix, path = "unix_sys")]',
          "mod sys { mod fd; mod both; mod gone; }",
          '#[cfg_attr(test, path = "fake_net")]',
          "mod net { mod socket; }",
        ],
        {
          "src/unix_sys/fd.rs": [],
          "src/unix_sys/both.rs": [],
          "src/sys/both.rs": [],
          "src/fake_net/socket.rs": [],
          "src/net/socket.rs": [],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::sys": "src/lib.rs (inline)",
        "crate::sys::fd": "src/unix_sys/fd.rs",
        "crate::sys::both": ["src/unix_sys/both.rs", "src/sys/both.rs"],
        "crate::net": "src/lib.rs (inline)",
        "crate::net::socket": [
          "src/fake_net/socket.rs (test)",
          "src/net/socket.rs (not test)",
        ],
      });
      expect(missingIn(crate)).toEqual([
        ["sys::gone", [], "neither gone.rs nor gone/mod.rs exists"],
      ]);
    });

    it("reads a cfg that a cfg_attr adds, outside a module or inside it", async () => {
      const crate = await libraryOf(
        [
          "#[cfg_attr(all(), cfg(test))]",
          "mod a;",
          "#[cfg_attr(unix, cfg(test))]",
          "mod b;",
          "#[cfg_attr(not(test), cfg(any()))]",
          "mod c;",
          "mod d;",
          "mod e { #![cfg_attr(not(test), cfg(false))] }",
        ],
        {
          "src/a.rs": [],
          "src/b.rs": [],
          "src/c.rs": [],
          "src/d.rs": ["#![cfg_attr(all(), cfg(test))]"],
        },
      );

      expect(moduleFiles(crate)).toEqual({
        crate: "src/lib.rs",
        "crate::a": "src/a.rs (test)",
        "crate::b": "src/b.rs",
        "crate::c": "src/c.rs (test)",
        "crate::d": "src/d.rs (test)",
        "crate::e": "src/lib.rs (inline) (test)",
      });
    });
  });

  it.each([
    "#[cfg_attr()]",
    "#[cfg_attr]",
    "#[cfg_attr(unix)]",
    "#[path]",
    "#[path = 1]",
    '#[path = concat!("other", ".rs")]',
  ])("reads past %s, which rustc rejects", async (attribute) => {
    const crate = await libraryOf([attribute, "mod basket;"], {
      "src/basket.rs": [],
      "src/other.rs": [],
    });

    expect(moduleFiles(crate)["crate::basket"]).toBe("src/basket.rs");
  });

  it("takes a path written inside an inline module", async () => {
    const crate = await libraryOf(
      ['mod outer { #![path = "elsewhere"] mod deep; }'],
      { "src/elsewhere/deep.rs": [], "src/outer/deep.rs": [] },
    );

    expect(moduleFiles(crate)["crate::outer::deep"]).toBe(
      "src/elsewhere/deep.rs",
    );
  });

  it("reads a path with the name of a JavaScript object property", async () => {
    const crate = await libraryOf(['#[path = "constructor"]', "mod a;"], {
      "src/constructor": [],
    });

    expect(moduleFiles(crate)["crate::a"]).toBe("src/constructor");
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

  it("lists a file that cannot be parsed as unread, with its reason, and reads every other file", async () => {
    write({
      "Cargo.toml": lines("[package]", 'name = "shop"'),
      "src/lib.rs": lines("mod basket;", "mod ledger;"),
      "src/basket.rs": "",
      "src/ledger.rs": "",
    });
    const project = discoverRustProject(root);
    const modules = await readModules(project, {
      parse: (source, file) =>
        file.endsWith("basket.rs")
          ? Promise.reject(new Error("nested too deep"))
          : parseRust(source),
    });
    const [crate] = modules.crates;

    expect(
      modules.unread.map((file) => [relative(file.path), file.reason]),
    ).toEqual([["src/basket.rs", "it cannot be parsed: nested too deep"]]);
    expect(crate && moduleFiles(crate)).toEqual({
      crate: "src/lib.rs",
      "crate::ledger": "src/ledger.rs",
    });
    expect(crate && missingIn(crate)).toEqual([
      ["basket", [], "basket.rs: it cannot be parsed: nested too deep"],
    ]);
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
      "src/orphan.rs": "",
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
        use.inlineModules.map(({ name }) => name).join("::"),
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
        "#[cfg_attr(all(), cfg(test))]",
        "use insta::assert_snapshot;",
        "#[cfg_attr(unix, test)]",
        "fn on_unix() { use nix::unistd; }",
        "#[cfg(not(not(test)))]",
        "use rstest::rstest;",
        "#[cfg(not(test))]",
        "use hyper::Client;",
        "#[cfg(test)]",
        "// Only for tests.",
        "/* And this. */",
        "use wiremock::Mock;",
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
      ["insta", true],
      ["nix", false],
      ["rstest", true],
      ["hyper", false],
      ["wiremock", true],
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

  describe("through a name the module declares or imports", () => {
    async function scopeCrate(): Promise<{
      project: RustProject;
      crate: CrateModules;
    }> {
      const crate = await libraryOf(
        [
          "pub enum Action { Run, Stop }",
          "#[cfg(unix)]",
          "mod unix;",
          "#[cfg(windows)]",
          "mod windows;",
          "#[cfg(unix)]",
          "use unix as platform;",
          "#[cfg(windows)]",
          "use self::windows as platform;",
          "mod api;",
          "mod jobs;",
        ],
        {
          "src/unix.rs": [],
          "src/windows.rs": [],
          "src/api.rs": ["use super::*;"],
          "src/jobs.rs": ["use super::*;", "enum Action { Retry }"],
        },
      );
      return { project: discoverRustProject(root), crate };
    }

    function resolveFrom(
      project: RustProject,
      from: RustModule,
      written: string,
    ): Record<string, unknown> {
      const segments = written.split("::");
      return brief(
        resolveUsePath({ segments, absolute: false }, from, project),
      );
    }

    const platformSocket = {
      kind: "several",
      targets: [
        { kind: "module", via: "child", module: "crate::unix", rest: "Socket" },
        {
          kind: "module",
          via: "self",
          module: "crate::windows",
          rest: "Socket",
        },
      ],
    };

    it("leads to an item the module declares, such as an enum a glob opens", async () => {
      const { project, crate } = await scopeCrate();

      expect(resolveFrom(project, crate.root as RustModule, "Action")).toEqual({
        kind: "module",
        via: "scope",
        module: "crate",
        rest: "Action",
      });
    });

    it("leads through a renamed module to every module the name can be", async () => {
      const { project, crate } = await scopeCrate();

      expect(
        resolveFrom(project, crate.root as RustModule, "platform::Socket"),
      ).toEqual(platformSocket);
    });

    it("leads through a glob to the names of the module it reads", async () => {
      const { project, crate } = await scopeCrate();
      const api = moduleAt(crate, "crate::api");

      expect(resolveFrom(project, api, "platform::Socket")).toEqual(
        platformSocket,
      );
      expect(resolveFrom(project, api, "Action::Run")).toEqual({
        kind: "module",
        via: "scope",
        module: "crate",
        rest: "Action::Run",
      });
    });

    it("takes a name the module declares before one a glob brings in", async () => {
      const { project, crate } = await scopeCrate();

      expect(
        resolveFrom(project, moduleAt(crate, "crate::jobs"), "Action::Retry"),
      ).toEqual({
        kind: "module",
        via: "scope",
        module: "crate::jobs",
        rest: "Action::Retry",
      });
    });

    it("ends a path through two globs that read each other", async () => {
      const crate = await libraryOf([
        "mod a { pub use super::b::*; }",
        "mod b { pub use super::a::*; }",
        "use a::Missing;",
      ]);

      expect(
        resolveFrom(
          discoverRustProject(root),
          crate.root as RustModule,
          "a::Missing",
        ),
      ).toEqual({
        kind: "module",
        via: "child",
        module: "crate::a",
        rest: "Missing",
      });
    });

    it("takes a dependency before an import of the same name, which a use path can't go through", async () => {
      write({
        "Cargo.toml": lines(
          "[package]",
          'name = "shop"',
          'edition = "2021"',
          "[dependencies]",
          'relay = "1.2"',
        ),
        "src/lib.rs": lines(
          "mod prelude { pub use relay::{relay, Client}; }",
          "mod local { pub struct relay; }",
          "fn relay() {}",
        ),
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(targetOf(project, "lib"));
      const relayClient = {
        kind: "external",
        package: "relay",
        requirement: "1.2",
        locked: null,
        rest: "Client",
      };

      expect(
        resolveFrom(
          project,
          moduleAt(crate, "crate::prelude"),
          "relay::Client",
        ),
      ).toEqual(relayClient);
      expect(
        resolveFrom(project, crate.root as RustModule, "relay::Client"),
      ).toEqual(relayClient);
      expect(
        resolveFrom(project, moduleAt(crate, "crate::local"), "relay::Client"),
      ).toEqual({
        kind: "module",
        via: "scope",
        module: "crate::local",
        rest: "relay::Client",
      });
    });

    it("follows a glob to a child module it brings in, past a glob of a dependency", async () => {
      write({
        "Cargo.toml": lines(
          "[package]",
          'name = "shop"',
          'edition = "2021"',
          "[dependencies]",
          'relay = "1.2"',
        ),
        "src/lib.rs": lines(
          "mod inner { pub mod deep { pub struct Thing; } }",
          "mod user { use relay::*; use super::inner::*; }",
        ),
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(targetOf(project, "lib"));

      expect(
        resolveFrom(project, moduleAt(crate, "crate::user"), "deep::Thing"),
      ).toEqual({
        kind: "module",
        via: "scope",
        module: "crate::inner::deep",
        rest: "Thing",
      });
    });

    it("goes into each glob once, however many globs read each other", async () => {
      const names = [
        "a",
        "b",
        "c",
        "d",
        "e",
        "f",
        "g",
        "h",
        "i",
        "j",
        "k",
        "l",
      ];
      const crate = await libraryOf(
        names.flatMap((name) => [`mod ${name};`, `pub use ${name}::*;`]),
        Object.fromEntries(
          names.map((name) => [`src/${name}.rs`, ["use super::*;"]]),
        ),
      );

      expect(
        resolveFrom(
          discoverRustProject(root),
          crate.root as RustModule,
          "ledger::Entry",
        ),
      ).toEqual({ kind: "unlisted", name: "ledger", rest: "Entry" });
    });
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

  describe("through a name declared more than once", () => {
    const unixAndWindows = [
      "#[cfg(unix)]",
      '#[path = "unix.rs"]',
      "mod imp;",
      "#[cfg(windows)]",
      '#[path = "windows.rs"]',
      "mod imp;",
      "mod api;",
    ];
    const its = {
      "src/unix.rs": ["pub mod fd;"],
      "src/fd.rs": [],
      "src/windows.rs": [],
      "src/api.rs": [],
    };
    const bothFiles = (
      target: UseTarget,
    ): (string | readonly string[])[][] | string =>
      target.kind === "several"
        ? target.targets.map((one) =>
            one.kind === "module"
              ? [relative(one.module.file), one.rest]
              : [one.kind, one.rest],
          )
        : target.kind;

    function resolveIn(
      from: RustModule,
      written: string,
      cfgTest = false,
    ): UseTarget {
      const project = discoverRustProject(root);
      const absolute = written.startsWith("::");
      const segments = written.replace(/^::/, "").split("::");
      return resolveUsePath({ segments, absolute, cfgTest }, from, project);
    }

    it.each([
      ["crate", "imp::Socket"],
      ["crate", "self::imp::Socket"],
      ["crate::api", "crate::imp::Socket"],
      ["crate::api", "super::imp::Socket"],
    ])("leads from %s to every module for %s", async (from, written) => {
      const crate = await libraryOf(unixAndWindows, its);
      const target = resolveIn(moduleAt(crate, from), written);

      expect(bothFiles(target)).toEqual([
        ["src/unix.rs", ["Socket"]],
        ["src/windows.rs", ["Socket"]],
      ]);
    });

    it("follows the rest of the path in each of them", async () => {
      const crate = await libraryOf(unixAndWindows, its);
      const api = moduleAt(crate, "crate::api");

      expect(bothFiles(resolveIn(api, "crate::imp::fd::Raw"))).toEqual([
        ["src/fd.rs", ["Raw"]],
        ["src/windows.rs", ["fd", "Raw"]],
      ]);
    });

    it("leads code under a cfg only to the module that cfg can meet", async () => {
      const crate = await libraryOf(
        [...unixAndWindows, "#[cfg(unix)]", "mod listener;"],
        { ...its, "src/listener.rs": [] },
      );
      const target = resolveIn(
        moduleAt(crate, "crate::listener"),
        "super::imp::Socket",
      );

      expect(
        target.kind === "module" && [relative(target.module.file), target.rest],
      ).toEqual(["src/unix.rs", ["Socket"]]);
    });

    it("leads a use under a cfg only to the module that cfg can meet", async () => {
      const crate = await libraryOf(unixAndWindows, its);
      const tree = await parseRust(
        lines('#[cfg(target_family = "windows")]', "use imp::Socket;"),
      );
      const [use] = usePathsIn(tree.rootNode);
      const target = resolveUsePath(
        use as NonNullable<typeof use>,
        crate.root as RustModule,
        discoverRustProject(root),
      );

      expect(target.kind === "module" && relative(target.module.file)).toBe(
        "src/windows.rs",
      );
    });

    it("leads to one module when both declarations are of one file", async () => {
      const crate = await libraryOf(
        ["#[cfg(unix)]", "mod imp;", "#[cfg(windows)]", "mod imp;"],
        { "src/imp.rs": [] },
      );
      const target = resolveIn(crate.root as RustModule, "imp::Socket");

      expect(target.kind).toBe("module");
    });

    const fakeAndLive = [
      "#[cfg(test)]",
      '#[path = "fake_client.rs"]',
      "mod client;",
      "#[cfg(not(test))]",
      '#[path = "live_client.rs"]',
      "mod client;",
      "#[cfg(test)]",
      "mod tests;",
      "mod api;",
    ];
    const theirs = {
      "src/fake_client.rs": [],
      "src/live_client.rs": [],
      "src/tests.rs": [],
      "src/api.rs": [],
    };

    it.each([
      ["crate::api", "crate::client::send", false, "src/live_client.rs"],
      ["crate", "client::send", false, "src/live_client.rs"],
      ["crate::api", "crate::client::send", true, "src/fake_client.rs"],
      ["crate::tests", "super::client::send", false, "src/fake_client.rs"],
    ])(
      "keeps test and normal code apart from %s, for %s (in a test: %s)",
      async (from, written, cfgTest, file) => {
        const crate = await libraryOf(fakeAndLive, theirs);
        const target = resolveIn(moduleAt(crate, from), written, cfgTest);

        expect(target.kind).toBe("module");
        expect(
          target.kind === "module" ? relative(target.module.file) : null,
        ).toBe(file);
      },
    );

    it("keeps them apart when the test module is declared last", async () => {
      const [fake, live] = [fakeAndLive.slice(0, 3), fakeAndLive.slice(3, 6)];
      const crate = await libraryOf([...live, ...fake, "mod api;"], theirs);
      const api = moduleAt(crate, "crate::api");
      const files = [false, true].map((cfgTest) => {
        const target = resolveIn(api, "crate::client::send", cfgTest);
        return target.kind === "module" ? relative(target.module.file) : null;
      });

      expect(files).toEqual(["src/live_client.rs", "src/fake_client.rs"]);
    });

    it("leaves a test module out of normal code when the other is read in every build", async () => {
      const crate = await libraryOf(
        [
          '#[cfg_attr(all(test, unix), path = "fake_client.rs")]',
          "mod client;",
          "mod api;",
        ],
        { "src/fake_client.rs": [], "src/client.rs": [], "src/api.rs": [] },
      );
      const api = moduleAt(crate, "crate::api");
      const normal = resolveIn(api, "crate::client::send");

      expect(
        normal.kind === "module" ? relative(normal.module.file) : null,
      ).toBe("src/client.rs");
      expect(bothFiles(resolveIn(api, "crate::client::send", true))).toEqual([
        ["src/fake_client.rs", ["send"]],
        ["src/client.rs", ["send"]],
      ]);
    });

    it("leads to the test module when there is no other", async () => {
      const crate = await libraryOf(["#[cfg(test)]", "mod fake;", "mod api;"], {
        "src/fake.rs": [],
        "src/api.rs": [],
      });
      const api = moduleAt(crate, "crate::api");

      for (const target of [
        resolveIn(api, "crate::fake::X"),
        resolveIn(crate.root as RustModule, "fake::X"),
      ]) {
        expect(target).toMatchObject({ kind: "module", rest: ["X"] });
      }
    });

    it("leads to both in a test crate, where the harness decides", async () => {
      write({
        "Cargo.toml": lines("[package]", 'name = "shop"'),
        "tests/orders.rs": lines(...fakeAndLive.slice(0, 6)),
        "tests/fake_client.rs": "",
        "tests/live_client.rs": "",
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(targetOf(project, "test", "orders"));
      const target = resolveIn(crate.root as RustModule, "self::client::send");

      expect(bothFiles(target)).toEqual([
        ["tests/fake_client.rs", ["send"]],
        ["tests/live_client.rs", ["send"]],
      ]);
    });

    it("leads to the module that was read and to the declaration that was not", async () => {
      const crate = await libraryOf(
        [
          '#[cfg(feature = "private")]',
          '#[path = "billing_ee.rs"]',
          "mod billing;",
          '#[cfg(not(feature = "private"))]',
          "mod billing;",
          "mod api;",
        ],
        {
          "src/billing.rs": ["pub mod plans;"],
          "src/billing/plans.rs": [],
          "src/api.rs": [],
        },
      );
      const api = moduleAt(crate, "crate::api");
      const target = resolveIn(api, "crate::billing::plans::Plan");

      expect(brief(target)).toEqual({
        kind: "several",
        targets: [
          {
            kind: "module",
            via: "crate",
            module: "crate::billing::plans",
            rest: "Plan",
          },
          {
            kind: "missingModule",
            module: "billing",
            cfg: ['feature = "private"'],
            rest: "plans::Plan",
          },
        ],
      });
    });

    it("leads normal code to a missing module rather than to the test module that was read", async () => {
      const crate = await libraryOf(
        ["#[cfg(test)]", "mod client { }", "#[cfg(not(test))]", "mod client;"],
        {},
      );
      const from = crate.root as RustModule;

      expect(resolveIn(from, "client::send").kind).toBe("missingModule");
      expect(resolveIn(from, "client::send", true).kind).toBe("module");
    });

    it("leads past a module the code can never meet to a dependency of that name", async () => {
      write({
        "Cargo.toml": lines(
          "[package]",
          'name = "shop"',
          'edition = "2021"',
          "[dependencies]",
          'client = "1"',
        ),
        "src/lib.rs": lines("#[cfg(test)]", "mod client { }"),
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(targetOf(project, "lib"));
      const from = crate.root as RustModule;

      expect(resolveIn(from, "client::send").kind).toBe("external");
      expect(resolveIn(from, "client::send", true).kind).toBe("module");
    });
  });

  describe("to a dependency listed more than once", () => {
    async function resolveClient(
      manifest: string[],
      cfgTest = false,
    ): Promise<Record<string, unknown>> {
      write({
        "Cargo.toml": lines(
          "[package]",
          'name = "shop"',
          'version = "0.1.0"',
          'edition = "2021"',
          ...manifest,
        ),
        "Cargo.lock": lines(
          "[[package]]",
          'name = "shop"',
          'version = "0.1.0"',
          'dependencies = ["client-unix", "client-win", "client 1.4.0", "client 2.0.1"]',
          ...["client-unix", "client-win"].flatMap((name) => [
            "[[package]]",
            `name = "${name}"`,
            'version = "0.3.0"',
          ]),
        ),
        "src/lib.rs": "",
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(targetOf(project, "lib"));
      return resolve(
        project,
        crate.root as RustModule,
        "client::send",
        cfgTest,
      );
    }

    const external = (
      name: string,
      requirement: string,
      locked: string,
    ): Record<string, unknown> => ({
      kind: "external",
      package: name,
      requirement,
      locked,
      rest: "send",
    });

    it("leads to each package the key is on some platform", async () => {
      expect(
        await resolveClient([
          "[target.'cfg(unix)'.dependencies]",
          'client = { package = "client-unix", version = "0.3" }',
          "[target.'cfg(windows)'.dependencies]",
          'client = { package = "client-win", version = "0.3" }',
        ]),
      ).toEqual({
        kind: "several",
        targets: [
          external("client-unix", "0.3", "0.3.0"),
          external("client-win", "0.3", "0.3.0"),
        ],
      });
    });

    it("leads to each version the key is on some platform", async () => {
      expect(
        await resolveClient([
          "[target.'cfg(unix)'.dependencies]",
          'client = "1"',
          "[target.'cfg(windows)'.dependencies]",
          'client = "2"',
        ]),
      ).toEqual({
        kind: "several",
        targets: [
          external("client", "1", "1.4.0"),
          external("client", "2", "2.0.1"),
        ],
      });
    });

    it("leads to the one crate that two tables list, and to the normal entry first", async () => {
      const both = [
        "[dev-dependencies]",
        'client = "1.2"',
        "[target.'cfg(unix)'.dependencies]",
        'client = "1"',
      ];

      expect(await resolveClient(both, true)).toEqual(
        external("client", "1", "1.4.0"),
      );
      expect(await resolveClient(both)).toEqual(
        external("client", "1", "1.4.0"),
      );
    });

    it("leads normal code to the normal dependency when the dev one is another package", async () => {
      const both = [
        "[dependencies]",
        'client = "1"',
        "[dev-dependencies]",
        'client = { package = "client-unix", version = "0.3" }',
      ];

      expect(await resolveClient(both)).toEqual(
        external("client", "1", "1.4.0"),
      );
      expect((await resolveClient(both, true)).kind).toBe("several");
    });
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

  it.each([
    ["std::fmt", "standard"],
    ["::std::fmt", "standard"],
    ["serde::Serialize", "external"],
    ["::serde::Serialize", "external"],
    ["Action::Add", "module"],
    ["::Action::Add", "module"],
  ])(
    "leads a 2015 edition path to a crate, or else to an item of the crate root: %s",
    async (written, kind) => {
      write({
        "Cargo.toml": lines(
          "[package]",
          'name = "shop"',
          "[dependencies]",
          'serde = "1"',
        ),
        "src/lib.rs": lines("mod api;"),
        "src/api.rs": "",
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(targetOf(project, "lib"));
      const api = moduleAt(crate, "crate::api");
      const target = resolve(project, api, written);

      expect(target.kind).toBe(kind);
      if (kind === "module") {
        expect(target).toEqual({
          kind: "module",
          via: "crate",
          module: "crate",
          rest: "Action::Add",
        });
      }
    },
  );

  describe("through an extern crate", () => {
    async function resolveFrom(
      edition: string,
      rootLines: string[],
      from: string,
      written: string,
      cfgTest = false,
    ): Promise<Record<string, unknown>> {
      write({
        "Cargo.toml": lines(
          "[package]",
          'name = "shop"',
          `edition = "${edition}"`,
          "[dependencies]",
          'time = "0.3"',
          'chrono = "0.4"',
          'ledger = { path = "ledger" }',
          "[dev-dependencies]",
          'fake-time = "1"',
        ),
        "ledger/Cargo.toml": lines("[package]", 'name = "ledger"'),
        "ledger/src/lib.rs": "",
        "src/lib.rs": lines("mod api { mod v1 { } }", ...rootLines),
      });
      const project = discoverRustProject(root);
      const crate = await crateModules(
        project.packages
          .get(root)
          ?.targets.find(({ kind }) => kind === "lib") as CrateTarget,
      );
      return resolve(project, moduleAt(crate, from), written, cfgTest);
    }

    const time = {
      kind: "external",
      package: "time",
      requirement: "0.3",
      locked: null,
      rest: "Instant",
    };

    it.each(["2015", "2018", "2021", "2024"])(
      "knows the crate root's alias in every module of a %s edition crate",
      async (edition) => {
        const alias = ["extern crate time as clock;"];
        for (const written of [
          "clock::Instant",
          "::clock::Instant",
          "crate::clock::Instant",
          "super::super::clock::Instant",
        ]) {
          expect(
            await resolveFrom(edition, alias, "crate::api::v1", written),
          ).toEqual(time);
        }
      },
    );

    it.each([
      ["2018", "crate::sync", "clock::Instant", "external"],
      ["2018", "crate::sync", "self::clock::Instant", "external"],
      ["2018", "crate::sync::inner", "super::clock::Instant", "external"],
      ["2018", "crate::api", "crate::sync::clock::Instant", "external"],
      ["2018", "crate::sync::inner", "clock::Instant", "unlisted"],
      ["2018", "crate::sync", "::clock::Instant", "unlisted"],
      ["2015", "crate::sync", "self::clock::Instant", "external"],
      ["2015", "crate::sync", "clock::Instant", "module"],
      ["2015", "crate::sync", "::clock::Instant", "module"],
    ])(
      "knows another module's alias only from that module, in %s from %s: %s",
      async (edition, from, written, kind) => {
        const alias = [
          "mod sync { pub extern crate time as clock; mod inner { } }",
        ];
        const target = await resolveFrom(edition, alias, from, written);

        expect(target.kind).toBe(kind);
      },
    );

    it.each(["2015", "2018"])(
      "leads to a package of the project in a %s edition crate",
      async (edition) => {
        expect(
          await resolveFrom(
            edition,
            ["extern crate ledger as books;"],
            "crate::api",
            "books::Entry",
          ),
        ).toMatchObject({ kind: "local", package: "ledger", rest: "Entry" });
      },
    );

    it.each([
      ["2015", "crate::api::v1", "shop::api::v1::List"],
      ["2021", "crate::api::v1", "shop::api::v1::List"],
      ["2021", "crate::api::v1", "::shop::api::v1::List"],
      ["2021", "crate", "self::shop::api::v1::List"],
      ["2021", "crate", "crate::shop::shop::api::v1::List"],
    ])(
      "leads extern crate self to the crate it is in, in %s from %s: %s",
      async (edition, from, written) => {
        expect(
          await resolveFrom(
            edition,
            ["extern crate self as shop;"],
            from,
            written,
          ),
        ).toEqual({
          kind: "module",
          via: "crate",
          module: "crate::api::v1",
          rest: "List",
        });
      },
    );

    it("leads extern crate self to the crate root from another module too", async () => {
      expect(
        await resolveFrom(
          "2021",
          ["mod derive { extern crate self as shop; }"],
          "crate::derive",
          "shop::api::List",
        ),
      ).toMatchObject({ module: "crate::api", rest: "List" });
    });

    it.each([
      ["extern crate std as base;", "base::fmt", "standard", "std"],
      ["extern crate core;", "core::fmt", "standard", "core"],
      ["extern crate time as r#type;", "type::Instant", "external", "time"],
      ["extern crate r#time as clock;", "clock::Instant", "external", "time"],
    ])("reads %s", async (item, written, kind, name) => {
      const target = await resolveFrom("2021", [item], "crate::api", written);

      expect([target.kind, target.package ?? target.crate]).toEqual([
        kind,
        name,
      ]);
    });

    it.each([
      ["extern crate time as _;", "_::Instant"],
      ["fn run() { extern crate time as clock; }", "clock::Instant"],
      ['extern "C" { fn clock(); }', "clock::Instant"],
      ["#[cfg(any())] extern crate time as clock;", "clock::Instant"],
    ])("declares no name for %s", async (item, written) => {
      const target = await resolveFrom(
        "2021",
        [item, "extern crate time as other;"],
        "crate::api",
        written,
      );

      expect(target.kind).toBe("unlisted");
    });

    it("gives the crate's own name when Cargo.toml has no such dependency", async () => {
      expect(
        await resolveFrom(
          "2021",
          ["extern crate md5 as digest;"],
          "crate::api",
          "digest::compute",
        ),
      ).toEqual({ kind: "unlisted", name: "md5", rest: "compute" });
    });

    it("leads a name to every crate that is declared under it", async () => {
      const target = await resolveFrom(
        "2021",
        [
          "#[cfg(unix)]",
          "extern crate time as clock;",
          "#[cfg(windows)]",
          "extern crate chrono as clock;",
        ],
        "crate::api",
        "clock::Instant",
      );

      expect(target).toEqual({
        kind: "several",
        targets: [time, { ...time, package: "chrono", requirement: "0.4" }],
      });
    });

    it("leads to one crate when two declarations are of the same one", async () => {
      const items = [
        "#[cfg(test)]",
        "#[macro_use]",
        "extern crate time as clock;",
        "#[cfg(not(test))]",
        "extern crate time as clock;",
      ];

      for (const cfgTest of [false, true]) {
        expect(
          await resolveFrom("2021", items, "crate", "clock::Instant", cfgTest),
        ).toEqual(time);
      }
    });

    it("leads to one crate through two modules that both declare it", async () => {
      const items = [
        "#[cfg(unix)]",
        "mod imp { pub extern crate time as clock; }",
        "#[cfg(windows)]",
        "mod imp { pub extern crate time as clock; }",
      ];

      expect(
        await resolveFrom("2021", items, "crate", "imp::clock::Instant"),
      ).toEqual(time);
    });

    it.each([
      ["crate", false, "time"],
      ["crate::api", false, "time"],
      ["crate", true, "fake-time"],
      ["crate::api", true, "fake-time"],
    ])(
      "keeps test and normal code apart from %s (in a test: %s)",
      async (from, cfgTest, name) => {
        const target = await resolveFrom(
          "2021",
          [
            "#[cfg(test)]",
            "extern crate fake_time as clock;",
            "#[cfg(not(test))]",
            "extern crate time as clock;",
          ],
          from,
          "clock::Instant",
          cfgTest,
        );

        expect([target.kind, target.package]).toEqual(["external", name]);
      },
    );

    it("comes after a module of the same name, and a leading :: passes the module", async () => {
      const items = [
        "extern crate time as clock;",
        "mod sync { mod clock { } }",
      ];

      expect(
        await resolveFrom("2021", items, "crate::sync", "clock::Instant"),
      ).toMatchObject({ kind: "module", module: "crate::sync::clock" });
      expect(
        await resolveFrom("2021", items, "crate::sync", "::clock::Instant"),
      ).toEqual(time);
    });

    it("comes before a dependency of the same name", async () => {
      expect(
        await resolveFrom(
          "2021",
          ["extern crate time as chrono;"],
          "crate::api",
          "chrono::Instant",
        ),
      ).toEqual(time);
    });
  });
});
