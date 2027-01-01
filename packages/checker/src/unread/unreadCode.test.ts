import { describe, expect, it } from "vitest";

import {
  functionCallBinding,
  restBinding,
  storageBinding,
} from "@suss/behavioral-ir";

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

  it("lowers only findings that say something doesn't exist when a pack needs config", () => {
    const unconfiguredEffects: UnreadPart = {
      kind: "packNeedsConfig",
      directory: ".",
      sides: [{ semantics: "storage", role: "consumer" }],
      pack: "activerecord",
      option: "storageSystem",
      example: '{"storageSystem":"postgresql"}',
    };
    const unconfiguredStorageProvider: UnreadPart = {
      ...unconfiguredEffects,
      sides: [{ semantics: "storage", role: "provider" }],
    };
    const unconfiguredUnknownSides: UnreadPart = {
      ...unconfiguredEffects,
      sides: [],
    };
    const rest = restBinding({
      transport: "http",
      method: "DELETE",
      path: "/accounts/{id}",
      recognition: "rails",
    });
    const storage = storageBinding({
      storageSystem: "postgresql",
      scope: "public",
      container: "accounts",
      recognition: "activerecord",
    });

    const missingHandlerStatus = finding({
      kind: "providerContractViolation",
      boundary: rest,
      description: "rewritten missing-status text",
    });
    const undeclaredHandlerStatus = finding({
      kind: "providerContractViolation",
      boundary: rest,
      description: "rewritten undeclared-status text",
      missing: "nothing",
    });
    const mismatchedHandlerBody = finding({
      kind: "providerContractViolation",
      boundary: rest,
      description: "rewritten body-mismatch text",
      missing: "nothing",
    });
    const deadBranch = finding({
      kind: "deadConsumerBranch",
      boundary: rest,
      description: "Consumer expects status 404 but provider never produces it",
    });
    const unhandledStatus = finding({
      kind: "unhandledProviderCase",
      boundary: rest,
      description:
        "Provider produces status 503 (5xx) but no consumer branch handles it",
    });
    const undeclaredConsumerStatus = finding({
      kind: "consumerContractViolation",
      boundary: rest,
      description: "rewritten undeclared-consumer-status text",
      missing: "nothing",
    });
    const unhandledContractStatus = finding({
      kind: "consumerContractViolation",
      boundary: rest,
      description:
        "Contract declares response 404 but consumer does not handle it",
    });
    const unusedColumn = finding({
      kind: "boundaryFieldUnused",
      boundary: storage,
      description:
        'accounts declares "legacy_token". The queries here don\'t read it, and there is no code that writes to it.',
    });
    const unknownColumn = finding({
      kind: "boundaryFieldUnknown",
      boundary: storage,
      description: "rewritten unknown-column text",
      missing: "nothing",
    });
    const unusedProp = finding({
      kind: "boundaryFieldUnused",
      description: 'Panel passes prop "extra" to Row, which never reads it.',
    });
    const unusedEnv = finding({
      kind: "boundaryFieldUnused",
      boundary: {
        transport: "configuration",
        recognition: "cloudformation",
        semantics: {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: "Api",
        },
      },
      description:
        "Api declares environment variable DB_POOL but its codeScope has no code that reads process.env.DB_POOL.",
    });
    const storageSelector = finding({
      kind: "boundarySelectorMismatch",
      boundary: storage,
    });
    const restUnimplemented = finding({
      kind: "contractOperationUnimplemented",
      boundary: rest,
    });
    const inertKind = finding({
      kind: "boundaryShapeMismatch",
      boundary: storage,
    });

    const judged = lowForUnreadCode(
      [
        missingHandlerStatus,
        undeclaredHandlerStatus,
        mismatchedHandlerBody,
        deadBranch,
        unhandledStatus,
        undeclaredConsumerStatus,
        unhandledContractStatus,
        unusedColumn,
        unknownColumn,
        unusedProp,
        unusedEnv,
        storageSelector,
        restUnimplemented,
        inertKind,
      ],
      [unconfiguredEffects],
    );
    expect(levels(judged)).toEqual([
      "low",
      "high",
      "high",
      "low",
      "high",
      "high",
      "high",
      "low",
      "high",
      "high",
      "low",
      "high",
      "high",
      "high",
    ]);
    expect(judged[0]?.confidence?.reasons).toEqual([
      "suss didn't read what the activerecord pack would read in the project root, because its storageSystem option isn't set, and what this finding says is missing could be in it",
    ]);

    expect(
      levels(
        lowForUnreadCode([storageSelector], [unconfiguredStorageProvider]),
      ),
    ).toEqual(["low"]);
    expect(
      levels(lowForUnreadCode([restUnimplemented], [unconfiguredUnknownSides])),
    ).toEqual(["low"]);
  });
});
