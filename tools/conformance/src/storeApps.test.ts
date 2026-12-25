import { describe, expect, it } from "vitest";

import {
  frameworkProblems,
  frameworkRowsFor,
  routesOutOfStep,
} from "./frameworkApps.js";
import { accessRows, endRows, withSent } from "./storeApps.js";

import type { FrameworkApp } from "./frameworkApps.js";
import type { SqlAccess } from "./sqlAccesses.js";
import type { UnitRun } from "./storeApps.js";

const WRITE: SqlAccess = {
  table: "Order",
  access: "write",
  columns: ["title"],
  filters: [],
  stays: true,
};

function run(accesses: readonly SqlAccess[], error?: string): UnitRun {
  return { unit: "create", accesses, channels: [], error: error ?? null };
}

describe("accessRows", () => {
  it("says how often a write is kept over the runs of a unit", () => {
    const undone = { ...WRITE, stays: false };
    const kept = (runs: readonly UnitRun[]) =>
      accessRows(runs).map((row) => row.kept);
    expect(kept([run([WRITE]), run([WRITE])])).toEqual(["always"]);
    expect(kept([run([WRITE]), run([])])).toEqual(["sometimes"]);
    expect(kept([run([WRITE]), run([undone])])).toEqual(["sometimes"]);
    expect(kept([run([undone])])).toEqual(["never"]);
  });

  it("puts the columns of every run in one row, and leaves kept out for a read", () => {
    const read: SqlAccess = { ...WRITE, access: "read", filters: ["id"] };
    expect(
      accessRows([
        run([WRITE, read]),
        run([{ ...WRITE, columns: ["slug"] }, read]),
      ]),
    ).toEqual([
      {
        kind: "access",
        unit: "create",
        table: "Order",
        access: "write",
        columns: ["slug", "title"],
        filters: [],
        kept: "always",
      },
      {
        kind: "access",
        unit: "create",
        table: "Order",
        access: "read",
        columns: ["title"],
        filters: ["id"],
      },
    ]);
  });
});

describe("endRows", () => {
  it("lists each way the unit ended once", () => {
    expect(
      endRows([run([]), run([], "OutOfStock"), run([], "OutOfStock")]),
    ).toEqual([
      { kind: "end", unit: "create", ends: ["raises OutOfStock", "returns"] },
    ]);
  });
});

describe("endRows for a unit that something else runs", () => {
  it("tells a run that was left out from one that returned", () => {
    expect(endRows([run([]), { ...run([]), skipped: true }])).toEqual([
      { kind: "end", unit: "create", ends: ["returns", "skipped"] },
    ]);
  });
});

describe("withSent", () => {
  it("says whether every run of the unit sends the job", () => {
    const send = { producer: "create", channel: "Remind" };
    const sending = { ...run([]), channels: ["Remind"] };
    const other = { ...run([]), unit: "remove" };
    expect(withSent([send], [sending, other])).toEqual([
      { ...send, sent: "always" },
    ]);
    expect(withSent([send], [sending, run([])])).toEqual([
      { ...send, sent: "sometimes" },
    ]);
  });
});

describe("a store app", () => {
  const app: FrameworkApp = {
    name: "orders",
    version: "8",
    dir: "/nowhere/orders",
    config: {
      protocol: "store",
      lang: "ruby",
      packs: [],
      install: "bundler",
      start: [],
      packages: [],
      versions: ["8"],
    },
    requests: [{ producer: "create" }],
    responses: {
      packages: {},
      routes: [],
      accesses: [
        {
          unit: "create",
          table: "Order",
          access: "write",
          columns: ["title"],
          filters: [],
          kept: "always",
        },
      ],
      ends: [{ unit: "create", ends: ["returns"] }],
    },
    bugs: [],
  };

  it("is compared by its accesses, ends and sends", () => {
    expect(frameworkRowsFor(app)).toEqual([
      "access",
      "end",
      "failure",
      "send",
      "finding",
    ]);
    expect(
      frameworkProblems(app, "access", accessRows([run([WRITE])])),
    ).toEqual([]);
    expect(frameworkProblems(app, "access", [])).toHaveLength(1);
    expect(
      frameworkProblems(app, "end", endRows([run([], "OutOfStock")])),
    ).toHaveLength(1);
  });

  it("compares how often a job runs for each class of error", () => {
    const failures = [
      { unit: "create", error: "Busy", runs: 3, outcome: "fails" as const },
    ];
    const failing = { ...app, responses: { ...app.responses, failures } };
    const once = { kind: "failure" as const, ...failures[0], runs: 1 };

    expect(
      frameworkProblems(failing, "failure", [{ ...once, runs: 3 }]),
    ).toEqual([]);
    expect(frameworkProblems(failing, "failure", [once])).toHaveLength(1);
    expect(frameworkProblems(failing, "failure", [])).toHaveLength(1);
  });

  it("reports a unit that is requested and wasn't recorded, and the other way round", () => {
    expect(routesOutOfStep(app)).toEqual([]);
    expect(
      routesOutOfStep({ ...app, requests: [{ producer: "remove" }] }),
    ).toEqual(["create", "remove"]);
  });
});
