/**
 * Every object inherits members such as `constructor` and `toString`, so
 * a lookup of a name a record doesn't have can find one of those. These
 * tests use such names as the field, package and unit names suss reads.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createTypeScriptAdapter } from "@suss/adapter-typescript";
import { functionCallBinding, restBinding } from "@suss/behavioral-ir";
import expressFramework from "@suss/framework-express";
import { createTestProject } from "@suss/test-project";

import { parseQuestion } from "./ask.js";
import { corroborateSummary } from "./corroborate.js";
import { databasesDeclaredIn } from "./declaredDatabase.js";
import { inspectDiff } from "./inspect.js";
import { intentOutcomes } from "./intentOutcomes.js";
import { draftedReceives } from "./intentReceives.js";
import { differenceTexts } from "./valueDiff.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  TypeShape,
} from "@suss/behavioral-ir";

const text: TypeShape = { type: "text" };
const INHERITED = ["constructor", "toString", "__proto__"];

const route = restBinding({
  transport: "http",
  method: "POST",
  path: "/orders",
  recognition: "test",
});

/** `Object.fromEntries` makes `__proto__` a key of its own, as `JSON.parse` does. */
const rec = (...names: string[]): TypeShape => ({
  type: "record",
  properties: Object.fromEntries(names.map((name) => [name, text])),
});

/** A handler that takes `req`, reads these paths off it, and responds with this body. */
function handler(opts: {
  binding?: BoundaryBinding;
  body?: TypeShape;
  expectedInput?: TypeShape;
  reads?: string[][];
}): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "src/orders.ts",
      range: { start: 1, end: 9 },
      exportName: "create",
    },
    identity: {
      name: "create",
      exportPath: ["create"],
      boundaryBinding: opts.binding ?? route,
    },
    inputs: [
      {
        type: "parameter",
        name: "req",
        position: 0,
        role: "request",
        shape: null,
      },
    ],
    inputReads: (opts.reads ?? []).map((read) => ({
      input: "req",
      path: read,
    })),
    metadata: {
      requestSpelling: {
        body: { path: ["request", "body"], saysWhichField: true },
      },
    },
    transitions: [
      {
        id: "t200",
        conditions: [],
        output: {
          type: "response",
          statusCode: { type: "literal", value: 200 },
          body: opts.body ?? null,
          headers: {},
        },
        effects: [],
        location: { start: 1, end: 9 },
        isDefault: true,
        ...(opts.expectedInput === undefined
          ? {}
          : { expectedInput: opts.expectedInput }),
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-inherited-names-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.each(INHERITED)("a field called %s", (name) => {
  it("is printed among the keys that came and went", () => {
    const having = Object.fromEntries([[name, 1]]);
    expect(differenceTexts("args", { id: 1 }, { id: 1, ...having })).toEqual(
      differenceTexts("args", { id: 1 }, { id: 1, total: 1 }).map((line) =>
        line.replaceAll("total", name),
      ),
    );
  });

  it("is drafted as a property of the body a route reads", () => {
    const drafted = draftedReceives(
      [handler({ reads: [["body", name]] })],
      route,
      () => [],
    );
    expect(drafted).toEqual({
      body: { properties: Object.fromEntries([[name, { type: "unknown" }]]) },
    });
    expect(JSON.stringify(drafted)).toContain(`"${name}"`);
  });

  it("is drafted without a type when the expected input leaves it out", () => {
    const expectedInput: TypeShape = {
      type: "record",
      properties: { body: rec("id") },
    };
    const drafted = draftedReceives(
      [handler({ reads: [["body", name]], expectedInput })],
      route,
      () => [],
    );
    expect(drafted).toEqual({
      body: { properties: Object.fromEntries([[name, { type: "unknown" }]]) },
    });
  });
});

describe.each(["constructor", "toString"])(
  "a body field called %s in a diff",
  (name) => {
    it("is marked when the body loses it", () => {
      const written = [rec("id", name), rec("id")].map((body, at) => {
        const file = path.join(dir, `${at}.json`);
        fs.writeFileSync(file, JSON.stringify([handler({ body })]));
        return file;
      });
      const out: string[] = [];
      const original = process.stdout.write;
      process.stdout.write = ((chunk: string) => {
        out.push(chunk);
        return true;
      }) as typeof process.stdout.write;
      try {
        inspectDiff({
          before: written[0] as string,
          after: written[1] as string,
        });
      } finally {
        process.stdout.write = original;
      }
      expect(out.join("")).toContain(`{ id, -${name} }`);
    });
  },
);

describe("a unit, a package and an outcome with an inherited name", () => {
  it("asks what a unit called constructor reaches", () => {
    expect(parseQuestion("constructor ->")).toEqual(
      parseQuestion("what does constructor reach"),
    );
  });

  it("finds no database behind a package called constructor", () => {
    expect(
      databasesDeclaredIn(dir, [
        { ecosystem: "npm", name: "constructor", where: "dependencies" },
      ]),
    ).toEqual([]);
  });

  it("gives line 0 for an outcome whose id is an alias", () => {
    fs.writeFileSync(
      path.join(dir, "aliased.intent.yaml"),
      [
        "kind: boundary",
        "name: &name constructor",
        "purpose: Make an order.",
        "audience: web-client",
        "source: author",
        "boundary:",
        "  semantics: function-call",
        '  package: "@acme/orders"',
        '  exportPath: ["Order"]',
        "transitions:",
        "  - id: *name",
        "    when: called with an order",
        "    returns:",
        "      type: string",
      ].join("\n"),
    );
    expect(intentOutcomes({ from: dir }).outcomes).toMatchObject([
      { outcomeId: "constructor", line: 0 },
    ]);
  });
});

describe("a function's own input called __proto__", () => {
  it("is drafted as an input the function takes", () => {
    const binding = functionCallBinding({
      transport: "in-process",
      recognition: "package-exports",
      package: "@acme/orders",
      exportPath: ["create"],
    });
    const unit = handler({ binding, reads: [[]] });
    unit.inputs = [
      {
        type: "parameter",
        name: "req",
        position: 0,
        role: "__proto__",
        shape: null,
      },
    ];
    const drafted = draftedReceives([unit], binding, () => []);
    expect(Object.keys(drafted ?? {})).toEqual(["__proto__"]);
  });
});

describe("sampling inputs for a guard on __proto__", () => {
  it("leaves Object.prototype alone", async () => {
    const project = createTestProject();
    project.createSourceFile(
      "/gen/handler.ts",
      `import { Router } from "express";
const router = Router();
router.post("/orders", (req, res) => {
  if (req.body.__proto__.sampledByTest) {
    res.status(400).json({ error: "refused" });
    return;
  }
  res.json({ ok: true });
});
export default router;
`,
    );
    const [summary] = (
      await createTypeScriptAdapter({
        project,
        frameworks: [expressFramework()],
        includeReachable: false,
      }).extractAll()
    ).filter((one) => one.kind === "handler");

    try {
      await corroborateSummary(summary as BehavioralSummary, project, {
        runs: 5,
      });
      expect("sampledByTest" in {}).toBe(false);
    } finally {
      Reflect.deleteProperty(Object.prototype, "sampledByTest");
    }
  });
});
