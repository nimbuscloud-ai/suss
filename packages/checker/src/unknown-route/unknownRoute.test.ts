import { describe, expect, it } from "vitest";

import {
  restBinding,
  runtimeConfigBinding,
  withHttpMetadata,
  withServedBesideMetadata,
} from "@suss/behavioral-ir";

import { checkAll } from "../index.js";

import type {
  BehavioralSummary,
  ServedBesideEntry,
  UnreadPart,
} from "@suss/behavioral-ir";

function route(
  method: string,
  path: string,
  opts: { workspace?: string; pack?: string; file?: string } = {},
): BehavioralSummary {
  const name = `${method} ${path}`;
  return {
    kind: "handler",
    location: {
      file: opts.file ?? `app${path}/route.ts`,
      range: { start: 1, end: 10 },
      exportName: method,
      workspace: opts.workspace ?? "shop",
    },
    identity: {
      name,
      exportPath: [method],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: opts.pack ?? "nextjs",
        method,
        path,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** A read of an Express service that stopped with an error. */
function readFailed(workspace: string): UnreadPart {
  return {
    kind: "readFailed",
    directory: `services/${workspace}`,
    workspace,
    sides: [{ semantics: "rest", role: "provider" }],
    command: `suss extract --dir services/${workspace} -f express`,
    reason: "it stopped with an error",
  };
}

function client(
  name: string,
  method: string | null,
  path: string,
  opts: { workspace?: string; host?: string; file?: string } = {},
): BehavioralSummary {
  return {
    kind: "client",
    location: {
      file: opts.file ?? `src/${name}.ts`,
      range: { start: 2, end: 6 },
      exportName: name,
      workspace: opts.workspace ?? "shop",
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "fetch",
        method,
        path,
        ...(opts.host === undefined ? {} : { host: opts.host }),
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/**
 * What a framework pack states it read beside its routes. A test lists
 * it beside the routes, and `stated` writes it on each route of that
 * pack in that workspace, the way an adapter does.
 */
function statement(
  pack: string,
  entries: ServedBesideEntry[] = [],
  workspace = "shop",
): BehavioralSummary {
  return {
    kind: "module-init",
    location: {
      file: "next.config.js",
      range: { start: 1, end: 1 },
      exportName: null,
      workspace,
    },
    identity: { name: pack, exportPath: null, boundaryBinding: null },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: { statedEntries: entries },
  };
}

function stated(summaries: BehavioralSummary[]): BehavioralSummary[] {
  const statements = summaries.filter((s) => s.metadata?.statedEntries);
  return summaries
    .filter((s) => s.metadata?.statedEntries === undefined)
    .map((summary) => {
      const found = statements.find(
        (one) =>
          one.identity.name === summary.identity.boundaryBinding?.recognition &&
          one.location.workspace === summary.location.workspace &&
          summary.kind === "handler",
      );
      return found === undefined
        ? summary
        : {
            ...summary,
            metadata: withServedBesideMetadata(summary.metadata, {
              pack: found.identity.name,
              entries: found.metadata?.statedEntries as ServedBesideEntry[],
            }),
          };
    });
}

const checked = (summaries: BehavioralSummary[]) => checkAll(stated(summaries));

function beside(
  by: ServedBesideEntry["by"],
  requests: { path?: string; pattern?: string; methods?: string[] },
): ServedBesideEntry {
  return { by, ...requests, file: "next.config.js", line: 3 };
}

const renamedShop = (): BehavioralSummary[] => [
  route("GET", "/api/orders/{id}/totals"),
  route("GET", "/api/orders/{id}"),
  statement("nextjs"),
];

const findingsOf = (summaries: BehavioralSummary[]) =>
  checked(summaries).findings.filter(
    (f) => f.kind === "restMethodOnUnknownPath",
  );

describe("a call to a route its service does not serve", () => {
  it("is reported once, with the route it was likely renamed to", () => {
    const findings = findingsOf([
      ...renamedShop(),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);

    expect(findings).toHaveLength(1);
    const [finding] = findings;
    expect(finding?.severity).toBe("error");
    expect(finding?.description).toBe(
      "loadSummary calls GET /api/orders/{id}/summary, and shop, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.",
    );
    expect(finding?.target).toEqual({
      service: "shop",
      routes: 2,
      nearby: ["GET /api/orders/{id}/totals"],
    });
    expect(finding?.consumer.summary).toBe("src/loadSummary.ts::loadSummary");
  });

  describe("when the tsconfig left files out of the read", () => {
    const leftOut = (
      serves?: { pack: string; file: string },
      workspace = "shop",
    ): UnreadPart => ({
      kind: "javascriptLeftOut",
      directory: ".",
      sides: [],
      workspace,
      tsconfig: "tsconfig.json",
      included: 3,
      count: 40,
      example: "public/menu.js",
      ...(serves === undefined ? {} : { serves }),
    });
    const SERVER = { pack: "express", file: "legacy/server.js" };

    const run = (...unread: UnreadPart[]) => {
      const { findings, unchecked } = checkAll(
        stated([
          ...renamedShop(),
          client("loadSummary", "GET", "/api/orders/{id}/summary"),
        ]),
        { unread },
      );
      return {
        reported: findings.filter((f) => f.kind === "restMethodOnUnknownPath")
          .length,
        unchecked: unchecked.routes,
      };
    };

    it("is listed as unchecked when that code serves requests", () => {
      expect(run(leftOut(SERVER))).toEqual({
        reported: 0,
        unchecked: [
          {
            consumer: "src/loadSummary.ts::loadSummary",
            name: "loadSummary",
            call: "GET /api/orders/{id}/summary",
            reason:
              "none of the routes suss read takes it, and suss didn't read legacy/server.js, which the express pack would read, so the route may be there",
          },
        ],
      });
    });

    it("is listed as unchecked when the app loads files the run left out", () => {
      const { reported, unchecked } = run({
        kind: "loadedFilesLeftOut",
        directory: ".",
        files: ["src/app.ts"],
        sides: [{ semantics: "rest", role: "provider" }],
        workspace: "shop",
        tsconfig: "tsconfig.json",
        folder: "src/routes",
        count: 3,
        example: "src/routes/orders.ts",
      });
      expect(reported).toBe(0);
      expect(unchecked.map((one) => one.reason)).toEqual([
        "none of the routes suss read takes it, and suss didn't read 3 files of src/routes that src/app.ts loads, such as src/routes/orders.ts, so the route may be there",
      ]);
    });

    it.each<[string, UnreadPart]>([
      ["that code doesn't serve requests", leftOut()],
      ["the server is another package's", leftOut(SERVER, "admin")],
      ["the read that failed is another package's", readFailed("admin")],
    ])("is still reported when %s", (_, part) => {
      expect(run(part)).toEqual({ reported: 1, unchecked: [] });
    });
  });

  it("lists first the route a rename most likely left, with the call's method and a segment that starts the same", () => {
    const findings = findingsOf([
      route("GET", "/api/admin/analytics"),
      route("POST", "/api/admin/ban"),
      route("GET", "/api/admin/impersonations"),
      route("POST", "/api/admin/impersonate-user"),
      statement("nextjs"),
      client("impersonate", "POST", "/api/admin/impersonate"),
    ]);

    expect(findings[0]?.target?.nearby).toEqual([
      "POST /api/admin/impersonate-user",
      "POST /api/admin/ban",
      "GET /api/admin/impersonations",
      "GET /api/admin/analytics",
    ]);
  });

  it("says which methods the path serves when only the method is wrong", () => {
    const findings = findingsOf([
      route("POST", "/api/orders"),
      statement("nextjs"),
      client("listOrders", "GET", "/api/orders"),
    ]);

    expect(findings.map((f) => f.description)).toEqual([
      "listOrders calls GET /api/orders, and shop, the service it calls, serves that path only for POST. Every GET to it fails. Routes nearby: POST /api/orders.",
    ]);
  });

  it("is not reported for a method the route also serves, or one its framework responds to", () => {
    const totals = route("GET", "/api/orders/{id}/totals");
    totals.metadata = withHttpMetadata(undefined, {
      alsoServes: ["HEAD"],
      answeredFor: ["OPTIONS"],
    });
    const findings = findingsOf([
      totals,
      statement("nextjs"),
      client("ready", "HEAD", "/api/orders/{id}/totals"),
      client("preflight", "OPTIONS", "/api/orders/{id}/totals"),
      client("remove", "DELETE", "/api/orders/{id}/totals"),
      client("oldReady", "HEAD", "/api/orders/{id}/summary"),
    ]);

    expect(findings.map((f) => f.consumer.summary).sort()).toEqual([
      "src/oldReady.ts::oldReady",
      "src/remove.ts::remove",
    ]);
  });

  it("is reported for HEAD on a GET route when the framework doesn't serve it", () => {
    const findings = findingsOf([
      route("GET", "/api/orders"),
      statement("nextjs"),
      client("ready", "HEAD", "/api/orders"),
    ]);

    expect(findings.map((f) => f.description)).toEqual([
      "ready calls HEAD /api/orders, and shop, the service it calls, serves that path only for GET. Every HEAD to it fails. Routes nearby: GET /api/orders.",
    ]);
  });

  it("is not reported when the service's pack states nothing about what else serves requests", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is not reported when one route's pack states nothing, though another's does", () => {
    const findings = findingsOf([
      ...renamedShop(),
      route("GET", "/health", { pack: "express", file: "server.ts" }),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is not reported when a rewrite covers the path", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [beside("rewrite", { path: "/api/{path*}" })]),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);

    expect(findings).toEqual([]);
  });

  it("reads a matcher that leaves the path out, and one that takes it in", () => {
    const leavesApiOut = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [
        beside("middleware", { pattern: "^/((?!api/|_next/).*)$" }),
      ]),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);
    const takesApiIn = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [beside("middleware", { pattern: "^/api/.*$" })]),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);

    expect(leavesApiOut).toHaveLength(1);
    expect(takesApiIn).toEqual([]);
  });

  it("fills a hole in the call with a word the matcher spells", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [beside("middleware", { pattern: "^/admin/.*$" })]),
      client("loadSection", "GET", "/{section}/orders"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is not reported when what the pack could not read may serve any path", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [beside("unread", {})]),
      client("loadSummary", "GET", "/api/orders/{id}/summary"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is not reported for a GET a static file or a page can serve", () => {
    const summaries = [
      route("GET", "/api/orders"),
      statement("nextjs", [
        beside("static", { path: "/ring.mp3", methods: ["GET"] }),
        beside("page", { path: "/orders/{id}", methods: ["GET"] }),
      ]),
    ];

    expect(
      findingsOf([...summaries, client("playRing", "GET", "/ring.mp3")]),
    ).toEqual([]);
    expect(
      findingsOf([...summaries, client("openOrder", "GET", "/orders/{id}")]),
    ).toEqual([]);
    expect(
      findingsOf([...summaries, client("postOrder", "POST", "/orders/{id}")]),
    ).toHaveLength(1);
  });

  it("is not reported when the service has a catch-all route", () => {
    const findings = findingsOf([
      ...renamedShop(),
      route("GET", "/{rest*}", { file: "app/[...rest]/route.ts" }),
      client("loadSummary", "POST", "/api/orders/{id}/summary"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is not reported when a route of the service is below a base the deployment sets", () => {
    // `{BASE}/orders` is served at `/shop/orders` when the deployment
    // sets BASE to `/shop`, and nothing in the run says it does not.
    const based = (): BehavioralSummary[] => [
      route("GET", "{BASE}/orders", { pack: "express", file: "server.ts" }),
      route("GET", "/health", { pack: "express", file: "server.ts" }),
      statement("express"),
    ];

    expect(
      findingsOf([...based(), client("loadOrders", "GET", "/shop/orders")]),
    ).toEqual([]);
    expect(
      findingsOf([...based(), client("loadOrders", "GET", "/shop/ordres")]),
    ).toEqual([]);
  });

  it("is not reported for a path with a piece suss did not read in full", () => {
    for (const path of [
      "/api/orders/{id}.json",
      "/api/orders/export{query}",
      "{API_URL}/api/orders/{id}/summary",
      "/api/(orders|carts)/{id}/summary",
      "/api/orders/{rest*}",
    ]) {
      expect(
        findingsOf([...renamedShop(), client("loadSummary", "GET", path)]),
      ).toEqual([]);
    }
  });

  it("is not reported when a route with the call's method may take a hole in the call", () => {
    // A segment the code picks at run time comes out as a hole, and the
    // route that spells it out may be the one the call reaches.
    const findings = findingsOf([
      route("DELETE", "/api/teams/{id}/invites"),
      route("DELETE", "/api/teams/{id}/members"),
      statement("nextjs"),
      client("removeMember", "DELETE", "/api/teams/{teamId}/{value}"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is not reported when part of the URL comes from a value suss could not read", () => {
    const call = client("createTeam", "POST", "/teams");
    call.metadata = withHttpMetadata(undefined, { urlPartUnread: true });

    expect(findingsOf([...renamedShop(), call])).toEqual([]);
  });

  it("is not reported for a helper whose caller passes the method", () => {
    const helper = client("send", "GET", "/api/orders/{id}/summary");
    helper.bindingFrom = {
      method: [{ type: "input", inputRef: "method", path: [] }],
    };

    expect(findingsOf([...renamedShop(), helper])).toEqual([]);
  });
});

describe("a service with a route whose path may be missing a prefix", () => {
  const WHY = "a mount suss couldn't follow may put a prefix there";

  function doubted(path: string): BehavioralSummary {
    return {
      ...route("GET", path, { file: "src/users.ts" }),
      confidence: { source: "inferred_static", level: "low", reason: WHY },
      metadata: withHttpMetadata(undefined, { pathUncertain: true }),
    };
  }

  function reported(called: BehavioralSummary, path: string) {
    const { findings } = checked([
      doubted(path),
      route("GET", "/orders"),
      statement("nextjs"),
      called,
    ]);
    return findings.map(({ kind, severity, confidence }) => ({
      kind,
      severity,
      ...confidence,
    }));
  }

  it.each([
    ["the route's path under a prefix", "GET", "/api/users/7", "/users/{id}"],
    ["the same with the method unread", null, "/api/users/7", "/users/{id}"],
    ["any path, when the route is at /", "GET", "/api", "/"],
  ])(
    "reports a call to %s at low confidence, with the route's reason",
    (_what, method, called, path) => {
      expect(reported(client("load", method, called), path)).toEqual([
        {
          kind: "restMethodOnUnknownPath",
          severity: "error",
          level: "low",
          reasons: [
            `suss read src/users.ts::GET ${path} with low confidence: ${WHY}`,
          ],
        },
      ]);
    },
  );

  it.each([
    ["a path that ends another way", "GET", "/api/teams"],
    ["the same ending with another method", "POST", "/api/users"],
  ])("reports a call to %s at full confidence", (_what, method, called) => {
    const [found] = reported(client("load", method, called), "/users");
    expect(found).toMatchObject({ level: "high", reasons: [] });
  });
});

describe("a service with a route suss couldn't read in full", () => {
  const WHY = "suss couldn't read the path this route is registered with";

  /** A route with no path, and what is known of it when suss read a part. */
  function unread(
    name: string,
    method: string | null,
    fits?: string[],
  ): BehavioralSummary {
    const summary = route("GET", "/unused", { file: "src/admin.ts" });
    return {
      ...summary,
      identity: {
        ...summary.identity,
        name,
        boundaryBinding: restBinding({
          transport: "http",
          recognition: "nextjs",
          method,
          path: null,
        }),
      },
      metadata: withHttpMetadata(undefined, {
        unreadPath: { why: WHY, ...(fits === undefined ? {} : { fits }) },
      }),
    };
  }

  /** The calls the check reports, and the ones it lists under the routes that may take them. */
  function outcomeOf(
    routes: readonly BehavioralSummary[],
    calls: readonly [name: string, method: string | null, path: string][],
  ) {
    const { findings, unchecked } = checked([
      ...renamedShop(),
      ...routes,
      ...calls.map((call) => client(...call)),
    ]);
    return {
      reported: findings.map(({ consumer, severity, confidence }) => [
        consumer.summary.split("::")[1],
        severity,
        confidence?.level,
      ]),
      listed: unchecked.unreadRoutes.map((group) => [
        group.routes.map(({ name, serves }) => `${name}: ${serves}`),
        group.calls.map(({ name, call }) => `${name}: ${call}`),
      ]),
    };
  }

  it("lists a call under the route's prefix, and reports one to another path", () => {
    expect(
      outcomeOf(
        [unread("listReports", "GET", ["/admin/{path*}"])],
        [
          ["loadReport", "GET", "/admin/reports/{id}"],
          ["loadAdmin", "GET", "/admin"],
          ["loadInvoices", "GET", "/invoices"],
          ["loadStaff", "GET", "/administrators"],
        ],
      ),
    ).toEqual({
      reported: [
        ["loadInvoices", "error", "high"],
        ["loadStaff", "error", "high"],
      ],
      listed: [
        [
          ["listReports: GET /admin/{path*}"],
          ["loadReport: GET /admin/reports/{id}", "loadAdmin: GET /admin"],
        ],
      ],
    });
  });

  it("lists only the calls that end in the part of the path suss read, when the prefix is missing", () => {
    expect(
      outcomeOf(
        [unread("listOrders", "GET", ["/{path*}/orders"])],
        [
          ["loadOrders", "GET", "/api/v1/orders"],
          ["loadAny", "GET", "/api/v1/{kind}"],
          ["loadLines", "GET", "/api/v1/orders/{id}/lines"],
        ],
      ),
    ).toEqual({
      reported: [["loadLines", "error", "high"]],
      listed: [
        [
          ["listOrders: GET /{path*}/orders"],
          ["loadOrders: GET /api/v1/orders", "loadAny: GET /api/v1/{kind}"],
        ],
      ],
    });
  });

  it("reports a call whose method the route doesn't take", () => {
    const route = unread("receiveHook", "POST");
    expect(
      outcomeOf(
        [route],
        [
          ["sendHook", "POST", "/hooks/stripe"],
          ["loadHooks", "GET", "/hooks/stripe"],
          ["callHooks", null, "/hooks/stripe"],
        ],
      ),
    ).toEqual({
      reported: [["loadHooks", "error", "high"]],
      listed: [
        [
          ["receiveHook: POST ?"],
          [
            "sendHook: POST /hooks/stripe",
            "callHooks: (method unread) /hooks/stripe",
          ],
        ],
      ],
    });
  });

  it("counts HEAD as a method of a GET route when the framework serves it", () => {
    const servesHead = unread("listReports", "GET");
    servesHead.metadata = withHttpMetadata(servesHead.metadata, {
      unreadPath: { why: WHY },
      alsoServes: ["HEAD"],
    });
    const head = [["ping", "HEAD", "/reports"]] as [string, string, string][];

    expect(outcomeOf([servesHead], head).reported).toEqual([]);
    expect(outcomeOf([unread("listReports", "GET")], head).reported).toEqual([
      ["ping", "error", "high"],
    ]);
  });

  it("lists every call when neither the method nor the path was read", () => {
    const { reported, listed } = outcomeOf(
      [unread("handle", null)],
      [
        ["sendHook", "POST", "/hooks/stripe"],
        ["loadSummary", "GET", "/api/orders/{id}/summary"],
      ],
    );

    expect(reported).toEqual([]);
    expect(listed).toEqual([
      [
        ["handle: (method unread) ?"],
        [
          "sendHook: POST /hooks/stripe",
          "loadSummary: GET /api/orders/{id}/summary",
        ],
      ],
    ]);
  });

  it("lists a call at the path of a route whose method wasn't read", () => {
    const summary = route("GET", "/reports", { file: "src/admin.ts" });
    summary.identity.boundaryBinding = restBinding({
      transport: "http",
      recognition: "nextjs",
      method: null,
      path: "/reports",
    });
    const { unchecked } = checked([
      ...renamedShop(),
      summary,
      client("dropReports", "DELETE", "/reports"),
      client("loadStock", "GET", "/stock"),
    ]);

    expect(unchecked.unreadRoutes).toEqual([
      {
        routes: [
          {
            serves: "(method unread) /reports",
            provider: "src/admin.ts::GET",
            name: "GET /reports",
            file: "src/admin.ts",
            line: 1,
            reason: "suss couldn't read its method",
          },
        ],
        calls: [
          {
            consumer: "src/dropReports.ts::dropReports",
            name: "dropReports",
            call: "DELETE /reports",
          },
        ],
      },
    ]);
  });

  it("lists a call to the wider path a route may have, and still reports one that fits none", () => {
    const pages = route("GET", "/pages{name}", { file: "src/pages.ts" });
    pages.metadata = withHttpMetadata(pages.metadata, {
      unreadPath: { why: WHY, fits: ["/pages*"] },
    });

    expect(
      outcomeOf(
        [pages],
        [
          ["loadHelp", "GET", "/pages/help"],
          ["loadPage", "GET", "/page"],
          ["sendHelp", "POST", "/pages/help"],
        ],
      ),
    ).toEqual({
      reported: [
        ["sendHelp", "error", "high"],
        ["loadPage", "error", "high"],
      ],
      listed: [
        [["GET /pages{name}: GET /pages*"], ["loadHelp: GET /pages/help"]],
      ],
    });
  });

  it("lists each route once, with the routes that may take the same calls together", () => {
    const { listed } = outcomeOf(
      [
        unread("first", "GET"),
        unread("second", "GET"),
        unread("listReports", "GET", ["/admin/{path*}"]),
      ],
      [
        ["loadReports", "GET", "/admin/reports"],
        ["loadStock", "GET", "/stock"],
      ],
    );

    expect(listed).toEqual([
      [
        ["first: GET ?", "second: GET ?"],
        ["loadReports: GET /admin/reports", "loadStock: GET /stock"],
      ],
      [
        ["listReports: GET /admin/{path*}"],
        ["loadReports: GET /admin/reports"],
      ],
    ]);
  });

  it("neither reports nor lists a call that something else serves", () => {
    expect(
      outcomeOf(
        [unread("listReports", "GET")],
        [["loadOrder", "GET", "/api/orders/{id}"]],
      ),
    ).toEqual({ reported: [], listed: [] });
  });
});

describe("a call that something suss couldn't follow beside the routes may take", () => {
  const listed = (entries: ServedBesideEntry[], path: string) => {
    const { findings, unchecked } = checked([
      ...renamedShop().slice(0, 2),
      statement("nextjs", entries),
      client("loadSummary", "GET", path),
    ]);
    return {
      findings: findings.length,
      routes: unchecked.unreadRoutes.flatMap(({ routes }) =>
        routes.map(({ serves, name, reason }) => [serves, name, reason]),
      ),
    };
  };

  it("is listed under it, for the paths it is at", () => {
    const mount = {
      ...beside("mount", { path: "/legacy/{path*}" }),
      written: 'app.use("/legacy", legacy)',
    };

    expect(listed([mount], "/legacy/report")).toEqual({
      findings: 0,
      routes: [
        [
          "ANY /legacy/{path*}",
          undefined,
          "suss didn't read the routes `app.use(\"/legacy\", legacy)` mounts at next.config.js:3, because the nextjs pack didn't follow it",
        ],
      ],
    });
    expect(listed([mount], "/report")).toEqual({ findings: 1, routes: [] });
  });

  it.each(["unread", "config", "rewrite", "middleware"] as const)(
    "is listed under a %s entry whose requests weren't read, whatever its path",
    (by) => {
      const { findings, routes } = listed([beside(by, {})], "/stock");

      expect(findings).toBe(0);
      expect(routes).toEqual([
        ["ANY ?", undefined, expect.stringContaining("next.config.js:3")],
      ]);
    },
  );

  it("is listed under a rewrite whose path was read in part, and not when that part differs", () => {
    const partly = {
      ...beside("rewrite", { pattern: "^(?:\\/[^/]+)\\/docs\\/?$" }),
      written: "/:locale/docs",
      unreadPath: { why: "suss couldn't read all of its path" },
    };

    expect(listed([partly], "/en/docs")).toEqual({
      findings: 0,
      routes: [
        ["ANY /{locale}/docs", "rewrite", "suss couldn't read all of its path"],
      ],
    });
    expect(listed([partly], "/en/blog")).toEqual({ findings: 1, routes: [] });
  });

  it("is left alone when a rewrite suss read serves it", () => {
    const serves = beside("rewrite", { path: "/stock" });
    expect(listed([beside("unread", {}), serves], "/stock")).toEqual({
      findings: 0,
      routes: [],
    });
  });
});

describe("a service whose config goes through a function suss couldn't read", () => {
  const wrapped = (written: string): ServedBesideEntry => ({
    ...beside("wrapper", {}),
    written,
  });
  const summary = client("loadSummary", "GET", "/api/orders/{id}/summary");

  it("reports a call to a missing route as a low-confidence error, once for each function", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [wrapped("withShop"), wrapped("withDocs")]),
      summary,
    ]);

    const why = (name: string) =>
      `suss didn't read what \`${name}\` adds to the config at next.config.js:3, because the nextjs pack couldn't work it out, and it can add routes`;
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      severity: "error",
      confidence: { level: "low", reasons: [why("withShop"), why("withDocs")] },
    });
  });

  it("still lets a rewrite the config writes itself serve the call", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [
        wrapped("withShop"),
        beside("rewrite", { path: "/api/{path*}" }),
      ]),
      summary,
    ]);

    expect(findings).toEqual([]);
  });
});

describe("a call at the path of a rule that may not serve it", () => {
  const mayNotServe =
    "it asks for more than the path, such as a host or a header";
  const elsewhere = {
    ...beside("redirect", { path: "/:path*" }),
    written: "/:path*",
    mayNotServe,
  };
  const both = {
    ...beside("rewrite", { pattern: "^(?:.*)\\/summary\\/?$" }),
    unreadPath: { why: "suss couldn't read all of its path" },
    mayNotServe,
  };
  const found = (entries: ServedBesideEntry[], path: string) =>
    findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", entries),
      client("loadSummary", "GET", path),
    ]).map(({ severity, confidence }) => ({ severity, ...confidence }));

  it("is a low-confidence error that says which rule may serve it", () => {
    expect(found([elsewhere], "/api/orders/{id}/summary")).toEqual([
      {
        severity: "error",
        level: "low",
        reasons: [
          `the redirect \`/:path*\` at next.config.js:3 may serve this call: ${mayNotServe}`,
        ],
      },
    ]);
  });

  it("is a low-confidence error under a package suss doesn't know, whether or not its path read", () => {
    const unknown = {
      ...beside("package", {}),
      written: "app.use",
      mayNotServe: "suss doesn't know whether the package pay serves routes",
    };
    const low = {
      severity: "error",
      level: "low",
      reasons: [
        "the package `app.use` at next.config.js:3 may serve this call: suss doesn't know whether the package pay serves routes",
      ],
    };

    for (const entry of [unknown, { ...unknown, path: "/api/{path*}" }]) {
      expect(found([entry], "/api/orders/{id}/summary")).toEqual([low]);
    }
  });

  it("isn't reported under a package that serves routes", () => {
    const serves = beside("package", { path: "/api/{path*}" });
    expect(found([serves], "/api/orders/{id}/summary")).toEqual([]);
  });

  it("isn't reported when suss couldn't read all of the rule's path either", () => {
    expect(found([elsewhere, both], "/api/orders/{id}/summary")).toEqual([]);
  });

  it("isn't reported when another rule serves it", () => {
    const always = beside("rewrite", { path: "/api/{path*}" });
    expect(found([elsewhere, always], "/api/orders/{id}/summary")).toEqual([]);
  });

  it("is reported at full confidence when the rule is for other paths", () => {
    const docs = { ...elsewhere, path: "/docs/:path*" };
    expect(found([docs], "/api/orders/{id}/summary")).toEqual([
      { severity: "error", level: "high", reasons: [] },
    ]);
  });
});

describe("a call whose method suss could not read", () => {
  it("is reported at full confidence when nothing in its service serves the path under any method", () => {
    const findings = findingsOf([
      ...renamedShop(),
      client("loadSummary", null, "/api/orders/{id}/summary"),
    ]);

    expect(findings.map((f) => [f.description, f.confidence?.level])).toEqual([
      [
        "loadSummary calls /api/orders/{id}/summary with a method suss could not read, and shop, the service it calls, does not serve that path under any method. Every call gets a 404. Routes nearby: GET /api/orders/{id}/totals.",
        "high",
      ],
    ]);
  });

  it("is not reported when a rewrite for one method covers the path, since the call may send that method", () => {
    const findings = findingsOf([
      route("GET", "/api/orders/{id}/totals"),
      statement("nextjs", [
        beside("rewrite", { path: "/api/{path*}", methods: ["POST"] }),
      ]),
      client("loadSummary", null, "/api/orders/{id}/summary"),
    ]);

    expect(findings).toEqual([]);
  });

  it("is listed as unchecked, labelled as a call with its method unread, when its service is not settled", () => {
    const result = checked([
      route("GET", "/api/orders", { workspace: "api" }),
      statement("nextjs", [], "api"),
      client("loadSummary", null, "/api/summary", { workspace: "web" }),
    ]);

    expect(result.unchecked.routes.map((u) => u.call)).toEqual([
      "(method unread) /api/summary",
    ]);
  });
});

describe("a call with a value the deployment sets in its path", () => {
  const WHY = "the deployment sets `AREA`, and the value may contain a slash";
  const toArea = (path: string, fits: string[], method = "GET") => {
    const call = client("loadArea", method, path);
    call.metadata = withHttpMetadata(call.metadata, {
      unreadPath: { why: WHY, fits },
    });
    return call;
  };
  const reported = (...summaries: BehavioralSummary[]) =>
    findingsOf(summaries).map(({ severity, confidence }) => ({
      severity,
      ...confidence,
    }));
  const low = (...reasons: string[]) => [
    { severity: "error", level: "low", reasons },
  ];
  const then = (what: string) => `${WHY}; ${what} may serve the call then`;

  it("is reported at low confidence when a route takes it once the value contains a slash", () => {
    expect(
      reported(
        route("GET", "/api/sales/eu/orders", { file: "src/handlers.ts" }),
        statement("nextjs"),
        toArea("/api/{AREA}/orders", ["/api/{AREA+}/orders"]),
      ),
    ).toEqual(low(then("GET /api/sales/eu/orders at src/handlers.ts:1")));
  });

  it("is reported at high confidence when no route takes it, whatever the value is", () => {
    const wider = ["/api/{AREA+}/orders"];
    expect(
      reported(
        route("GET", "/api/sales/eu/orders"),
        route("GET", "/api/sales/eu/lines"),
        statement("nextjs"),
        toArea("/api/{AREA}/orders", wider, "POST"),
        toArea("/api/{AREA}/invoices", ["/api/{AREA+}/invoices"]),
      ).map(({ level }) => level),
    ).toEqual(["high", "high"]);
  });

  it("counts a route suss couldn't read, and something beside the routes, that takes it then", () => {
    const reports = route("GET", "/reports");
    reports.identity.boundaryBinding = restBinding({
      transport: "http",
      recognition: "nextjs",
      method: "GET",
      path: null,
    });
    reports.metadata = withHttpMetadata(reports.metadata, {
      unreadPath: { why: "unread", fits: ["/api/old/v1/{path*}/orders"] },
    });
    const call = toArea("/api/{AREA}/orders", ["/api/{AREA+}/orders"]);
    const besides = (...entries: ServedBesideEntry[]) =>
      reported(route("GET", "/health"), statement("nextjs", entries), call);

    expect(reported(reports, statement("nextjs"), call)).toEqual(
      low(then("GET /api/old/v1/{path*}/orders at app/reports/route.ts:1")),
    );
    expect(
      besides({
        ...beside("rewrite", { pattern: "^/api/old/[^/]+/orders$" }),
        written: "/api/old/:version/orders",
      }),
    ).toEqual(
      low(then("the rewrite `/api/old/:version/orders` at next.config.js:3")),
    );
    expect(besides(beside("mount", { path: "/api/old/v1/orders" }))).toEqual(
      low(then("the mount at next.config.js:3")),
    );
    expect(besides(beside("unread", { path: "/api/old/v1/orders" }))).toEqual(
      low(then("the route suss couldn't read at next.config.js:3")),
    );
  });

  it("gives one reason for a rule that covers it either way", () => {
    const rule = {
      ...beside("redirect", { pattern: "^/api/.+/orders$" }),
      mayNotServe: "it asks for more than the path",
    };
    expect(
      reported(
        route("GET", "/health"),
        statement("nextjs", [rule]),
        toArea("/api/{AREA}/orders", ["/api/{AREA+}/orders"]),
      ),
    ).toEqual(
      low(
        "the redirect at next.config.js:3 may serve this call: it asks for more than the path",
      ),
    );
  });
});

describe("a call whose service suss cannot settle", () => {
  it("is listed as unchecked when the code making it serves no routes", () => {
    const result = checked([
      ...renamedShop(),
      client("loadSummary", "GET", "/api/orders/{id}/summary", {
        workspace: "storefront",
      }),
    ]);

    expect(result.findings.map((f) => f.kind)).not.toContain(
      "restMethodOnUnknownPath",
    );
    expect(result.unchecked.routes).toEqual([
      {
        consumer: "src/loadSummary.ts::loadSummary",
        name: "loadSummary",
        call: "GET /api/orders/{id}/summary",
        reason:
          "the code that makes the call doesn't serve any routes, so whatever is in front of it, such as a proxy or a gateway, decides where the call goes",
      },
    ]);
  });

  it("is listed as unchecked when it names a host that may be one of the run's services", () => {
    const result = checked([
      ...renamedShop(),
      client("loadSummary", "GET", "/api/orders/{id}/summary", {
        host: "localhost:4000",
      }),
    ]);

    expect(result.unchecked.routes.map((u) => u.reason)).toEqual([
      "the call names the host localhost:4000, which may be a service in this run, and it isn't known which one",
    ]);
    expect(
      result.findings.filter((f) => f.kind === "restMethodOnUnknownPath"),
    ).toEqual([]);
  });

  it("is left out when it goes to another company's API", () => {
    const result = checked([
      ...renamedShop(),
      client("charge", "POST", "/v1/charges", { host: "api.payments.com" }),
    ]);

    expect(result.unchecked.routes).toEqual([]);
    expect(
      result.findings.filter((f) => f.kind === "restMethodOnUnknownPath"),
    ).toEqual([]);
  });
});

describe("a call whose base URL the deployment fills in", () => {
  /** What the deployment sets for the code under `web`. */
  function runtime(values: Record<string, string>): BehavioralSummary {
    return {
      kind: "library",
      location: {
        file: "wrangler.toml",
        range: { start: 1, end: 5 },
        exportName: null,
      },
      identity: {
        name: "storefront",
        exportPath: null,
        boundaryBinding: runtimeConfigBinding({
          recognition: "wrangler",
          deploymentTarget: "worker",
          instanceName: "storefront",
        }),
        deployableUnit: {
          deploymentTarget: "worker" as const,
          instanceName: "storefront",
        },
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata: {
        runtimeContract: {
          envVars: Object.keys(values),
          envVarValues: values,
        },
        codeScope: { kind: "codeUri" as const, path: "web" },
      },
    };
  }

  const backend = (): BehavioralSummary[] => [
    route("GET", "/orders/{id}/totals", {
      workspace: "orders-api",
      pack: "express",
      file: "server.ts",
    }),
    statement("express", [], "orders-api"),
  ];

  it("goes to the one service that serves routes under the base's path", () => {
    const findings = findingsOf([
      ...backend(),
      client("loadSummary", "GET", "{API_URL}/orders/{id}/summary", {
        workspace: "storefront",
        file: "web/summary.ts",
      }),
      runtime({ API_URL: "http://localhost:4000" }),
    ]);

    expect(findings.map((f) => f.description)).toEqual([
      "loadSummary calls GET /orders/{id}/summary, and orders-api, the service it calls, does not serve that path. Every call gets a 404. Routes nearby: GET /orders/{id}/totals.",
    ]);
  });

  it("is listed as unchecked when a service that couldn't be read may be the one", () => {
    const result = checkAll(
      stated([
        ...backend(),
        client("loadSummary", "GET", "{API_URL}/orders/{id}/summary", {
          workspace: "storefront",
          file: "web/summary.ts",
        }),
        runtime({ API_URL: "http://localhost:4000" }),
      ]),
      { unread: [readFailed("billing")] },
    );

    expect(
      result.findings.filter((f) => f.kind === "restMethodOnUnknownPath"),
    ).toEqual([]);
    expect(result.unchecked.routes.map((u) => u.reason)).toEqual([
      expect.stringContaining("services/billing"),
    ]);
  });

  it("is tried under that base with a wider path when the deployment sets a part of the path too", () => {
    const call = client("loadArea", "GET", "{API_URL}/{AREA}/totals", {
      workspace: "storefront",
      file: "web/area.ts",
    });
    call.metadata = withHttpMetadata(call.metadata, {
      unreadPath: { why: "set there", fits: ["{API_URL}/{AREA+}/totals"] },
    });
    const findings = findingsOf([
      ...backend(),
      call,
      runtime({ API_URL: "http://localhost:4000" }),
    ]);

    expect(findings.map((f) => f.confidence)).toEqual([
      {
        level: "low",
        reasons: [
          "set there; GET /orders/{id}/totals at server.ts:1 may serve the call then",
        ],
      },
    ]);
  });

  it("is listed as unchecked when two services serve routes under it", () => {
    const result = checked([
      ...backend(),
      route("GET", "/health", {
        workspace: "billing",
        pack: "express",
        file: "billing.ts",
      }),
      statement("express", [], "billing"),
      client("loadSummary", "GET", "{API_URL}/orders/{id}/summary", {
        workspace: "storefront",
        file: "web/summary.ts",
      }),
      runtime({ API_URL: "http://localhost:4000" }),
    ]);

    expect(result.unchecked.routes.map((u) => u.reason)).toEqual([
      "2 services in this run serve routes under /, where the deployment's base URL points, and it isn't known which one the call reaches",
    ]);
  });

  it("is listed as unchecked when another service's routes are below a base the deployment may set to the same path", () => {
    const result = checked([
      route("GET", "/api/orders/{id}/totals", {
        workspace: "orders-api",
        pack: "express",
        file: "server.ts",
      }),
      statement("express", [], "orders-api"),
      route("GET", "{ADMIN_BASE}/stats", {
        workspace: "admin",
        pack: "express",
        file: "admin.ts",
      }),
      statement("express", [], "admin"),
      client("loadSummary", "GET", "{API_URL}/orders/{id}/summary", {
        workspace: "storefront",
        file: "web/summary.ts",
      }),
      runtime({ API_URL: "http://localhost:4000/api" }),
    ]);

    expect(
      result.findings.filter((f) => f.kind === "restMethodOnUnknownPath"),
    ).toEqual([]);
    expect(result.unchecked.routes.map((u) => u.reason)).toEqual([
      "2 services in this run serve routes under /api, where the deployment's base URL points, and it isn't known which one the call reaches",
    ]);
  });

  it("is listed as unchecked when the deployment sets the base to a public host", () => {
    const result = checked([
      ...backend(),
      client("charge", "POST", "{PAYMENTS_URL}/v1/charges", {
        workspace: "storefront",
        file: "web/charge.ts",
      }),
      runtime({ PAYMENTS_URL: "https://api.payments-provider.com" }),
    ]);

    expect(
      result.findings.filter((f) => f.kind === "restMethodOnUnknownPath"),
    ).toEqual([]);
    expect(result.unchecked.routes.map((u) => u.reason)).toEqual([
      "the deployment sets the base URL to the public host api.payments-provider.com, which may be another company's API, and there is no sign that a service in this run serves it",
    ]);
  });
});
