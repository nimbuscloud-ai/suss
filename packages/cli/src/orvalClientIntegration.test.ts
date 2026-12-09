/**
 * The clients orval generates, run through the built binary with the
 * axios and fetch packs. orval writes calls to the library itself, or to
 * the project's own mutator around it, so no pack of its own reads them.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { readSummaryFile } from "@suss/behavioral-ir/files";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const BIN = path.resolve(__dirname, "../dist/bin.js");
const FIXTURE = path.resolve(__dirname, "../../../fixtures/orval");

let summaries: BehavioralSummary[];

beforeAll(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-orval-"));
  try {
    const output = path.join(dir, "summaries.json");
    const extract = spawnSync(
      process.execPath,
      [
        BIN,
        "extract",
        "--dir",
        FIXTURE,
        "-f",
        "axios",
        "-f",
        "fetch",
        "--no-cache",
        "-o",
        output,
      ],
      { encoding: "utf8", timeout: 120_000 },
    );
    expect(extract.status, extract.stderr).toBe(0);
    summaries = readSummaryFile(output);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function requestsByName(): Record<string, string> {
  const found: Record<string, string> = {};
  for (const summary of summaries) {
    const semantics = summary.identity.boundaryBinding?.semantics;
    if (semantics?.name !== "rest") {
      continue;
    }
    found[summary.identity.name] =
      `${semantics.method ?? "<none>"} ${semantics.path ?? "<none>"}`;
  }
  return found;
}

describe("a project whose requests go through a client orval generated", () => {
  it("reads the axios client and the mutator around an axios instance", () => {
    expect(requestsByName()).toMatchObject({
      listQueens: "GET /apiary/queens",
      retireQueen: "DELETE /apiary/queens/{queenId}",
      listSwarms: "GET /api/apiary/swarms",
      captureSwarm: "POST /api/apiary/swarms/{swarmId}/capture",
    });
  });

  it("reads the fetch client's URL function when it builds one path", () => {
    expect(requestsByName().inspectHive).toBe(
      "POST /apiary/hives/{hiveId}/inspection",
    );
  });

  it("leaves a URL function that adds a query string only when there is one with no path, rather than guess", () => {
    expect(requestsByName().listHives).toBe("GET <none>");
  });
});
