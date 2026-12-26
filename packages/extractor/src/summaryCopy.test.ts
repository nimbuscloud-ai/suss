import { describe, expect, it } from "vitest";

import {
  disambiguateSummaryIds,
  linkCallsToSummaries,
  placeArgTargets,
  placeCalleeParameters,
  placeCalls,
  placePossibleCalls,
  placeReceiverClasses,
  placeReceivers,
  recordParameterGaps,
  writeOrdinals,
} from "@suss/behavioral-ir";

import { composeUnits } from "./composeUnits.js";
import { stampModules } from "./declaredModules.js";
import { markReturnsAsExitCode } from "./exitCode.js";
import { stampModuleImports } from "./moduleImports.js";
import { stampServedBeside } from "./servedBeside.js";
import { copyOfSummary } from "./summaryCopy.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

const FILE = "app/orders.py";
const SPAN = { start: 10, end: 90 };

function summary(): BehavioralSummary {
  const saved = {
    type: "invocation",
    callee: "save",
    args: [{ kind: "object", fields: { id: { kind: "number", value: 1 } } }],
    async: false,
  };
  const found = {
    type: "truthinessCheck",
    subject: { type: "input", inputRef: "order", path: ["id"] },
    negated: false,
  };
  return {
    kind: "handler",
    location: { file: FILE, range: { start: 1, end: 9 }, span: SPAN },
    identity: {
      id: "app/orders.py::create",
      name: "create",
      exportPath: ["create"],
      boundaryBinding: {
        transport: "http",
        semantics: { name: "rest", method: "POST", path: "/orders" },
        recognition: "flask",
      },
    },
    inputs: [
      {
        type: "parameter",
        name: "order",
        position: 0,
        role: "body",
        shape: null,
      },
    ],
    definitions: { Order: { type: "record", properties: {} } },
    transitions: [
      {
        id: "one",
        conditions: [found],
        effects: [saved],
        output: { type: "return", value: { type: "literal", value: 1 } },
        location: { start: 2, end: 4 },
        isDefault: false,
      },
      {
        id: "two",
        conditions: [found],
        effects: [saved],
        output: { type: "void" },
        location: { start: 5, end: 9 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    metadata: { process: { signals: ["TERM"] } },
  } as unknown as BehavioralSummary;
}

/** Freezes every object that both have, with all that's in it. */
function freezeShared(one: unknown, other: unknown): void {
  if (typeof one !== "object" || one === null) {
    return;
  }

  if (one === other) {
    Object.freeze(one);
  }
  for (const [key, value] of Object.entries(one)) {
    freezeShared(value, (other as Record<string, unknown> | undefined)?.[key]);
  }
}

/** The steps that an adapter runs on its summaries after it made the copies. */
function runLaterSteps(original: BehavioralSummary): BehavioralSummary[] {
  const target = { file: FILE, span: SPAN };
  placeCalls(original, new Map([["save", target]]));
  placeReceivers(original, new Map([["save", { own: true, made: ["Db"] }]]));
  placeArgTargets(original, new Map([["save", new Map([[0, target]])]]));
  placePossibleCalls(original, new Map([["save", [target]]]));
  placeCalleeParameters(original, [{ callee: "save", parameterIndex: 0 }]);
  placeReceiverClasses(
    original,
    new Map([["save", { file: FILE, name: "Order" }]]),
  );
  recordParameterGaps(
    new Map([["create", [{ callee: "save", parameterIndex: 0 }]]]),
    new Map([["create", [original]]]),
    new Set(),
  );
  const written = { file: FILE, name: "create", exportPath: ["create"] };
  const starts = [0, SPAN.start];
  writeOrdinals(
    [original],
    starts.map((start) => ({ ...written, start })),
  );
  disambiguateSummaryIds([original]);
  linkCallsToSummaries([original]);
  stampModules([original], [{ name: "app", root: "/app", public: [] }], "/");
  stampModuleImports([original], () => ["app/db.py"]);
  stampServedBeside([original], "flask", []);
  markReturnsAsExitCode([original], new Set([`/${FILE}:10-90`]), "/");
  return composeUnits([original]);
}

describe("copyOfSummary", () => {
  it("has the same text, with the fields in the same order", () => {
    const original = summary();
    expect(JSON.stringify(copyOfSummary(original))).toBe(
      JSON.stringify(original),
    );
  });

  it("stays as it was when the later steps change the original, and none of them writes into what the two share", () => {
    const original = summary();
    const copy = copyOfSummary(original);
    freezeShared(copy, original);
    const [composed] = runLaterSteps(original);
    expect(copy).toEqual(summary());
    expect(original.gaps).toHaveLength(1);
    expect(original.location).toMatchObject({ module: "app", ordinal: 2 });
    expect(original.metadata).toHaveProperty("process.exitCodeFrom");
    for (const { effects } of composed?.transitions ?? []) {
      expect(effects[0]).toMatchObject({
        summary: original.identity.id,
        receiverClass: { name: "Order" },
      });
    }
  });

  it("keeps an effect that two transitions have as one object", () => {
    const { transitions } = copyOfSummary(summary());
    expect(transitions[0]?.effects[0]).toBe(transitions[1]?.effects[0]);
  });

  it("shares the type definitions, and gives a summary with none no field for them", () => {
    const original = summary();
    expect(copyOfSummary(original).definitions).toBe(original.definitions);
    const { definitions: _, ...without } = original;
    expect("definitions" in copyOfSummary(without)).toBe(false);
  });
});
