import { afterAll, describe, expect, it } from "vitest";

import { emptyTally } from "@suss/extractor";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  goDeclaredEffectsAt,
  goDeclaredUnits,
  goModuleOps,
  goReadSites,
  goRequestsAt,
  goRouteSets,
} from "./pack.js";

import type { RouteTableDeclaration } from "@suss/recognize";
import type { GoPack } from "./pack.js";
import type { GoNode } from "./parser.js";

afterAll(removePackProjects);

const WIRING = `package wiring

import (
	"example.com/kit"
	renamed "example.com/kit/extra"
)

const Version = "v1"

var (
	Kept    = build
	Ignored int
)

type Options struct{}

func build() {
	kit.Start(func() { kit.Inner() })
}

var started = kit.Boot()
`;

const OTHER = `package wiring

func Elsewhere() {}
`;

describe("the module ops the pack runner hands a pattern", () => {
  it("exports the package-level names the file itself declares, a name bound to another one included", async () => {
    const at = await packProject({
      "wiring/wiring.go": WIRING,
      "wiring/other.go": OTHER,
    });
    const names = at
      .module("wiring/wiring.go")
      .exports()
      .map((member) => member.name)
      .sort();

    expect(names).toEqual([
      "Ignored",
      "Kept",
      "Options",
      "Version",
      "build",
      "started",
    ]);
  });

  it("lists the calls outside every function for the package body, and every call for the file", async () => {
    const at = await packProject({ "wiring/wiring.go": WIRING });
    const module = at.module("wiring/wiring.go");
    const callees = (scope: "moduleBody" | "file") =>
      module.calls(scope).map((call) => call.calleeText());

    expect(callees("moduleBody")).toEqual(["kit.Boot"]);
    expect(callees("file")).toEqual(["kit.Start", "kit.Inner", "kit.Boot"]);
  });

  it("says which names the file binds to a package imported whole, under its own name or a renamed one", async () => {
    const at = await packProject({ "wiring/wiring.go": WIRING });
    const file = at
      .files()
      .find((one) => one.displayPath.endsWith("wiring.go"));
    const module = goModuleOps(file?.parsed as never, at.db);

    expect([
      ...(module.importedWhole?.([
        "example.com/kit",
        "example.com/kit/extra",
      ]) ?? []),
    ]).toEqual(["kit", "renamed"]);
  });
});

describe("the pack runner", () => {
  it("composes a pack's route table over every file it is given", async () => {
    const table: RouteTableDeclaration = {
      roots: { kinds: { router: 0 }, children: { in: "receiver" }, in: "file" },
      joins: "asWritten",
      loops: [],
      roles: {
        get: {
          role: "serves",
          methods: ["GET"],
          path: [{ at: 0 }],
          handler: { value: [{ at: 1 }] },
        },
      },
    };
    const at = await packProject({
      "main.go": `package main

func main() {
	r := router()
	r.get("/ping", ping)
}
`,
    });
    const pack: GoPack = {
      name: "made-up",
      protocol: "http",
      routes: [{ table }],
    };
    const [set] = goRouteSets(at.files(), [pack], at.db);

    expect(set?.pack.name).toBe("made-up");
    expect(
      set?.set.outcomes.map((outcome) =>
        outcome.kind === "route" ? `${outcome.method} ${outcome.path}` : null,
      ),
    ).toEqual(["GET /ping"]);
    expect(goRouteSets(at.files(), [{ ...pack, routes: [] }], at.db)).toEqual(
      [],
    );
  });

  it("puts a discovery pattern that throws on its pack's tally and finds nothing for it", async () => {
    const at = await packProject({ "main.go": "package main\n" });
    const tally = emptyTally();
    const pack: GoPack = {
      name: "throws",
      protocol: "in-process",
      declaredDiscovery: [
        {
          kind: "handler",
          match: {
            type: "manifest",
            entries: () => {
              throw new Error("made-up failure");
            },
          },
        },
      ],
    };
    const [file] = at.files();

    expect(
      goDeclaredUnits(
        file as never,
        [pack],
        at.db,
        new Map([["throws", tally]]),
      ),
    ).toEqual([]);
    expect(tally.failures.length).toBe(1);
  });

  it("visits each index, selector and call of a function, but none inside a func literal it writes", async () => {
    const at = await packProject({
      "main.go": `package main

func handle(items map[string]int) {
	use(items["a"], cfg.Port)
	go func() { later() }()
}
`,
    });
    const fn = at.node("main.go", "func handle", "function_declaration");

    expect(goReadSites(fn).map((site: GoNode) => site.text)).toEqual([
      'use(items["a"], cfg.Port)',
      'items["a"]',
      "cfg.Port",
      "func() { later() }()",
    ]);
  });

  it("runs an invocation hook only at a call, and an access hook at any read site", async () => {
    const at = await packProject({
      "main.go": `package main

func handle() {
	use(cfg.Port)
}
`,
    });
    const file = at.path("main.go");
    const seen: string[] = [];
    const pack: GoPack = {
      name: "made-up",
      protocol: "in-process",
      invocationRecognizers: [
        (node) => {
          seen.push(`call ${(node as GoNode).text}`);
          return null;
        },
      ],
      accessRecognizers: [
        (node, context) => {
          const { read } = context as { read: { source(): string } };
          seen.push(`read ${(node as GoNode).text} as ${read.source()}`);
          return null;
        },
      ],
    };
    const fn = at.node("main.go", "func handle", "function_declaration");
    for (const site of goReadSites(fn)) {
      goDeclaredEffectsAt(site, file, [pack], at.db);
    }

    expect(seen).toEqual([
      "call use(cfg.Port)",
      "read use(cfg.Port) as use(cfg.Port)",
      "read cfg.Port as cfg.Port",
    ]);
  });

  it("runs no hook at a node that reads nothing, or when no pack declares one", async () => {
    const at = await packProject({
      "main.go": `package main

func handle() {
	use(1)
}
`,
    });
    const file = at.path("main.go");
    const pack: GoPack = {
      name: "made-up",
      protocol: "in-process",
      accessRecognizers: [
        () => {
          throw new Error("ran");
        },
      ],
    };
    const call = at.node("main.go", "use(1)", "call_expression");

    expect(
      goDeclaredEffectsAt(
        at.node("main.go", "func handle", "function_declaration"),
        file,
        [pack],
        at.db,
      ),
    ).toEqual([]);
    expect(goRequestsAt(call, file, [pack], at.db)).toEqual([]);
    expect(
      goRequestsAt(at.node("main.go", "1", "int_literal"), file, [], at.db),
    ).toEqual([]);
  });
});
