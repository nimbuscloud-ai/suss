import { describe, expect, it } from "vitest";

import { renderEditReport, renderRule } from "../scripts/report.mjs";

import type { SinceFinding } from "../scripts/types.js";

function since(path: string, overrides: Partial<SinceFinding>): SinceFinding {
  const location = {
    file: "src/parcels.py",
    range: { start: 4, end: 9 },
    exportName: null,
  };
  return {
    kind: "providerContractViolation",
    boundary: {
      transport: "http",
      recognition: "fastapi",
      semantics: { name: "rest", method: "GET", path },
    },
    provider: { summary: `src/parcels.py::${path}`, location },
    consumer: { summary: "openapi:spec.yaml::op", location },
    description: `Handler returns a body on status 200 that does not match the declared schema: courier at ${path}`,
    severity: "error",
    identity: path,
    boundaryKey: `GET ${path}`,
    atChangedBoundary: true,
    ...overrides,
  } as SinceFinding;
}

describe("renderEditReport", () => {
  const group = {
    key: "shape spec.yaml null-where-optional",
    size: 2,
    cause:
      "the code may return null at properties the declared schema marks optional and never null",
    rule: {
      kind: "providerContractViolation" as const,
      cause: "shape spec.yaml null-where-optional",
    },
    ruleAccepts: "group" as const,
  };

  it("lists the findings one cause explains once, with the rule that accepts all of them", () => {
    const report = renderEditReport(
      {
        covers: 1,
        changed: [],
        blocking: [since("/parcels", { group }), since("/depots", { group })],
        resolved: [],
        notes: [],
      },
      "this edit",
    );

    expect(report).toContain(
      "[ERROR] providerContractViolation at 2 boundaries",
    );
    expect(report).toContain(`  cause: ${group.cause}`);
    expect(report).toContain(
      '      cause: "shape spec.yaml null-where-optional"',
    );
    expect(report.match(/\[ERROR\]/g)).toHaveLength(1);
  });

  it("says why a finding is low confidence", () => {
    const report = renderEditReport(
      {
        covers: 1,
        changed: [],
        blocking: [
          since("/parcels", {
            confidence: {
              level: "low",
              reasons: ["part of the handler could not be read"],
            },
          }),
        ],
        resolved: [],
        notes: [],
      },
      "this edit",
    );

    expect(report).toContain("(1 low confidence)");
    expect(report).toContain(
      "  confidence: low, because part of the handler could not be read",
    );
    expect(report).toContain('call suss_feedback with kind "wrong-finding"');
  });
});

describe("renderRule", () => {
  it("keys a rule on a transition", () => {
    expect(
      renderRule({
        kind: "boundaryFieldUnknown",
        boundary: "postgresql:orders",
        consumer: { transitionId: "post:response:201:1402b5d" },
      }),
    ).toEqual([
      "- kind: boundaryFieldUnknown",
      '  boundary: "postgresql:orders"',
      '  consumer: { transitionId: "post:response:201:1402b5d" }',
      "  reason: <why this is intended>",
    ]);
  });

  it("keys a rule on a field when the finding has no transition", () => {
    expect(
      renderRule({
        kind: "boundaryShapeMismatch",
        boundary: "postgresql:attachments",
        consumer: { field: "blobId" },
      }),
    ).toEqual([
      "- kind: boundaryShapeMismatch",
      '  boundary: "postgresql:attachments"',
      '  consumer: { field: "blobId" }',
      "  reason: <why this is intended>",
    ]);
  });
});
