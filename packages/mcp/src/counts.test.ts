import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { restBinding } from "@suss/behavioral-ir";
import { runCli } from "@suss/cli";

import { wholeProject } from "./tools.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";

/** A path that sends this status, or one suss could not read when it is null. */
function sends(id: string, status: number | null): Transition {
  return {
    id,
    conditions: [],
    output: {
      type: "response",
      statusCode:
        status === null
          ? { type: "unresolved", sourceText: "pick_status()" }
          : { type: "literal", value: status },
      body: null,
      headers: {},
    },
    effects: [],
    location: { start: 3, end: 3 },
    isDefault: status === 200,
  };
}

function summary(
  kind: "handler" | "client",
  file: string,
  name: string,
  routePath: string,
  transitions: Transition[],
  gaps: BehavioralSummary["gaps"] = [],
): BehavioralSummary {
  return {
    kind,
    location: { file, range: { start: 1, end: 9 }, exportName: name },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: kind === "handler" ? "express" : "fetch",
        method: "GET",
        path: routePath,
      }),
    },
    inputs: [],
    transitions,
    gaps,
    confidence: { source: "inferred_static", level: "high" },
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Two routes and their callers: one caller suss read in part, so its
 * unhandled status is low confidence, a status suss could not read, and
 * one unhandled status at high confidence.
 */
function summariesFolder(): string {
  const dir = makeTempDir("suss-counts-");
  const parcels = summary(
    "handler",
    "src/parcels.ts",
    "getParcel",
    "/parcels/:id",
    [
      sends("getParcel:200", 200),
      sends("getParcel:404", 404),
      sends("getParcel:dyn", null),
    ],
  );
  const depots = summary("handler", "src/depots.ts", "listDepots", "/depots", [
    sends("listDepots:200", 200),
    sends("listDepots:409", 409),
  ]);
  const loadParcel = summary(
    "client",
    "web/parcel.ts",
    "loadParcel",
    "/parcels/:id",
    [
      {
        ...sends("loadParcel:ok", null),
        output: { type: "return", value: null },
        isDefault: true,
      },
    ],
    [
      {
        type: "unreadOutcome",
        conditions: [],
        consequence: "unknown",
        description: "One return in loadParcel matches nothing its pack reads",
      },
    ],
  );
  const loadDepots = summary(
    "client",
    "web/depots.ts",
    "loadDepots",
    "/depots",
    [
      {
        ...sends("loadDepots:ok", null),
        output: { type: "return", value: null },
        isDefault: true,
      },
    ],
  );
  fs.writeFileSync(
    path.join(dir, "api.json"),
    JSON.stringify([parcels, depots]),
  );
  fs.writeFileSync(
    path.join(dir, "web.json"),
    JSON.stringify([loadParcel, loadDepots]),
  );
  return dir;
}

async function quietly(args: string[]): Promise<number> {
  const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  try {
    return await runCli(args);
  } finally {
    out.mockRestore();
    err.mockRestore();
  }
}

describe("the finding counts", () => {
  it("are the same in check --json, check's text, map --json and suss_check", async () => {
    const dir = summariesFolder();
    const work = makeTempDir("suss-counts-out-");
    const jsonFile = path.join(work, "check.json");
    const textFile = path.join(work, "check.txt");
    const mapFile = path.join(work, "map.json");

    await quietly(["check", "--dir", dir, "--json", "-o", jsonFile]);
    await quietly(["check", "--dir", dir, "-o", textFile]);
    await quietly(["map", "--dir", dir, "--json", "-o", mapFile]);
    const mcp = wholeProject({ root: dir, summaryDir: dir }, {}) as {
      counts: unknown;
      compared: unknown;
    };

    const checked = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
    const mapped = JSON.parse(fs.readFileSync(mapFile, "utf8"));
    const text = fs.readFileSync(textFile, "utf8");

    const counts = checked.counts.findings;
    expect(counts.low).toBeGreaterThan(0);
    expect(counts.total).toBe(checked.findings.length);
    expect(mapped.check.counts).toEqual(counts);
    expect(mcp.counts).toEqual(counts);

    const severity = (name: string) => {
      const { total, low } = counts[name];
      return low > 0
        ? `${total} ${name} (${low} low confidence)`
        : `${total} ${name}`;
    };
    expect(text).toContain(
      `${counts.total} findings: ${severity("error")}, ${severity("warning")}, ${severity("info")}`,
    );

    const compared = checked.counts.compared;
    expect(mapped.check.compared).toEqual(compared);
    expect(mcp.compared).toEqual(compared);
    expect(compared.total).toBe(compared.compared);
    expect(text).toContain(`Compared ${compared.compared} boundaries.`);
  });
});

describe("the groups suss_check returns", () => {
  type Groups = Array<{
    count: number;
    confidence: string;
    description?: string;
    cause?: string;
    causeKey?: string;
    at: Array<{ boundary: string; description?: string; reasons?: string[] }>;
  }>;

  const groupsOf = (
    dir: string,
    filter: Parameters<typeof wholeProject>[1] = {},
  ) =>
    (
      wholeProject({ root: dir, summaryDir: dir }, filter) as {
        groups: Groups;
      }
    ).groups;

  /** Routes behind one middleware that sends 403, each with a caller that handles no failure. */
  function routesBehindOneFilter(): string {
    const dir = makeTempDir("suss-groups-");
    const names = ["parcels", "depots"];
    const from = { file: "src/auth.ts", name: "requireLogin" };
    const routes = names.map((name) =>
      summary("handler", `src/${name}.ts`, `list_${name}`, `/${name}`, [
        sends(`list_${name}:200`, 200),
        {
          ...sends("requireLogin:403", 403),
          metadata: { wrappers: { from } },
        },
      ]),
    );
    const callers = names.map((name) =>
      summary("client", `web/${name}.ts`, `load_${name}`, `/${name}`, [
        {
          ...sends(`load_${name}:ok`, null),
          output: { type: "return", value: null },
          isDefault: true,
        },
      ]),
    );
    fs.writeFileSync(path.join(dir, "api.json"), JSON.stringify(routes));
    fs.writeFileSync(path.join(dir, "web.json"), JSON.stringify(callers));
    return dir;
  }

  it("say one cause once, with every boundary it reaches", () => {
    const shared = groupsOf(routesBehindOneFilter()).filter(
      (group) => group.cause !== undefined,
    );

    expect(shared).toEqual([
      expect.objectContaining({
        count: 2,
        confidence: "high",
        description:
          "Provider produces status 403 but no consumer branch handles it",
        cause: "comes from requireLogin (src/auth.ts:3)",
        at: [
          expect.objectContaining({ boundary: "GET /parcels" }),
          expect.objectContaining({ boundary: "GET /depots" }),
        ],
      }),
    ]);
    expect(shared[0]?.causeKey).toContain("requireLogin");
  });

  it("give the reasons a low-confidence finding has, and drop it when asked for high", () => {
    const dir = summariesFolder();
    const low = groupsOf(dir).filter((group) => group.confidence === "low");

    expect(low.length).toBeGreaterThan(0);
    for (const group of low) {
      expect(group.at[0]?.reasons?.length).toBeGreaterThan(0);
    }
    expect(
      groupsOf(dir, { confidence: "high" }).map((group) => group.confidence),
    ).not.toContain("low");
  });
});
