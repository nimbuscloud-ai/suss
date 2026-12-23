import { describe, expect, it } from "vitest";

import { functionCallBinding } from "@suss/behavioral-ir";

import { HIGH_CONFIDENCE } from "../confidence.js";
import { lowForSkippedFiles } from "./skippedFiles.js";

import type { Finding, UnreadPart } from "@suss/behavioral-ir";

const side = {
  summary: "web/panel.ts::load",
  location: {
    file: "web/panel.ts",
    range: { start: 1, end: 9 },
    exportName: "load",
  },
};

function finding(overrides: Partial<Finding>): Finding {
  return {
    kind: "messageBusProducerOrphan",
    boundary: functionCallBinding({ transport: "in-process", recognition: "" }),
    provider: side,
    consumer: side,
    description: "Nothing receives this message.",
    severity: "error",
    confidence: HIGH_CONFIDENCE,
    ...overrides,
  };
}

function skipped(file: string, workspace?: string): UnreadPart {
  return {
    kind: "fileSkipped",
    directory: ".",
    files: [file],
    sides: [],
    cause: "threw",
    message: "cannot read this",
    ...(workspace === undefined ? {} : { workspace }),
  };
}

const missingRoute = finding({
  kind: "restMethodOnUnknownPath",
  target: { service: "shop", routes: 3, nearby: [] },
});

const levels = (findings: readonly Finding[]) =>
  findings.map((one) => one.confidence?.level);

describe("lowForSkippedFiles", () => {
  it("lowers a finding that says something is missing, with each skipped file as a reason", () => {
    const [low] = lowForSkippedFiles(
      [finding({})],
      [skipped("src/orders.ts"), skipped("src/refunds.ts")],
    );

    expect(low?.severity).toBe("error");
    expect(low?.confidence).toEqual({
      level: "low",
      reasons: [
        "suss didn't read src/orders.ts, because suss threw an error on it: cannot read this, and what this finding says is missing could be in it",
        "suss didn't read src/refunds.ts, because suss threw an error on it: cannot read this, and what this finding says is missing could be in it",
      ],
    });
  });

  it("gives the system's reason for a file suss couldn't open", () => {
    const shut: UnreadPart = {
      kind: "fileSkipped",
      directory: ".",
      files: ["src/orders.ts"],
      sides: [],
      cause: "notOpened",
      message: "permission denied",
    };

    expect(lowForSkippedFiles([finding({})], [shut])[0]?.confidence).toEqual({
      level: "low",
      reasons: [
        "suss didn't read src/orders.ts, because it couldn't be opened: permission denied, and what this finding says is missing could be in it",
      ],
    });
  });

  it("leaves a finding about two sides suss read as it was", () => {
    const disagreement = finding({ kind: "boundaryShapeMismatch" });

    expect(
      lowForSkippedFiles([disagreement], [skipped("src/orders.ts")]),
    ).toEqual([disagreement]);
  });

  it.each([
    ["the service the call goes to", "shop", "low"],
    ["a service it doesn't say", undefined, "low"],
    ["another service", "billing", "high"],
  ])(
    "reads a missing route beside a file skipped in %s as %s confidence",
    (_where, workspace, level) => {
      expect(
        levels(
          lowForSkippedFiles(
            [missingRoute],
            [skipped("src/orders.ts", workspace)],
          ),
        ),
      ).toEqual([level]);
    },
  );

  it("doesn't change a finding for a part that isn't a skipped file", () => {
    const other: UnreadPart = {
      kind: "exportsUnread",
      directory: ".",
      files: ["src/index.ts"],
      sides: [],
    };

    expect(levels(lowForSkippedFiles([finding({})], [other]))).toEqual([
      "high",
    ]);
  });
});
