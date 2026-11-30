import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/behavioral-ir";

import { handlersServing } from "./operationMatch.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

function rest(
  kind: "handler" | "library",
  method: string,
  path: string,
  file: string,
): BehavioralSummary {
  return {
    kind,
    location: { file, range: { start: 1, end: 5 }, exportName: null },
    identity: {
      name: `${method} ${path}`,
      exportPath: null,
      boundaryBinding: restBinding({
        transport: "http",
        recognition: kind === "handler" ? "express" : "openapi",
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

const operation = (method: string, path: string) =>
  rest("library", method, path, "openapi.yaml");
const handler = (method: string, path: string) =>
  rest("handler", method, path, "src/server.ts");

function servedNames(
  stubs: BehavioralSummary[],
  handlers: BehavioralSummary[],
): Record<string, string[]> {
  const served = handlersServing(stubs, handlers);
  return Object.fromEntries(
    [...served].map(([stub, by]) => [
      stub.identity.name,
      by.map((one) => one.identity.name),
    ]),
  );
}

describe("handlers below a base the deployment sets", () => {
  it("serve the operation the document declares at the path after the base", () => {
    expect(
      servedNames(
        [operation("GET", "/api/repos/{repo_id}")],
        [handler("GET", "{RootPath}/api/repos/:repo_id")],
      ),
    ).toEqual({
      "GET /api/repos/{repo_id}": ["GET {RootPath}/api/repos/:repo_id"],
    });
  });

  it("compare parameter names from the first segment after the base", () => {
    // The code serves PATCH only below the operation's path, so the
    // parameter names decide, and `RootPath` would disagree with `id`.
    expect(
      servedNames(
        [
          operation("GET", "/relations/{id}"),
          operation("PATCH", "/relations/{id}"),
        ],
        [
          handler("GET", "{RootPath}/relations/:id"),
          handler("PATCH", "{RootPath}/relations/:id/:field"),
        ],
      ),
    ).toEqual({
      "GET /relations/{id}": ["GET {RootPath}/relations/:id"],
      "PATCH /relations/{id}": [],
    });
  });

  it("still leave out a route for another resource below the base", () => {
    expect(
      servedNames(
        [
          operation("GET", "/relations/{id}"),
          operation("PATCH", "/relations/{id}"),
        ],
        [
          handler("GET", "{RootPath}/relations/:collection"),
          handler("PATCH", "{RootPath}/relations/:collection/:field"),
        ],
      ),
    ).toEqual({ "GET /relations/{id}": [], "PATCH /relations/{id}": [] });
  });
});
