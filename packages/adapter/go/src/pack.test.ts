import { afterAll, describe, expect, it, vi } from "vitest";

import { emptyTally } from "@suss/extractor";
import { DependencyLedger, observeDemand } from "@suss/resolution";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { unitsOver } from "./__fixtures__/routePacks.js";
import {
  goDeclaredEffectsAt,
  goDeclaredUnits,
  goModuleOps,
  goReadSites,
  goRequestsAt,
  goRouteSets,
} from "./pack.js";
import { usesOf } from "./structPassed.js";

import type { RouteTableDeclaration } from "@suss/recognize";
import type { GoPack } from "./pack.js";
import type { GoNode } from "./parser.js";

vi.mock("./structPassed.js", async (original) => {
  const actual = await original<typeof import("./structPassed.js")>();
  return { ...actual, usesOf: vi.fn(actual.usesOf) };
});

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

  it("reads the routes production makes as if a test that mounts them weren't there", async () => {
    const table: RouteTableDeclaration = {
      roots: { kinds: { App: 0 }, children: { in: "receiver" }, in: "file" },
      from: ["example.com/lib"],
      joins: "asWritten",
      loops: [],
      roles: {
        get: {
          role: "serves",
          methods: ["GET"],
          path: [{ at: 0 }],
          handler: { value: [{ at: 1 }] },
        },
        use: {
          role: "mount",
          table: [{ at: 1 }],
          at: [{ at: 0 }],
          prefix: "inFront",
        },
        Router: {
          role: "scopes",
          path: [{ at: 0 }],
          children: { in: "receiver" },
          noValue: "unreadable",
        },
      },
    };
    const pack: GoPack = {
      name: "made-up",
      protocol: "http",
      routes: [{ table }],
    };
    const production = {
      "lib/lib.go": `package lib

type Mux struct{}

func App() *Mux { return nil }

func Router(prefix string) *Mux { return nil }
`,
      "main.go": `package main

import "example.com/lib"

var items = lib.Router("/items")

func register(r *lib.Mux) {
	r.get("/orders", orders)
}

func main() {
	items.get("/all", all)
	app := lib.App()
	app.use("/v1", items)
	register(app)
}
`,
    };
    const tests = {
      "main_test.go": `package main

import (
	"testing"

	"example.com/lib"
)

func TestRoutes(t *testing.T) {
	app := lib.App()
	app.use("/api", items)
	outer := lib.Router("/outer")
	register(outer)
	outer.get("/fails", fails)
	app.use("/test", outer)
}
`,
    };
    const routesOf = async (files: Record<string, string>) => {
      const at = await packProject(files);
      const [set] = goRouteSets(at.files(), [pack], at.db);
      return set?.set.outcomes
        .map((outcome) =>
          outcome.kind === "route"
            ? `${outcome.method} ${outcome.path}`
            : outcome.reason,
        )
        .sort();
    };

    expect(await routesOf(production)).toEqual([
      "GET /orders",
      "GET /v1/items/all",
    ]);
    expect(await routesOf({ ...production, ...tests })).toEqual([
      "GET /orders",
      "GET /test/outer/fails",
      "GET /v1/items/all",
    ]);
  });

  it("asks what every file's callees come to in one question", async () => {
    const at = await packProject({
      "main.go": `package main

func one(r *Router) { r.get("/one", ping) }

func main() {
	one(router())
	one(router())
}
`,
      "other/other.go": `package other

func three(n int) {}

func four(n int) {}

func run() {
	three(1)
	four(2)
}
`,
    });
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
    const ledger = new DependencyLedger(
      at.files().map((file) => file.parsed.path),
    );
    observeDemand(at.db, ledger);
    const asked = vi.spyOn(ledger, "asked");
    goRouteSets(
      at.files(),
      [{ name: "made-up", protocol: "http", routes: [{ table }] }],
      at.db,
    );

    const asking = (name: string) =>
      asked.mock.calls.filter(([, , questions]) =>
        questions.some(({ key }) => key.endsWith(name)),
      );
    expect(asking("#one")).toHaveLength(1);
    expect(asking("#three")).toEqual(asking("#one"));
    expect(asking("#four")).toEqual(asking("#one"));
  });

  it("goes through a function once to see how its parameter is used, however many routes it registers", async () => {
    const asked = vi.mocked(usesOf);
    asked.mockClear();
    const routes = Array.from(
      { length: 400 },
      (_, at) => `\ts.router.Get("/items${at}", list)`,
    );
    const { routes: found } = await unitsOver(
      "chi",
      `type Server struct{ router chi.Router }

func add(s *Server) {
${routes.join("\n")}
}

func main() {
	root := chi.NewRouter()
	add(&Server{router: root})
	http.ListenAndServe(":80", root)
}`,
    );

    expect(found).toHaveLength(400);
    expect(asked).toHaveBeenCalledTimes(1);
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
