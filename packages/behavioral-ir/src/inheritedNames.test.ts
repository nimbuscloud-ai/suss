/**
 * Every object inherits members such as `constructor` and `toString`, so
 * a lookup of a name a record doesn't have can find one of those. These
 * tests use such names as the names suss reads out of source and JSON.
 */

import { describe, expect, it } from "vitest";

import { runtimeConfigBinding } from "@suss/ir-core";

import { deployedRefs } from "./deployment/deployedRefs.js";
import { deployedValues } from "./deployment/deployedValues.js";
import { compareSupplied } from "./receive/inputContract.js";
import { SharedValueReader } from "./sharedValues.js";

import type { BehavioralSummary } from "./index.js";

const INHERITED = ["constructor", "toString", "__proto__"];

const sent = (fields: Record<string, unknown>) => ({ kind: "object", fields });

describe.each(INHERITED)("an input field called %s", (name) => {
  const reads = { paths: [["data", name]], rootedAtPayload: true };

  it("is reported when the sender leaves it out", () => {
    expect(compareSupplied(reads, [sent({ data: sent({ id: "1" }) })])).toEqual(
      { compared: true, unsupplied: [["data", name]] },
    );
  });

  it("is supplied when the sender sets it", () => {
    const data = sent(Object.fromEntries([[name, "1"]]));
    expect(compareSupplied(reads, [sent({ data })])).toEqual({
      compared: true,
      unsupplied: [],
    });
  });
});

describe.each(INHERITED)("an environment variable called %s", (name) => {
  const unit = {
    deploymentTarget: "lambda" as const,
    instanceName: "Orders",
  };
  const base = {
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared" as const, level: "high" as const },
  };
  const runtime: BehavioralSummary = {
    ...base,
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 1, end: 5 },
      exportName: null,
    },
    identity: {
      name: "Orders",
      exportPath: null,
      boundaryBinding: runtimeConfigBinding({
        recognition: "cloudformation",
        ...unit,
      }),
      deployableUnit: unit,
    },
    metadata: {
      runtimeContract: {
        envVars: ["TABLE"],
        envVarValues: { TABLE: "orders" },
        envVarTargets: { TABLE: { kind: "ref", logicalId: "OrdersTable" } },
      },
      codeScope: { kind: "codeUri", path: "src/" },
    },
  };
  const handler: BehavioralSummary = {
    ...base,
    kind: "handler",
    location: {
      file: "src/orders.ts",
      range: { start: 1, end: 5 },
      exportName: "handler",
    },
    identity: {
      name: "handler",
      exportPath: ["handler"],
      boundaryBinding: null,
      deployableUnit: unit,
    },
  };
  const summaries = [runtime, handler];

  it("has no value and no resource when the deployment doesn't set it", () => {
    expect(deployedValues(summaries)(handler, "TABLE")).toHaveLength(1);
    expect(deployedValues(summaries)(handler, name)).toEqual([]);
    expect(deployedRefs(summaries)(handler, "TABLE")).toBe("OrdersTable");
    expect(deployedRefs(summaries)(handler, name)).toBeNull();
  });
});

describe("a key called __proto__ in a summary file", () => {
  it("is still there in each copy of a shared value", () => {
    const reader = new SharedValueReader();
    const shared = '{"fields":{"__proto__":{"kind":"string"},"id":1}}';
    reader.expand(JSON.parse(`{"args":{"$def":1,"$value":${shared}}}`));

    const copy = reader.expand(JSON.parse('{"args":{"$ref":1}}'));
    expect(JSON.stringify(copy)).toBe(`{"args":${shared}}`);
  });
});
