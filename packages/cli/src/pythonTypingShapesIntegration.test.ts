/**
 * A FastAPI service whose response models type their fields with enums,
 * `Literal`, `TypedDict`, tuples, `NewType` and a union over a generic,
 * checked against an OpenAPI document that describes each route. A field
 * whose values the document lists matches, and one the code can send
 * outside what the document says is reported.
 */

import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { fixtureCopier } from "./__fixtures__/missingRoute.js";
import { quietly } from "./__fixtures__/quietly.js";

import type { Finding } from "@suss/behavioral-ir";

const copyOf = fixtureCopier("suss-typing-shapes-");

const MISMATCH =
  "Handler returns a body on status 200 that does not match the declared schema: ";
const NOT_COMPARED =
  "Handler returns a body on status 200 that could not be compared with the declared schema";

let findings: Finding[] = [];

beforeAll(async () => {
  const app = copyOf("python-typing-shapes", "parcels");
  const before = process.cwd();
  process.chdir(app);
  try {
    expect(await quietly(["extract", "--out-dir", "summaries"])).toBe(0);
    await quietly([
      "check",
      "--dir",
      "summaries",
      "--json",
      "--fail-on",
      "none",
      "-o",
      "check.json",
    ]);
  } finally {
    process.chdir(before);
  }
  const report = JSON.parse(
    fs.readFileSync(path.join(app, "check.json"), "utf-8"),
  ) as { findings: Finding[] };
  findings = report.findings;
}, 180_000);

/** What the check says about one route's body and how sure it is: where it differs, that it could not be compared, or nothing. */
function bodyFindings(route: string): string[] {
  return findings
    .filter(
      (finding) =>
        finding.provider.summary === `parcels/main.py::${route}` &&
        (finding.description.startsWith(MISMATCH) ||
          finding.description.startsWith(NOT_COMPARED)),
    )
    .map(
      (finding) =>
        `${finding.description.replace(MISMATCH, "")} (${finding.confidence?.level})`,
    );
}

describe("an enum field checked against the values a document lists", () => {
  it.each([
    ["a StrEnum", "read_parcel"],
    ["an enum over a project base", "read_stage"],
    ["a str mixin over Enum", "read_kind"],
    ["an IntEnum", "read_priority"],
    ["a StrEnum of auto() members", "read_speed"],
  ])("matches for %s", (_written, route) => {
    expect(bodyFindings(route)).toEqual([]);
  });

  it("reports a member value the document does not list", () => {
    expect(bodyFindings("read_lost_parcel")).toEqual([
      'status: the code may return "sent", and the declared schema says "waiting" or "lost" (high)',
    ]);
  });

  it("matches a document string when a member's value does not settle, and a document integer for a Flag", () => {
    expect(bodyFindings("read_delivery")).toEqual([]);
    expect(bodyFindings("read_access")).toEqual([]);
  });

  it("still reports a project class called Enum, which is not an enum", () => {
    expect(bodyFindings("read_shade")).toEqual([
      'shade: the code returns an object, and the declared schema says "light" (high)',
    ]);
  });
});

describe("Literal, TypedDict, tuple, NewType and union fields", () => {
  it("matches a Literal, an enum member in one, and an Optional one", () => {
    expect(bodyFindings("read_literal_status")).toEqual([]);
    expect(bodyFindings("read_sent_parcel")).toEqual([]);
    expect(bodyFindings("read_maybe_status")).toEqual([]);
  });

  it("reports a key the document requires and the TypedDict lets the body leave out", () => {
    expect(bodyFindings("read_summary")).toEqual([
      "id: the code may leave it out, and the declared schema requires an integer (high)",
    ]);
    expect(bodyFindings("read_note")).toEqual([
      "note: the code may leave it out, and the declared schema requires a string (high)",
    ]);
  });

  it("reports a tuple that sends a string where the document lists integers", () => {
    expect(bodyFindings("read_pair")).toEqual([
      "pair[]: the code may return a string, and the declared schema says an integer (high)",
    ]);
  });

  it("compares a NewType and a union over a generic, and both match", () => {
    expect(bodyFindings("read_owner")).toEqual([]);
    expect(bodyFindings("read_tags")).toEqual([]);
  });
});
