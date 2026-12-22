import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  restBinding,
  runtimeConfigBinding,
  storageBinding,
  unitInvocationBinding,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { extract } from "./extract.js";
import { formatCondition, inspect, inspectDiff } from "./inspect.js";
import { runCli } from "./run.js";

import type {
  BehavioralSummary,
  Effect,
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
  WrapperMetadata,
  WrapperReference,
} from "@suss/behavioral-ir";

/** The smallest summary a diff has something to say about. */
function routeSummary(name: string, routePath: string): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `src/handlers/${name}.ts`,
      range: { start: 1, end: 50 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "test",
        method: "GET",
        path: routePath,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** What a call wrote to stdout, and what it returned. */
function captureStdout<T>(run: () => T): { output: string; result: T } {
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array): boolean => {
    written.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    return { result: run(), output: written.join("") };
  } finally {
    process.stdout.write = original;
  }
}

/** The printout with the tree's three-column gutter taken off every line. */
function bodyText(output: string): string {
  return output
    .split("\n")
    .map((line) => line.slice(3))
    .join("\n");
}

/** Two runs written to files, for a diff to read. */
function withFiles(
  before: BehavioralSummary[],
  after: BehavioralSummary[],
  run: (paths: { before: string; after: string }) => void,
): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-diff-"));
  const beforePath = path.join(dir, "before.json");
  const afterPath = path.join(dir, "after.json");
  fs.writeFileSync(beforePath, JSON.stringify(before));
  fs.writeFileSync(afterPath, JSON.stringify(after));
  try {
    run({ before: beforePath, after: afterPath });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A route with one outcome, a 200 unless the caller says otherwise. */
function respondsWith(
  name: string,
  routePath: string,
  transition: Partial<Transition>,
): BehavioralSummary {
  return {
    ...routeSummary(name, routePath),
    transitions: [
      {
        id: "t1",
        conditions: [],
        output: {
          type: "response",
          statusCode: { type: "literal", value: 200 },
          body: null,
          headers: {},
        },
        effects: [],
        location: { start: 1, end: 5 },
        isDefault: true,
        ...transition,
      },
    ],
  };
}

/** A call from one function in the project to `callee`. */
function callTo(callee: string): Effect {
  return {
    type: "invocation",
    callee,
    args: [],
    async: true,
    summary: `test::src/${callee}.ts::${callee}`,
  };
}

/** A function in the middle of the project, calling the next one along. */
function link(
  name: string,
  calls: string | null,
  effects: Effect[] = [],
): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: `src/${name}.ts`,
      range: { start: 1, end: 10 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: null,
      id: `test::src/${name}.ts::${name}`,
    },
    inputs: [],
    transitions: [
      {
        id: `${name}:1`,
        conditions: [],
        output: { type: "return", value: null },
        effects: [...(calls === null ? [] : [callTo(calls)]), ...effects],
        location: { start: 2, end: 8 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

const READS_ORDERS: Effect = {
  type: "interaction",
  binding: storageBinding({
    recognition: "aws-dynamodb-query",
    storageSystem: "aws.dynamodb",
    scope: "default",
    container: "orders",
  }),
  callee: "docClient.query",
  interaction: {
    class: "storage-access",
    kind: "read",
    fields: ["orderId"],
    selector: ["orderId"],
    operation: "query",
  },
};

const LOGIN_FILTER = {
  file: "app/controllers/application_controller.rb",
  name: "require_login",
};

/** A route the filter runs on, with or without the 401 it produces. */
function behindFilter(
  name: string,
  routePath: string,
  guarded: boolean,
): BehavioralSummary {
  const route = respondsWith(name, routePath, {});
  return {
    ...route,
    location: { ...route.location, file: "app/controllers/orders.rb" },
    metadata: withWrapperMetadata(undefined, { applied: [LOGIN_FILTER] }),
    transitions: [
      ...(guarded
        ? [
            {
              id: `${name}:401`,
              conditions: [],
              output: {
                type: "response" as const,
                statusCode: { type: "literal" as const, value: 401 },
                body: null,
                headers: {},
              },
              effects: [],
              location: { start: 1, end: 2 },
              isDefault: false,
              metadata: withWrapperMetadata(undefined, { from: LOGIN_FILTER }),
            },
          ]
        : []),
      ...route.transitions,
    ],
  };
}

describe("inspect --diff --json", () => {
  it("says which summaries were removed", () => {
    // The summaries a diff reads are already JSON, and the diff itself
    // is worked out from two of them, so a machine has nowhere else to
    // get it.
    withFiles([routeSummary("getUser", "/users/:id")], [], (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as {
        version: number;
        changed: number;
        summaries: Array<{ change: string; kind: string }>;
      };

      expect(parsed.version).toBe(1);
      expect(parsed.changed).toBe(1);
      expect(parsed.summaries[0]?.change).toBe("removed");
      expect(parsed.summaries[0]?.kind).toBe("handler");
    });
  });

  it("says which were added", () => {
    withFiles([], [routeSummary("getUser", "/users/:id")], (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as {
        summaries: Array<{ change: string }>;
      };
      expect(parsed.summaries[0]?.change).toBe("added");
    });
  });

  it("leaves out a summary that did not move", () => {
    // A consumer wants what changed. Printing every unchanged boundary
    // beside it buries that.
    const same = [routeSummary("getUser", "/users/:id")];
    withFiles(same, same, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as { changed: number };
      expect(parsed.changed).toBe(0);
    });
  });

  it("prints for a person when nobody asked for JSON", () => {
    withFiles([routeSummary("getUser", "/users/:id")], [], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("- serves GET /users/{id}");
      expect(() => JSON.parse(output)).toThrow();
    });
  });

  it("keeps every caller of one route apart", () => {
    // Three callers of GET /pet/{id} share a boundary key. Keying the
    // diff on that alone kept one of them and dropped the other two,
    // so a change to a dropped caller printed as no change at all.
    const caller = (name: string, file: string): BehavioralSummary => ({
      ...routeSummary(name, "/pet/{id}"),
      kind: "client",
      location: {
        file,
        range: { start: 1, end: 20 },
        exportName: name,
      },
    });
    const withReturn = (s: BehavioralSummary): BehavioralSummary => ({
      ...s,
      transitions: [
        {
          id: `${s.identity.name}:return:none:1`,
          conditions: [],
          output: { type: "return", value: null },
          effects: [],
          location: { start: 1, end: 5 },
          isDefault: true,
        },
      ],
    });
    const before = [
      caller("getPet", "src/a.ts"),
      caller("safeGetPet", "src/a.ts"),
      caller("describePet", "src/a.ts"),
    ];
    const after = [
      withReturn(caller("getPet", "src/a.ts")),
      caller("safeGetPet", "src/a.ts"),
      caller("listPets", "src/a.ts"),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as {
        summaries: Array<{ key: string; change: string }>;
      };
      const byKey = Object.fromEntries(
        parsed.summaries.map((s) => [s.key, s.change]),
      );
      expect(byKey).toEqual({
        "client:GET /pet/{id}::getPet": "changed",
        "client:GET /pet/{id}::describePet": "removed",
        "client:GET /pet/{id}::listPets": "added",
      });
    });
  });

  it("tells two same-named callers apart by file", () => {
    const caller = (file: string): BehavioralSummary => ({
      ...routeSummary("load", "/pet/{id}"),
      kind: "client",
      location: { file, range: { start: 1, end: 20 }, exportName: "load" },
    });
    const before = [caller("src/a.ts"), caller("src/b.ts")];
    const after = [caller("src/a.ts")];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as {
        summaries: Array<{ key: string; change: string }>;
      };
      expect(parsed.summaries).toEqual([
        expect.objectContaining({
          key: "client:GET /pet/{id}::src/b.ts::load",
          change: "removed",
        }),
      ]);
    });
  });

  it("tells two same-named libraries apart by file", () => {
    // Three repository classes each have a `list` method. Keyed by name
    // alone, the diff used to keep one of them and drop the rest.
    const library = (file: string): BehavioralSummary => ({
      ...routeSummary("list", "/unused"),
      kind: "library",
      location: { file, range: { start: 1, end: 20 }, exportName: "list" },
      identity: { name: "list", exportPath: ["list"], boundaryBinding: null },
    });
    const before = [library("src/users.ts"), library("src/teams.ts")];
    const after = [library("src/users.ts"), library("src/invitations.ts")];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as {
        summaries: Array<{ key: string; change: string }>;
      };
      expect(parsed.summaries).toEqual([
        expect.objectContaining({
          key: "library::src/invitations.ts::list",
          change: "added",
        }),
        expect.objectContaining({
          key: "library::src/teams.ts::list",
          change: "removed",
        }),
      ]);
    });
  });

  it("pairs a renamed handler by its route and a renamed caller by its name", () => {
    // A handler is usually an anonymous callback, so the route is the
    // only identity it keeps across a rename. A caller has a name of
    // its own, and the same rename is a unit leaving and one arriving.
    const caller = (name: string): BehavioralSummary => ({
      ...routeSummary(name, "/pet/{id}"),
      kind: "client",
    });
    const before = [routeSummary("getUser", "/users/:id"), caller("getPet")];
    const after = [routeSummary("readUser", "/users/:id"), caller("fetchPet")];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, json: true }),
      );
      const parsed = JSON.parse(output) as {
        summaries: Array<{ key: string; change: string }>;
      };
      const byKey = Object.fromEntries(
        parsed.summaries.map((s) => [s.key, s.change]),
      );
      expect(byKey).toEqual({
        "client:GET /pet/{id}::getPet": "removed",
        "client:GET /pet/{id}::fetchPet": "added",
      });
    });
  });
});

describe("inspect --diff --json, what moved at each boundary", () => {
  interface DiffJson {
    boundaries: Array<{
      boundary: string;
      unit: string;
      file: string;
      outcomes: Array<{ change: string; outcome: string; was?: string }>;
      effects: Array<{ change: string; effect: string; through: string[] }>;
    }>;
    causes: Array<{
      from: { file: string; name: string };
      change: string;
      outcome: string;
      at: string[];
    }>;
  }

  const diffJson = (paths: { before: string; after: string }): DiffJson =>
    JSON.parse(
      captureStdout(() => inspectDiff({ ...paths, json: true })).output,
    ) as DiffJson;

  /** The same unit on lines of its own, so no two units share a location. */
  const atLine = (s: BehavioralSummary, line: number): BehavioralSummary => ({
    ...s,
    location: { ...s.location, range: { start: line, end: line + 10 } },
  });

  it("lists what each route now reaches through a helper they share", () => {
    // Neither route's own summary moved. Only the helper did, so without
    // the reach a program could not tell that both routes read the table.
    const route = (name: string, routePath: string): BehavioralSummary =>
      respondsWith(name, routePath, { effects: [callTo("loadOrder")] });
    const routes = [route("show", "/orders/:id"), route("list", "/orders")];

    withFiles(
      [...routes, link("loadOrder", null)],
      [...routes, link("loadOrder", null, [READS_ORDERS])],
      (paths) => {
        const parsed = diffJson(paths);
        expect(parsed.boundaries.map((block) => block.boundary)).toEqual([
          "GET /orders",
          "GET /orders/{id}",
        ]);
        for (const block of parsed.boundaries) {
          expect(block.effects).toEqual([
            {
              change: "added",
              effect: "reads aws.dynamodb:orders",
              relation: "reads",
              boundary: "aws.dynamodb:orders",
              through: ["loadOrder"],
            },
          ]);
        }
      },
    );
  });

  it("lists every outcome of a route that is new, where the text cuts the list short", () => {
    const wide: BehavioralSummary = {
      ...respondsWith("report", "/reports", {}),
      transitions: Array.from({ length: 8 }, (_, i) => ({
        id: `t${i}`,
        conditions: [],
        output: {
          type: "response" as const,
          statusCode: { type: "literal" as const, value: 200 + i },
          body: null,
          headers: {},
        },
        effects: [],
        location: { start: i, end: i + 1 },
        isDefault: false,
      })),
    };

    withFiles([], [wide], (paths) => {
      const [block] = diffJson(paths).boundaries;
      expect(block?.outcomes).toHaveLength(8);
      expect(block?.outcomes[7]).toEqual({
        change: "added",
        outcome: "responds 207",
      });
    });
  });

  it("names the wrapper behind an outcome only one route got", () => {
    withFiles(
      [behindFilter("show", "/orders/:id", false)],
      [behindFilter("show", "/orders/:id", true)],
      (paths) => {
        const parsed = diffJson(paths);
        expect(parsed.causes).toEqual([]);
        expect(parsed.boundaries[0]?.outcomes).toEqual([
          { change: "added", outcome: "responds 401", from: LOGIN_FILTER },
        ]);
      },
    );
  });

  it("leaves out a boundary whose only change went under the filter, as the text does", () => {
    const routes = (guarded: boolean): BehavioralSummary[] => [
      atLine(behindFilter("show", "/orders/:id", guarded), 100),
      atLine(behindFilter("create", "/orders", guarded), 200),
    ];

    withFiles(routes(false), routes(true), (paths) => {
      const parsed = diffJson(paths);
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(parsed.boundaries).toEqual([]);
      expect(parsed.causes.map((cause) => cause.at)).toEqual([
        ["GET /orders", "GET /orders/{id}"],
      ]);
      expect(output).not.toMatch(/^[+~-] serves /m);
      expect(output).toContain("From require_login");
    });
  });

  it("agrees with the printed report on a filter's outcomes and what it reaches", () => {
    // The filter adds a 401 at two of the three routes it runs on and
    // starts reading a table at all three. One route also adds a 404 of
    // its own, which stays under that route in both forms.
    const filter = (effects: Effect[]): BehavioralSummary => {
      const unit = link("require_login", null, effects);
      return {
        ...unit,
        location: { ...unit.location, file: LOGIN_FILTER.file },
      };
    };
    const ownNotFound: Transition = {
      id: "show:404",
      conditions: [],
      output: {
        type: "response",
        statusCode: { type: "literal", value: 404 },
        body: null,
        headers: {},
      },
      effects: [],
      location: { start: 3, end: 4 },
      isDefault: false,
    };
    const routes = (guarded: boolean): BehavioralSummary[] => {
      const show = atLine(behindFilter("show", "/orders/:id", guarded), 100);
      return [
        guarded
          ? { ...show, transitions: [...show.transitions, ownNotFound] }
          : show,
        atLine(behindFilter("create", "/orders", guarded), 200),
        atLine(behindFilter("health", "/health", false), 300),
      ];
    };

    withFiles(
      [...routes(false), filter([])],
      [...routes(true), filter([READS_ORDERS])],
      (paths) => {
        const parsed = diffJson(paths);
        const { output } = captureStdout(() => inspectDiff(paths));

        expect(parsed.causes).toEqual([
          {
            from: LOGIN_FILTER,
            change: "added",
            outcome: "responds 401",
            at: ["GET /orders", "GET /orders/{id}"],
            notAt: ["GET /health"],
            covered: 3,
          },
        ]);
        expect(output).toContain(
          [
            `From ${LOGIN_FILTER.name}  ${LOGIN_FILTER.file}`,
            "  + responds 401",
            "    at GET /orders and GET /orders/{id}",
            "    not at GET /health, which it also runs on",
          ].join("\n"),
        );

        // Each block the text prints is a boundary in the JSON, and each
        // line under it is an outcome or an effect of that boundary.
        const printed = output
          .split("\n\n")
          .filter((block) => /^[+~-] serves /.test(block));
        expect(printed).toHaveLength(parsed.boundaries.length);
        for (const block of parsed.boundaries) {
          const text = printed.find((lines) =>
            lines.startsWith(
              `~ serves ${block.boundary}  ${block.file}::${block.unit}`,
            ),
          );
          const expected = [
            ...block.outcomes.map(
              (line) =>
                `    ${line.change === "added" ? "+" : "-"} ${line.outcome}`,
            ),
            ...block.effects.map(
              (line) =>
                `    ${line.change === "added" ? "+" : "-"} ${line.effect}  through ${line.through.join(" -> ")}`,
            ),
          ];
          for (const line of expected) {
            expect(text).toContain(line);
          }
        }
        expect(parsed.boundaries.flatMap((block) => block.outcomes)).toEqual([
          { change: "added", outcome: "responds 404" },
        ]);
        expect(parsed.boundaries.map((block) => block.effects.length)).toEqual([
          1, 1, 1,
        ]);
      },
    );
  });
});

describe("inspect, a route the wrappers cover", () => {
  const withSummaries = (
    summaries: BehavioralSummary[],
    run: (file: string) => void,
  ) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-wrappers-"));
    const file = path.join(dir, "api.json");
    fs.writeFileSync(file, JSON.stringify(summaries));
    try {
      run(file);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };

  const wrapped = (applied: WrapperMetadata["applied"]): BehavioralSummary => ({
    ...routeSummary("getUser", "/users/:id"),
    metadata: withWrapperMetadata(undefined, { applied }),
  });

  it("points at each wrapper, with the scope the registration gave it", () => {
    withSummaries(
      [
        wrapped([
          { file: "src/requireCaller.ts", name: "requireCaller", scope: "/v1" },
        ]),
      ],
      (file) => {
        const { output } = captureStdout(() => inspect({ file }));
        expect(output).toContain(
          "wrapped by requireCaller (src/requireCaller.ts) for /v1",
        );
      },
    );
  });

  it("says which wrapper only runs when the route throws", () => {
    withSummaries(
      [wrapped([{ file: "src/app.ts", name: "onError", onThrow: true }])],
      (file) => {
        const { output } = captureStdout(() => inspect({ file }));
        expect(output).toContain("wrapped by onError (src/app.ts) on a throw");
      },
    );
  });

  it("says which wrapper produced an outcome the route's own body does not", () => {
    const route = wrapped([
      { file: "src/requireCaller.ts", name: "requireCaller" },
    ]);
    withSummaries(
      [
        {
          ...route,
          transitions: [
            {
              id: "denied",
              conditions: [],
              output: {
                type: "response",
                statusCode: { type: "literal", value: 401 },
                body: null,
                headers: {},
              },
              effects: [],
              location: { start: 3, end: 3 },
              isDefault: false,
              metadata: withWrapperMetadata(undefined, {
                from: { file: "src/requireCaller.ts", name: "requireCaller" },
              }),
            },
          ],
        },
      ],
      (file) => {
        const { output } = captureStdout(() => inspect({ file }));
        expect(bodyText(output)).toContain(
          ["    from requireCaller, before the handler", "      -> 401"].join(
            "\n",
          ),
        );
      },
    );
  });

  it("prints each wrapper's tests apart from the route's, in the order a request meets them", () => {
    const filter = { file: "app/controllers/notes.rb", name: "requireAccount" };
    const handler = {
      file: "app/controllers/notes.rb",
      name: "notFound",
      onThrow: true,
    };
    const signedIn: Predicate = {
      type: "opaque",
      sourceText: "@account",
      reason: "complexExpression",
    };
    const found: Predicate = {
      type: "opaque",
      sourceText: "note",
      reason: "complexExpression",
    };
    const outcome = (
      id: string,
      status: number,
      conditions: Predicate[],
      from?: WrapperReference,
    ): Transition => ({
      id,
      conditions,
      output: {
        type: "response",
        statusCode: { type: "literal", value: status },
        body: null,
        headers: {},
      },
      effects: [],
      location: { start: 1, end: 1 },
      isDefault: false,
      ...(from === undefined
        ? {}
        : { metadata: withWrapperMetadata(undefined, { from }) }),
    });
    withSummaries(
      [
        {
          ...wrapped([filter, handler]),
          transitions: [
            outcome(
              "redirect",
              302,
              [{ type: "negation", operand: signedIn }],
              filter,
            ),
            outcome("shown", 200, [found]),
            outcome("missing", 404, [{ type: "negation", operand: found }]),
            outcome("rescued", 404, [], handler),
          ],
        },
      ],
      (file) => {
        const { output } = captureStdout(() => inspect({ file }));
        expect(bodyText(output)).toContain(
          [
            "    from requireAccount, before the handler",
            "      if  !(@account)",
            "        -> 302",
            "    from the handler",
            "      if  note",
            "        -> 200",
            "      else",
            "        -> 404",
            "    from notFound, on a throw",
            "      -> 404",
          ].join("\n"),
        );
      },
    );
  });

  it("counts the wrappers it has no room to list", () => {
    withSummaries(
      [
        wrapped([
          { file: "src/a.ts", name: "a" },
          { file: "src/b.ts", name: "b" },
          { file: "src/c.ts", name: "c" },
          { file: "src/d.ts", name: "d" },
        ]),
      ],
      (file) => {
        const { output } = captureStdout(() => inspect({ file }));
        expect(output).toContain("+1 more");
        expect(output).not.toContain("src/d.ts");
      },
    );
  });
});

describe("inspect, two guards in front of a route, in each language", () => {
  const fixtures = path.resolve(__dirname, "../../../fixtures");

  /** The route's outcomes as inspect prints them, without the effect lines. */
  async function printedOutcomes(
    fixture: string,
    options: { lang?: "python" | "ruby"; frameworks: string[] },
  ): Promise<string[]> {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "suss-guards-"));
    const file = path.join(out, "summaries.json");
    try {
      await extract({
        dir: path.join(fixtures, fixture),
        ...(options.lang === undefined ? {} : { lang: options.lang }),
        frameworks: options.frameworks,
        output: file,
        noCache: true,
        quiet: true,
      });
      const { output } = captureStdout(() => inspect({ file }));
      const lines = bodyText(output).split("\n");
      const header = lines.findIndex((line) => line.includes("GET /notes/"));
      const end = lines.findIndex(
        (line, at) => at > header && line.trim() === "",
      );
      return lines
        .slice(header + 1, end)
        .filter((line) => !line.trimStart().startsWith("+ "));
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
    }
  }

  it("prints Express middleware tests apart from the handler's", async () => {
    expect(
      await printedOutcomes("wrapper-guards", { frameworks: ["express"] }),
    ).toEqual([
      "    from requireAccount, before the handler",
      "      if  !(signedIn(req))",
      "        -> 401 { error }",
      "    from requireEditor, before the handler",
      "      if  !(canEdit(req))",
      "        -> 403 { error }",
      "    from the handler",
      "      if  !notes.find()",
      "        -> 404 { error }",
      "      else",
      "        -> 200 { id, body }",
    ]);
  });

  it("prints FastAPI dependency tests apart from the route's, with the validation response first", async () => {
    expect(
      await printedOutcomes("wrapper-guards-python", {
        lang: "python",
        frameworks: ["fastapi"],
      }),
    ).toEqual([
      "    from require_account, before the handler",
      "      if  !(signed_in(request))",
      "        -> 401",
      "    from require_editor, before the handler",
      "      if  !(can_edit(request))",
      "        -> 403",
      "    from the handler",
      "      if  request input fails validation",
      "        -> 422",
      "      elif  note",
      "        -> 200",
      "      else",
      "        -> 404",
    ]);
  });

  it("prints Rails filter tests apart from the action's", async () => {
    expect(
      await printedOutcomes("wrapper-guards-ruby", {
        lang: "ruby",
        frameworks: ["rails"],
      }),
    ).toEqual([
      "    from require_account, before the handler",
      "      if  !(@account)",
      "        -> 401",
      "    from require_editor, before the handler",
      "      if  !(@account.can_edit?)",
      "        -> 403",
      "    from the handler",
      "      if  note",
      "        -> 200",
      "      else",
      "        -> 404",
    ]);
  });
});

describe("which inspect forms take --json", () => {
  const quietly = async (args: string[]): Promise<number> => {
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      return await runCli(args);
    } finally {
      process.stderr.write = original;
    }
  };

  it("refuses it for a plain read, and says where to get JSON", async () => {
    // The file inspect reads is already JSON, so printing it again
    // helps nobody. A diff is worked out from two files and lives in
    // neither, which is why that form takes the flag.
    expect(await quietly(["inspect", "summaries.json", "--json"])).toBe(1);
  });

  it("refuses it for --dir, which used to drop it without a word", async () => {
    expect(await quietly(["inspect", "--dir", "summaries/", "--json"])).toBe(1);
  });
});

describe("inspect --diff, human output", () => {
  /** The same unit, moved to a file of its own. */
  const inFile = (s: BehavioralSummary, file: string): BehavioralSummary => ({
    ...s,
    location: { ...s.location, file },
  });

  const changedTo = (
    name: string,
    file: string,
    status: number,
  ): BehavioralSummary =>
    inFile(
      respondsWith(name, `/${name}`, {
        output: {
          type: "response",
          statusCode: { type: "literal", value: status },
          body: null,
          headers: {},
        },
      }),
      file,
    );

  it("groups the units under the file they are in", () => {
    const before = [
      changedTo("getUser", "src/users.ts", 200),
      changedTo("getTeam", "src/teams.ts", 200),
    ];
    const after = [
      changedTo("getUser", "src/users.ts", 201),
      changedTo("getTeam", "src/teams.ts", 202),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("src/teams.ts\n  ~ getTeam");
      expect(output).toContain("src/users.ts\n  ~ getUser");
      expect(output.indexOf("src/teams.ts")).toBeLessThan(
        output.indexOf("src/users.ts"),
      );
    });
  });

  it("puts the files the change did not touch first", () => {
    // A unit that moved without its own file moving is the one a
    // reviewer has no other way to find.
    const before = [
      changedTo("getUser", "src/users.ts", 200),
      changedTo("getTeam", "src/teams.ts", 200),
    ];
    const after = [
      changedTo("getUser", "src/users.ts", 201),
      changedTo("getTeam", "src/teams.ts", 202),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, changedFiles: ["src/teams.ts"] }),
      );
      const byFile = output.slice(output.indexOf("Changes by file"));
      expect(byFile.indexOf("src/users.ts")).toBeLessThan(
        byFile.indexOf("src/teams.ts"),
      );
      expect(output).toContain("src/teams.ts  (changed in this pull request)");
    });
  });

  it("names the units in a file and leaves the detail to that file's diff", () => {
    const before = [changedTo("getTeam", "src/teams.ts", 200)];
    const after = [changedTo("getTeam", "src/teams.ts", 202)];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, changedFiles: ["src/teams.ts"] }),
      );
      const byFile = output.slice(output.indexOf("Changes by file"));
      expect(byFile).toContain("src/teams.ts  (changed in this pull request)");
      expect(byFile).toContain("~ getTeam");
      expect(byFile).not.toContain("-> 202");
    });
  });

  it("stops at the budget and counts what it left out", () => {
    const files = Array.from({ length: 20 }, (_, i) => `src/file${i}.ts`);
    const before = files.map((f, i) => changedTo(`unit${i}`, f, 200));
    const after = files.map((f, i) => changedTo(`unit${i}`, f, 201));

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, budget: 400 }),
      );
      expect(output.length).toBeLessThan(700);
      expect(output).toMatch(/\.\.\. \d+ more boundaries/);
    });
  });

  it("counts one left-out file in the singular", () => {
    const before = [
      changedTo("first", "src/first.ts", 200),
      changedTo("second", "src/second.ts", 200),
    ];
    const after = [
      changedTo("first", "src/first.ts", 201),
      changedTo("second", "src/second.ts", 201),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, budget: 320 }),
      );
      expect(output).toContain("1 more unit in 1 more file");
    });
  });

  it("marks a unit that was added or removed under the file it was in", () => {
    const before = [changedTo("gone", "src/gone.ts", 200)];
    const after = [changedTo("fresh", "src/fresh.ts", 200)];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("+ serves GET /fresh  src/fresh.ts::fresh");
      expect(output).toContain("- serves GET /gone  src/gone.ts::gone");
      expect(output).toContain("src/fresh.ts\n  + fresh");
      expect(output).toContain("src/gone.ts\n  - gone");
    });
  });

  it("names the effect a transition picked up, where the two lines read the same", () => {
    // The short line says the output and the conditions, so a new
    // effect under an unchanged response printed as one line twice.
    const before = respondsWith("getUser", "/users/:id", {});
    const after = respondsWith("getUser", "/users/:id", {
      effects: [{ type: "stateChange", variable: "auditCount" }],
    });

    withFiles([before], [after], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("+ sets auditCount");
    });
  });

  it("spells out the guard of a fall-through whose guard is what changed", () => {
    // A new guard in front of the fall-through gives it a new id. Matched
    // by id, that printed as the same "(default)" line removed and added.
    const before = respondsWith("createUser", "/users", { id: "t1" });
    const after = respondsWith("createUser", "/users", {
      id: "t2",
      conditions: [
        {
          type: "negation",
          operand: {
            type: "comparison",
            left: { type: "unresolved", sourceText: "name.length" },
            op: "gt",
            right: { type: "literal", value: 64 },
          },
        },
      ],
    });

    withFiles([before], [after], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("~ was  responds 200\n");
      expect(output).toContain("now  responds 200  when  !(name.length > 64)");
      expect(output).not.toContain("(default)");
    });
  });

  const EMITS: Effect = { type: "emission", event: "order.placed" };

  const MUTATES: Effect = {
    type: "mutation",
    target: "cart.items",
    operation: "update",
  };

  /** A route that calls `first`, and a chain of that many functions after it. */
  const chain = (length: number, tail: Effect[]): BehavioralSummary[] => {
    const names = Array.from({ length }, (_, i) => `hop${i}`);
    const handler: BehavioralSummary = {
      ...routeSummary("show", "/orders/:id"),
      transitions: [
        {
          id: "show:200",
          conditions: [],
          output: {
            type: "response",
            statusCode: { type: "literal", value: 200 },
            body: null,
            headers: {},
          },
          effects: [
            {
              type: "invocation",
              callee: "hop0",
              args: [],
              async: true,
              summary: "test::src/hop0.ts::hop0",
            },
          ],
          location: { start: 2, end: 8 },
          isDefault: true,
        },
      ],
      identity: {
        ...routeSummary("show", "/orders/:id").identity,
        id: "test::src/handlers/show.ts::show",
      },
    };
    return [
      handler,
      ...names.map((name, i) =>
        link(name, names[i + 1] ?? null, i === length - 1 ? tail : []),
      ),
    ];
  };

  it("reports the table a route now reads, and the calls it takes to reach it", () => {
    withFiles(chain(1, []), chain(1, [READS_ORDERS]), (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("+ reads aws.dynamodb:orders  through hop0");
    });
  });

  it("collapses the middle of a long chain and counts what it skipped", () => {
    withFiles(chain(4, []), chain(4, [READS_ORDERS]), (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain(
        "through hop0 -> (2 intermediate units collapsed) -> hop3",
      );
    });
  });

  /** The same units, with every call out of `from` possible and no longer certain. */
  const unsureFrom = (
    from: string,
    units: BehavioralSummary[],
  ): BehavioralSummary[] => {
    const unsure = (effect: Effect): Effect =>
      effect.type === "invocation" && effect.summary !== undefined
        ? {
            ...effect,
            summary: undefined,
            possibleSummaries: [effect.summary],
          }
        : effect;
    return units.map((unit) =>
      unit.identity.name === from
        ? {
            ...unit,
            transitions: unit.transitions.map((transition) => ({
              ...transition,
              effects: transition.effects.map(unsure),
            })),
          }
        : unit,
    );
  };

  it("says a chain is only possible when the call that makes it so is not printed", () => {
    const after = unsureFrom("hop1", chain(4, [READS_ORDERS]));
    withFiles(chain(4, []), after, (paths) => {
      const shown = (chain: number | "full"): string =>
        captureStdout(() => inspectDiff({ ...paths, chain })).output;

      expect(shown(3)).toContain(
        "through hop0 -> (2 intermediate units collapsed) -> hop3, and a call on the way may run another function\n",
      );
      expect(shown(0)).toContain(
        "+ reads aws.dynamodb:orders  through a call that may run another function\n",
      );
      expect(shown("full")).toContain(
        "through hop0 -> hop1 -> hop2, which may run hop2 -> hop3\n",
      );
    });
  });

  it("prints every call when the reader asks for the whole chain", () => {
    withFiles(chain(4, []), chain(4, [READS_ORDERS]), (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, chain: "full" }),
      );
      expect(output).toContain("through hop0 -> hop1 -> hop2 -> hop3");
    });
  });

  it("prints no chain at all when the reader asks for none", () => {
    withFiles(chain(4, []), chain(4, [READS_ORDERS]), (paths) => {
      const { output } = captureStdout(() =>
        inspectDiff({ ...paths, chain: 0 }),
      );
      expect(output).toContain("+ reads aws.dynamodb:orders\n");
      expect(output).not.toContain("through");
    });
  });

  const readsEnv = (name: string): Effect => ({
    type: "interaction",
    binding: runtimeConfigBinding({ recognition: "python-env" }),
    callee: `os.environ["${name}"]`,
    interaction: { class: "config-read", name, defaulted: false },
  });

  it("says each variable a route now reads down a chain", () => {
    const after = chain(1, [readsEnv("BUCKET"), readsEnv("REGION")]);
    withFiles(chain(1, []), after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("+ reads runtime-config BUCKET  through hop0");
      expect(output).toContain("+ reads runtime-config REGION  through hop0");
    });
  });

  it("says a variable the route itself reads once", () => {
    const [before] = chain(1, []);
    const after: BehavioralSummary = {
      ...before,
      transitions: before.transitions.map((transition) => ({
        ...transition,
        effects: [readsEnv("BUCKET")],
      })),
    };
    withFiles([before], [after], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      const line = "+ reads runtime-config BUCKET";
      expect(output).toContain(line);
      expect(output.indexOf(line)).toBe(output.lastIndexOf(line));
    });
  });

  it("says a filter's outcome once, with how far it reaches", () => {
    // Fourteen routes gaining a 401 is one filter. Said route by route,
    // a reviewer has to work out for themselves that it was one edit.
    const before = [
      behindFilter("show", "/orders/:id", false),
      behindFilter("create", "/orders", false),
      behindFilter("health", "/health", false),
    ];
    const after = [
      behindFilter("show", "/orders/:id", true),
      behindFilter("create", "/orders", true),
      behindFilter("health", "/health", false),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain(
        "From require_login  app/controllers/application_controller.rb",
      );
      expect(output).toContain("at GET /orders and GET /orders/{id}");
      expect(output).toContain("not at GET /health, which it also runs on");
      // The line said once above is not repeated under either route.
      expect(output.split("+ responds 401")).toHaveLength(2);
    });
  });

  it("counts a unit's lines rather than writing out a long list", () => {
    const many = (status: number): BehavioralSummary => ({
      ...changedTo("bulk", "src/bulk.ts", status),
      kind: "library",
      identity: { name: "bulk", exportPath: ["bulk"], boundaryBinding: null },
      transitions: Array.from({ length: 5 }, (_, i) => ({
        id: `t${i}`,
        conditions: [],
        output: {
          type: "response" as const,
          statusCode: { type: "literal" as const, value: status + i },
          body: null,
          headers: {},
        },
        effects: [],
        location: { start: i, end: i + 1 },
        isDefault: false,
      })),
    });

    withFiles([many(200)], [many(300)], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("~ bulk  5 outcomes");
      expect(output).not.toContain("-> 300");
    });
  });

  it("says what a unit started doing, in the words the effect goes by", () => {
    const withEffect = (effects: Effect[]): BehavioralSummary => ({
      ...respondsWith("save", "/orders", { effects }),
    });

    withFiles([withEffect([])], [withEffect([EMITS, MUTATES])], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("+ emits order.placed");
      expect(output).toContain("+ updates cart.items");
    });
  });

  it("says what a route stopped reaching", () => {
    withFiles(chain(1, [READS_ORDERS]), chain(1, []), (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("- reads aws.dynamodb:orders  through hop0");
      expect(output).toContain("- reads aws.dynamodb:orders\n");
    });
  });

  it("lists what a new route does, and counts the rest of a long list", () => {
    const wide = (): BehavioralSummary => ({
      ...respondsWith("report", "/reports", {}),
      transitions: Array.from({ length: 8 }, (_, i) => ({
        id: `t${i}`,
        conditions: [],
        output: {
          type: "response" as const,
          statusCode: { type: "literal" as const, value: 200 + i },
          body: null,
          headers: {},
        },
        effects: i === 0 ? [EMITS] : [],
        location: { start: i, end: i + 1 },
        isDefault: false,
      })),
    });

    withFiles([], [wide()], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("+ serves GET /reports");
      expect(output).toContain("2 transitions more");
      expect(output).toContain("+ emits order.placed");
    });
  });

  /** A route whose 200 responds with these fields. */
  const respondsWithFields = (fields: string[]): BehavioralSummary => ({
    ...respondsWith("show", "/orders/:id", {
      output: {
        type: "response",
        statusCode: { type: "literal", value: 200 },
        body: {
          type: "record",
          properties: Object.fromEntries(
            fields.map((name) => [name, { type: "text" as const }]),
          ),
        },
        headers: {},
      },
    }),
  });

  it("marks the field a body lost, in the line that responds", () => {
    const before = [respondsWithFields(["id", "name", "email"])];
    const after = [respondsWithFields(["id", "name"])];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("~ responds 200 { id, name, -email }");
      expect(output).not.toContain("was  responds");
    });
  });

  it("says what a field's type was and what it is now", () => {
    const before = [respondsWithFields(["id", "total"])];
    const after = [
      {
        ...respondsWithFields(["id"]),
        transitions: [
          {
            ...(respondsWithFields(["id"]).transitions[0] as Transition),
            output: {
              type: "response" as const,
              statusCode: { type: "literal" as const, value: 200 },
              body: {
                type: "record" as const,
                properties: {
                  id: { type: "text" as const },
                  total: { type: "number" as const },
                },
              },
              headers: {},
            },
          },
        ],
      },
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("~total: string -> number");
    });
  });

  it("keeps every field that moved when it trims a wide body", () => {
    const held = ["id", "name", "total", "state", "at", "note", "tag"];
    const before = [respondsWithFields([...held, "email"])];
    const after = [respondsWithFields([...held, "currency"])];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain(
        "{ id, name, total, state, ..., +currency: string, -email }",
      );
    });
  });

  /** A route whose 200 responds with this body. */
  const respondsWithBody = (
    properties: Record<string, TypeShape>,
  ): BehavioralSummary =>
    respondsWith("summary", "/reports/:id/summary", {
      output: {
        type: "response",
        statusCode: { type: "literal", value: 200 },
        body: { type: "record", properties },
        headers: {},
      },
    });

  const record = (properties: Record<string, TypeShape>): TypeShape => ({
    type: "record",
    properties,
  });

  /** The paging fields a list response has beside the one that changes. */
  const paging: Record<string, TypeShape> = {
    page: { type: "integer" },
    size: { type: "integer" },
    total: { type: "integer" },
    pages: { type: "integer" },
  };

  it("says which nested field changed type, and from what to what", () => {
    const before = [
      respondsWithBody({
        meta: record({ metric: { type: "unknown" }, ...paging }),
        payload: { type: "unknown" },
      }),
    ];
    const after = [
      respondsWithBody({
        meta: record({ metric: { type: "text" }, ...paging }),
        payload: { type: "unknown" },
      }),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain(
        "~ responds 200 { ~meta.metric: any -> string, payload }",
      );
      expect(output).not.toContain("~meta:");
    });
  });

  it("prints the whole path of a field added deep in a shape", () => {
    const page = (fields: Record<string, TypeShape>) =>
      respondsWithBody({
        meta: record({ page: record(fields) }),
        data: { type: "unknown" },
      });
    const before = [page({ number: { type: "integer" } })];
    const after = [
      page({ number: { type: "integer" }, size: { type: "integer" } }),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("{ +meta.page.size: int, data }");
    });
  });

  it("prints the whole path of a nested field that went away", () => {
    const before = [respondsWithBody({ meta: record({ ...paging }) })];
    const { total: _gone, ...kept } = paging;
    const after = [respondsWithBody({ meta: record(kept) })];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("~ responds 200 { -meta.total }");
    });
  });

  it("follows a changed field into the records of a list", () => {
    const rows = (metric: TypeShape) =>
      respondsWithBody({
        data: {
          type: "array",
          items: record({ id: { type: "text" }, metric }),
        },
      });

    withFiles(
      [rows({ type: "unknown" })],
      [rows({ type: "number" })],
      (paths) => {
        const { output } = captureStdout(() => inspectDiff(paths));
        expect(output).toContain("{ ~data[].metric: any -> number }");
      },
    );
  });

  it("prints a nested field whole when it stopped being a record", () => {
    const before = [respondsWithBody({ meta: record({ ...paging }) })];
    const after = [respondsWithBody({ meta: { type: "null" } })];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain(
        "{ ~meta: { page, size, total, pages } -> null }",
      );
    });
  });

  it("prints a nested record whole when only the order of its fields moved", () => {
    const a: TypeShape = { type: "text" };
    const b: TypeShape = { type: "integer" };
    const before = [respondsWithBody({ meta: record({ a, b }) })];
    const after = [
      respondsWithBody({ meta: record({ b, a }), id: { type: "text" } }),
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("{ ~meta: { a, b } -> { b, a }, +id: string }");
    });
  });

  it("counts the changed fields past the first few inside one field", () => {
    const allOf = (shape: TypeShape) =>
      Object.fromEntries(
        ["a", "b", "c", "d", "e"].map((name) => [name, shape]),
      );
    const before = [
      respondsWithBody({ meta: record(allOf({ type: "unknown" })) }),
    ];
    const after = [respondsWithBody({ meta: record(allOf({ type: "text" })) })];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain(
        "{ ~meta.a: any -> string, ~meta.b: any -> string, ~meta.c: any -> string, and 2 more in meta }",
      );
    });
  });

  it("opens with how many boundaries moved and how much moved at them", () => {
    withFiles(chain(1, []), chain(1, [READS_ORDERS]), (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output.split("\n")[0]).toBe(
        "1 boundary changed: 1 effect. 1 unit inside the project also changed.",
      );
    });
  });

  it("keeps what a boundary returns apart from what it reaches", () => {
    const before = [changedTo("getTeam", "src/teams.ts", 200)];
    const after = [changedTo("getTeam", "src/teams.ts", 202)];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("(1 outcome)");
      expect(output).toContain("  outcomes\n    ~ was  responds 200");
      expect(output).not.toContain("effects");
    });
  });

  it("gives each boundary one function serves a block of its own", () => {
    // A shared `respond` middleware is the handler of every route that
    // lists it last, so the same file and name serve many boundaries.
    const serving = (routePath: string, status: number) => ({
      ...changedTo("respond", "src/respond.ts", status),
      identity: routeSummary("respond", routePath).identity,
    });
    const before = [serving("/users", 200), serving("/teams", 200)];
    const after = [serving("/users", 201), serving("/teams", 202)];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output.split("\n")[0]).toContain("2 boundaries changed");
      expect(output).toContain("~ serves GET /teams  src/respond.ts::respond");
      expect(output).toContain("~ serves GET /users  src/respond.ts::respond");
    });
  });

  it("prints no pair for an outcome that moved only in its effects", () => {
    const before = [changedTo("getTeam", "src/teams.ts", 200)];
    const after = [
      {
        ...changedTo("getTeam", "src/teams.ts", 200),
        transitions: [
          {
            ...(changedTo("getTeam", "src/teams.ts", 200)
              .transitions[0] as Transition),
            effects: [
              {
                type: "invocation" as const,
                callee: "audit",
                args: [],
                async: false,
              },
            ],
          },
        ],
      },
    ];

    withFiles(before, after, (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).not.toContain("~ was");
    });
  });

  it("writes out what a unit did where the file names it", () => {
    // A reader wants to know whether a unit changed what it returns or
    // what it does on the way, which a count of transitions never says.
    const [route, hop] = chain(1, [READS_ORDERS]);
    const before = chain(1, []);

    withFiles(
      before,
      [route as BehavioralSummary, hop as BehavioralSummary],
      (paths) => {
        const { output } = captureStdout(() => inspectDiff(paths));
        const byFile = output.slice(output.indexOf("Changes by file"));
        expect(byFile).toContain("+ reads aws.dynamodb:orders");
        expect(byFile).not.toContain('effects: [] -> [{"type"');
      },
    );
  });

  it("cuts a ref whose name is the whole printed type", () => {
    // A type the adapter cannot name comes through as the compiler's
    // printed text, thousands of characters for an inferred alias, and
    // the diff put all of it on one line.
    const wide = `Map<string, { ${Array.from({ length: 60 }, (_, i) => `field${i}: string`).join("; ")} }>`;
    const before = respondsWith("listUsers", "/users", {});
    const after = respondsWith("listUsers", "/users", {
      output: {
        type: "response",
        statusCode: { type: "literal", value: 200 },
        body: { type: "ref", name: wide },
        headers: {},
      },
    });

    withFiles([before], [after], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      const line = output
        .split("\n")
        .find((l) => l.includes("now  responds 200 Map<string"));
      expect(line).toBeDefined();
      expect(line?.length).toBeLessThan(160);
      expect(line).toMatch(/\.\.\.$/);
    });
  });

  it("stays quiet about a transition that only moved in the file", () => {
    const before = respondsWith("getUser", "/users/:id", {});
    const after = respondsWith("getUser", "/users/:id", {
      location: { start: 41, end: 45 },
    });

    withFiles([before], [after], (paths) => {
      const { output } = captureStdout(() => inspectDiff(paths));
      expect(output).toContain("No behavioral changes.");
    });
  });
});

describe("formatCondition", () => {
  const id: ValueRef = {
    type: "input",
    inputRef: "request.params.id",
    path: [],
  };

  it("takes a double negation back off", () => {
    expect(
      formatCondition({
        type: "negation",
        operand: {
          type: "negation",
          operand: { type: "truthinessCheck", subject: id, negated: false },
        },
      }),
    ).toBe("request.params.id");
  });

  it("flips a truthiness or null check rather than wrapping it", () => {
    expect(
      formatCondition({
        type: "negation",
        operand: { type: "truthinessCheck", subject: id, negated: false },
      }),
    ).toBe("!request.params.id");
    expect(
      formatCondition({
        type: "negation",
        operand: { type: "nullCheck", subject: id, negated: false },
      }),
    ).toBe("request.params.id != null");
    expect(
      formatCondition({
        type: "negation",
        operand: {
          type: "nullCheck",
          subject: id,
          negated: false,
          strictly: "undefined",
        },
      }),
    ).toBe("request.params.id !== undefined");
  });

  it("wraps anything else it cannot flip", () => {
    expect(
      formatCondition({
        type: "negation",
        operand: {
          type: "comparison",
          left: id,
          op: "eq",
          right: { type: "literal", value: "x" },
        },
      }),
    ).toBe('!(request.params.id === "x")');
  });

  it("writes a call, a property check and a compound as the code has them", () => {
    expect(
      formatCondition({ type: "call", callee: "isAdmin", args: [id] }),
    ).toBe("isAdmin(request.params.id)");
    expect(
      formatCondition({
        type: "propertyExists",
        subject: id,
        property: "role",
        negated: true,
      }),
    ).toBe('!request.params.id.has("role")');
    expect(
      formatCondition({
        type: "compound",
        op: "or",
        operands: [
          { type: "truthinessCheck", subject: id, negated: false },
          { type: "truthinessCheck", subject: id, negated: true },
        ],
      }),
    ).toBe("request.params.id || !request.params.id");
  });
});

describe("a Lambda the template declares no trigger for", () => {
  const lambdaSummary = (eventTypes: string[]): BehavioralSummary => ({
    kind: "handler",
    location: {
      file: "src/worker.ts",
      range: { start: 1, end: 5 },
      exportName: "handler",
    },
    identity: {
      name: "OrphanFunction.handler",
      exportPath: ["OrphanFunction.handler"],
      boundaryBinding: unitInvocationBinding({
        recognition: "aws-lambda",
        deploymentTarget: "lambda",
        instanceName: "OrphanFunction",
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: {
      awsLambda: {
        handler: "src/worker.handler",
        recognition: "recognized-not-http",
        eventTypes,
      },
    },
  });

  /** A caller whose one effect invokes the function it is given. */
  const invokerSummary = (instanceName: string | null): BehavioralSummary => ({
    kind: "handler",
    location: {
      file: "src/caller.ts",
      range: { start: 1, end: 5 },
      exportName: "handler",
    },
    identity: {
      name: "CallerFunction.handler",
      exportPath: ["CallerFunction.handler"],
      boundaryBinding: unitInvocationBinding({
        recognition: "aws-lambda",
        deploymentTarget: "lambda",
        instanceName: "CallerFunction",
      }),
    },
    inputs: [],
    transitions: [
      {
        id: "t0",
        conditions: [],
        output: { type: "return", value: null },
        effects: [
          {
            type: "interaction",
            binding: unitInvocationBinding({
              recognition: "aws-lambda",
              deploymentTarget: "lambda",
              instanceName,
            }),
            callee: "lambda.send",
            interaction: { class: "unit-invoke" },
          },
        ],
        location: { start: 1, end: 5 },
        isDefault: false,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: {},
  });

  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  const inspectAll = (summaries: BehavioralSummary[]): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-trigger-"));
    tempDirs.push(dir);
    const file = path.join(dir, "code.json");
    fs.writeFileSync(file, JSON.stringify(summaries));
    return captureStdout(() => inspect({ file })).output;
  };

  it("says nothing in the run invokes it", () => {
    const output = inspectAll([lambdaSummary([])]);

    expect(output).toContain("The template doesn't route an event here");
    expect(output).toContain("outside what suss read");
  });

  it("names the function that invokes it", () => {
    const output = inspectAll([
      lambdaSummary([]),
      invokerSummary("OrphanFunction"),
    ]);

    expect(output).toContain("It is invoked by CallerFunction.handler");
  });

  it("says an invoke that settles its target at run time could reach it", () => {
    const output = inspectAll([lambdaSummary([]), invokerSummary(null)]);

    expect(output).toContain("with 1 invoke here working out the target");
  });

  it("stays quiet when an event reaches it", () => {
    const output = inspectAll([lambdaSummary(["SQS"])]);

    expect(output).not.toContain("The template doesn't route");
  });
});

describe("a config read in a body", () => {
  const readsBucket: BehavioralSummary = {
    kind: "handler",
    location: {
      file: "src/worker.ts",
      range: { start: 1, end: 5 },
      exportName: "handler",
    },
    identity: {
      name: "Worker.handler",
      exportPath: ["Worker.handler"],
      boundaryBinding: unitInvocationBinding({
        recognition: "aws-lambda",
        deploymentTarget: "lambda",
        instanceName: "Worker",
      }),
    },
    inputs: [],
    transitions: [
      {
        id: "t0",
        conditions: [],
        output: { type: "return", value: null },
        effects: [
          {
            type: "interaction",
            binding: runtimeConfigBinding({ recognition: "python-env" }),
            callee: 'os.environ["BUCKET"]',
            interaction: {
              class: "config-read",
              name: "BUCKET",
              defaulted: false,
            },
          },
        ],
        location: { start: 1, end: 5 },
        isDefault: false,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: {},
  };

  it("says which variable the body reads", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-config-"));
    try {
      const file = path.join(dir, "code.json");
      fs.writeFileSync(file, JSON.stringify([readsBucket]));
      const { output } = captureStdout(() => inspect({ file }));

      expect(output).toContain("+ reads runtime-config BUCKET");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
