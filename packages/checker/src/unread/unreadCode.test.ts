import { describe, expect, it } from "vitest";

import { functionCallBinding } from "@suss/behavioral-ir";

import { HIGH_CONFIDENCE } from "../confidence.js";
import { lowForUnreadCode } from "./unreadCode.js";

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

const threwOn = (missing: "body" | "calls"): UnreadPart => ({
  kind: "functionThrew",
  directory: ".",
  files: ["src/orders.ts"],
  sides: [],
  name: "sendReceipt",
  line: 12,
  missing,
  message: "Debug Failure.",
});

const missingRoute = finding({
  kind: "restMethodOnUnknownPath",
  target: { service: "shop", routes: 3, nearby: [] },
});

const levels = (findings: readonly Finding[]) =>
  findings.map((one) => one.confidence?.level);

describe("lowForUnreadCode", () => {
  it("lowers a finding that says something is missing, with each skipped file as a reason", () => {
    const [low] = lowForUnreadCode(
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

    expect(lowForUnreadCode([finding({})], [shut])[0]?.confidence).toEqual({
      level: "low",
      reasons: [
        "suss didn't read src/orders.ts, because it couldn't be opened: permission denied, and what this finding says is missing could be in it",
      ],
    });
  });

  it("leaves a finding about two sides suss read as it was", () => {
    const disagreement = finding({ kind: "boundaryShapeMismatch" });

    expect(
      lowForUnreadCode([disagreement], [skipped("src/orders.ts")]),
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
          lowForUnreadCode(
            [missingRoute],
            [skipped("src/orders.ts", workspace)],
          ),
        ),
      ).toEqual([level]);
    },
  );

  it.each([
    ["a channel nobody sends to", "messageBusConsumerOrphan", "low"],
    ["a field nobody reads", "boundaryFieldUnused", "low"],
    ["a status nobody sends", "providerContractViolation", "low"],
    ["a route no service has", "restMethodOnUnknownPath", "high"],
    ["a queue nobody declares", "messageBusProducerOrphan", "high"],
    ["two sides suss read", "boundaryShapeMismatch", "high"],
  ] as const)(
    "gives a finding about %s (%s) %s confidence when suss threw on a function",
    (_about, kind, level) => {
      expect(
        levels(
          lowForUnreadCode(
            [finding({ kind })],
            [threwOn("body"), threwOn("calls")],
          ),
        ),
      ).toEqual([level]);
    },
  );

  it("gives the function as the reason", () => {
    const [low] = lowForUnreadCode(
      [finding({ kind: "messageBusConsumerOrphan" })],
      [threwOn("body")],
    );

    expect(low?.confidence?.reasons).toEqual([
      "suss didn't read what sendReceipt does at src/orders.ts:12, because suss threw an error on it: Debug Failure, and what this finding says is missing could be in it",
    ]);
  });

  it("doesn't change a finding for a part that isn't a skipped file", () => {
    const other: UnreadPart = {
      kind: "exportsUnread",
      directory: ".",
      files: ["src/index.ts"],
      sides: [],
    };

    expect(levels(lowForUnreadCode([finding({})], [other]))).toEqual(["high"]);
  });
});
