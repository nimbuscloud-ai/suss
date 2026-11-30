import { describe, expect, it } from "vitest";

import { copyProblems } from "./compare.js";
import { expectedRows } from "./expectations.js";

import type { AppFiles, KnownBug, KnownDifference } from "./expectations.js";
import type { ConformanceRow, RouteRow } from "./rows.js";

const ROUTE: RouteRow = {
  kind: "route",
  method: "POST",
  path: "/widgets",
  statuses: [201, 400],
  bodyRequired: [],
  requestRead: { body: ["size"] },
  responds: { "201": ["id"], "400": ["error"] },
};

function app(
  expect: ConformanceRow[],
  known: KnownDifference[] = [],
  bugs: KnownBug[] = [],
): AppFiles {
  return { name: "widgets", dir: "/nowhere/widgets", expect, known, bugs };
}

describe("expectedRows", () => {
  it("adds and removes values in a list column and in a list per status", () => {
    const { rows, idle } = expectedRows(
      [ROUTE],
      [
        {
          language: "python",
          row: { kind: "route", method: "POST" },
          adds: { statuses: [422], responds: { "422": ["detail"] } },
          removes: { responds: { "400": ["error"] } },
        },
      ],
    );

    expect(idle).toEqual([]);
    expect(rows).toEqual([
      {
        ...ROUTE,
        statuses: [201, 400, 422],
        responds: { "201": ["id"], "422": ["detail"] },
      },
    ]);
  });

  it("takes a row out, puts one in, and replaces a column", () => {
    const env: ConformanceRow = {
      kind: "env",
      name: "WIDGET_URL",
      read: "required",
    };
    const ask: ConformanceRow = {
      kind: "ask",
      question: "what calls POST /widgets",
      units: 2,
      kinds: ["client"],
    };
    const { rows } = expectedRows(
      [env, ask],
      [
        {
          language: "ruby",
          row: { kind: "env", name: "WIDGET_URL" },
          missing: true,
        },
        { language: "ruby", row: { kind: "ask" }, instead: { units: 1 } },
        {
          language: "ruby",
          extra: { kind: "env", name: "WIDGET_KEY", read: "defaulted" },
        },
      ],
    );

    expect(rows).toEqual([
      { ...ask, units: 1 },
      { kind: "env", name: "WIDGET_KEY", read: "defaulted" },
    ]);
  });

  it("lets a bug take away what the framework adds", () => {
    const { rows, idle } = expectedRows(
      [ROUTE],
      [
        {
          language: "python",
          row: { kind: "route" },
          adds: { bodyRequired: ["size"] },
        },
        {
          language: "python",
          row: { kind: "route" },
          removes: { bodyRequired: ["size"] },
        },
      ],
    );

    expect(idle).toEqual([]);
    expect(rows).toEqual([ROUTE]);
  });

  it("reports an entry whose row is not there or already reads that way", () => {
    const missingRow = {
      language: "go" as const,
      row: { kind: "route" as const, method: "DELETE" },
      adds: { statuses: [500] },
    };
    const alreadyThere = {
      language: "go" as const,
      row: { kind: "route" as const },
      adds: { statuses: [400] },
    };

    expect(expectedRows([ROUTE], [missingRow, alreadyThere]).idle).toEqual([
      missingRow,
      alreadyThere,
    ]);
  });
});

describe("copyProblems", () => {
  it("says which column differs, with both values", () => {
    const problems = copyProblems(app([ROUTE]), "typescript", "route", [
      { ...ROUTE, statuses: [201, 409] },
    ]);

    expect(problems).toEqual([
      "differs  route POST /widgets: statuses is [ 201, 409 ], expected [ 201, 400 ]",
    ]);
  });

  it("lists a missing row and an extra one", () => {
    const other: RouteRow = { ...ROUTE, method: "GET", path: "/widgets/{}" };

    expect(copyProblems(app([ROUTE]), "typescript", "route", [other])).toEqual([
      'missing  route POST /widgets: { "bodyRequired": [], "method": "POST", "path": "/widgets", "requestRead": { "body": [ "size" ] }, "responds": { "201": [ "id" ], "400": [ "error" ] }, "statuses": [ 201, 400 ] }',
      'extra    route GET /widgets/{}: { "bodyRequired": [], "method": "GET", "path": "/widgets/{}", "requestRead": { "body": [ "size" ] }, "responds": { "201": [ "id" ], "400": [ "error" ] }, "statuses": [ 201, 400 ] }',
    ]);
  });

  it("says to take out a bug the copy no longer shows", () => {
    const bug: KnownBug = {
      language: "ruby",
      row: { kind: "route" },
      removes: { requestRead: { body: ["size"] } },
      bug: "The size read is lost.",
    };

    expect(
      copyProblems(app([ROUTE], [], [bug]), "ruby", "route", [ROUTE]),
    ).toEqual([
      'differs  route POST /widgets: requestRead is { "body": [ "size" ] }, expected {}',
      "bugs.json lists this bug, and the copy now reads as if it were fixed: The size read is lost. Take the entry out.",
    ]);
  });

  it("says to check a framework difference the copy no longer shows", () => {
    const known: KnownDifference = {
      language: "python",
      row: { kind: "route" },
      adds: { statuses: [422] },
      reason: "The framework checks the body first.",
      source: "https://example.com/validation",
    };

    expect(
      copyProblems(app([ROUTE], [known]), "python", "route", [ROUTE]),
    ).toEqual([
      "differs  route POST /widgets: statuses is [ 201, 400 ], expected [ 201, 400, 422 ]",
      "known.json says the framework does this, and the copy now reads as if it did not: The framework checks the body first. Check the copy against https://example.com/validation.",
    ]);
  });

  it("leaves out the entries for other languages and other kinds of row", () => {
    const known: KnownDifference = {
      language: "python",
      row: { kind: "route" },
      adds: { statuses: [422] },
      reason: "The framework checks the body first.",
      source: "https://example.com/validation",
    };

    expect(
      copyProblems(app([ROUTE], [known]), "ruby", "route", [ROUTE]),
    ).toEqual([]);
    expect(
      copyProblems(app([ROUTE], [known]), "python", "env", [ROUTE]),
    ).toEqual([]);
  });
});
