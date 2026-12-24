/**
 * Pairing an invoke against the unit it reaches, including the case
 * neither side can settle alone: the code names an env var and only
 * the template says which function that variable points at.
 */

import { describe, expect, it } from "vitest";

import {
  graphqlResolverBinding,
  messageBusBinding,
  restBinding,
  summaryIdentifier,
  unitInvocationBinding,
} from "@suss/behavioral-ir";

import {
  checkUnitInvocation,
  invokersOfUnits,
} from "./unitInvocationPairing.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Finding,
} from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";

/** A Lambda whose template routes no event to it. */
function deployedUnit(instanceName: string, file: string): BehavioralSummary {
  return {
    kind: "handler",
    location: { file, range: { start: 1, end: 5 }, exportName: "handler" },
    identity: {
      name: `${instanceName}.handler`,
      exportPath: [`${instanceName}.handler`],
      deployableUnit: { deploymentTarget: "lambda", instanceName },
      boundaryBinding: unitInvocationBinding({
        recognition: "aws-lambda",
        deploymentTarget: "lambda",
        instanceName,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** A Lambda the template also routes an event to, bound to that event's boundary. */
function unitWithEvent(
  instanceName: string,
  boundaryBinding: BoundaryBinding,
): BehavioralSummary {
  const unit = deployedUnit(instanceName, "src/worker/index.ts");
  return { ...unit, identity: { ...unit.identity, boundaryBinding } };
}

/** What a queue, a schedule or a topic leaves on the handler: the bus, with no channel. */
const queueEvent = messageBusBinding({
  recognition: "aws-lambda",
  messageBus: "aws_sqs",
  channel: null,
});

function routeEvent(method: string, path: string): BoundaryBinding {
  return restBinding({
    transport: "http",
    recognition: "aws-lambda",
    method,
    path,
  });
}

/** The subscription the template reader writes for a function's queue event. */
function declaredSubscription(instanceName: string): BehavioralSummary {
  const declared = runtimeConfigProvider({
    instanceName,
    codeScopePath: "src/worker/",
    envVarTargets: {},
  });
  return {
    ...declared,
    kind: "consumer",
    identity: {
      ...declared.identity,
      name: `${instanceName}.Jobs`,
      boundaryBinding: messageBusBinding({
        recognition: "cloudformation",
        messageBus: "aws_sqs",
        channel: "JobsQueue",
      }),
    },
  };
}

/** A Lambda that invokes whatever name it is given. */
function invoker(opts: {
  instanceName: string;
  file: string;
  invokes: string | null;
}): BehavioralSummary {
  return {
    ...deployedUnit(opts.instanceName, opts.file),
    transitions: [
      {
        id: "t0",
        conditions: [],
        output: { type: "return", value: null },
        effects: [
          {
            type: "interaction",
            binding: unitInvocationBinding({
              recognition: "aws-lambda",
              deploymentTarget: "lambda",
              instanceName: opts.invokes,
            }),
            callee: "lambda.send",
            interaction: { class: "unit-invoke" },
          },
        ],
        location: { start: 1, end: 5 },
        isDefault: false,
      },
    ],
  };
}

/** The template entry that says what an invoking function's env is set to. */
function runtimeConfigProvider(opts: {
  instanceName: string;
  codeScopePath: string;
  envVarTargets: Record<string, { kind: "ref"; logicalId: string }>;
}): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: opts.instanceName,
      exportPath: null,
      deployableUnit: {
        deploymentTarget: "lambda",
        instanceName: opts.instanceName,
      },
      boundaryBinding: {
        transport: "os",
        semantics: {
          name: "runtime-config",
          deploymentTarget: "lambda",
          instanceName: opts.instanceName,
        },
        recognition: "cloudformation",
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      codeScope: { kind: "codeUri", path: opts.codeScopePath },
      runtimeContract: {
        envVars: Object.keys(opts.envVarTargets),
        envVarTargets: opts.envVarTargets,
      },
    },
  };
}

/** Check a run in which OrderApi invokes `target`. */
function checkInvokeOf(
  target: string,
  others: BehavioralSummary[],
): { findings: Finding[]; compared: ComparedPair[] } {
  const compared: ComparedPair[] = [];
  const orderApi = invoker({
    instanceName: "OrderApi",
    file: "src/order-api/index.ts",
    invokes: target,
  });
  const findings = checkUnitInvocation(
    [orderApi, ...others],
    undefined,
    compared,
  );
  return { findings, compared };
}

describe("checkUnitInvocation", () => {
  it("pairs an invoke that names the function outright", () => {
    const compared: ComparedPair[] = [];
    const findings = checkUnitInvocation(
      [
        deployedUnit("ReportBuilder", "src/report-builder/index.ts"),
        invoker({
          instanceName: "OrderApi",
          file: "src/order-api/index.ts",
          invokes: "ReportBuilder",
        }),
      ],
      undefined,
      compared,
    );

    expect(findings).toEqual([]);
    expect(compared.map((p) => p.key)).toEqual(["unit:lambda ReportBuilder"]);
  });

  it("collapses the env-var chain the template declares", () => {
    const compared: ComparedPair[] = [];
    const findings = checkUnitInvocation(
      [
        deployedUnit("ReportBuilder", "src/report-builder/index.ts"),
        invoker({
          instanceName: "OrderApi",
          file: "src/order-api/index.ts",
          invokes: "{REPORT_BUILDER_FUNCTION}",
        }),
        runtimeConfigProvider({
          instanceName: "OrderApi",
          codeScopePath: "src/order-api/",
          envVarTargets: {
            REPORT_BUILDER_FUNCTION: {
              kind: "ref",
              logicalId: "ReportBuilder",
            },
          },
        }),
      ],
      undefined,
      compared,
    );

    expect(findings).toEqual([]);
    expect(compared.map((p) => p.key)).toEqual(["unit:lambda ReportBuilder"]);
  });

  it("reports an invoke whose target nothing in the run deploys", () => {
    const findings = checkUnitInvocation([
      invoker({
        instanceName: "OrderApi",
        file: "src/order-api/index.ts",
        invokes: "legacy-pricing",
      }),
    ]);

    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("unitInvocationTargetUnknown");
    expect(findings[0]?.severity).toBe("warning");
    expect(findings[0]?.description).toContain("legacy-pricing");
  });

  it.each<[string, BoundaryBinding]>([
    ["a queue", queueEvent],
    ["a route", routeEvent("POST", "/jobs")],
    [
      "a GraphQL field",
      graphqlResolverBinding({
        transport: "aws-https",
        recognition: "aws-lambda",
        typeName: "Mutation",
        fieldName: "startJob",
      }),
    ],
  ])("pairs an invoke with a function %s also triggers", (_event, binding) => {
    const worker = unitWithEvent("Worker", binding);
    const { findings, compared } = checkInvokeOf("Worker", [worker]);

    expect(findings).toEqual([]);
    expect(compared).toEqual([
      expect.objectContaining({
        key: "unit:lambda Worker",
        provider: summaryIdentifier(worker),
      }),
    ]);
  });

  it("follows an env var to a function that has an event", () => {
    const { findings, compared } = checkInvokeOf("{WORKER_FUNCTION}", [
      unitWithEvent("Worker", queueEvent),
      runtimeConfigProvider({
        instanceName: "OrderApi",
        codeScopePath: "src/order-api/",
        envVarTargets: {
          WORKER_FUNCTION: { kind: "ref", logicalId: "Worker" },
        },
      }),
    ]);

    expect(findings).toEqual([]);
    expect(compared.map((p) => p.key)).toEqual(["unit:lambda Worker"]);
  });

  it("gives one pair for a function with several routes", () => {
    const { findings, compared } = checkInvokeOf("Worker", [
      unitWithEvent("Worker", routeEvent("GET", "/jobs")),
      unitWithEvent("Worker", routeEvent("POST", "/jobs")),
    ]);

    expect(findings).toEqual([]);
    expect(compared).toHaveLength(1);
  });

  it("pairs with the template's function when its code is not in the run", () => {
    const declared = runtimeConfigProvider({
      instanceName: "Worker",
      codeScopePath: "src/worker/",
      envVarTargets: {},
    });
    const { findings, compared } = checkInvokeOf("Worker", [
      declaredSubscription("Worker"),
      declared,
    ]);

    expect(findings).toEqual([]);
    expect(compared.map((p) => p.provider)).toEqual([
      summaryIdentifier(declared),
    ]);
  });

  it("pairs with the code when the run has both the code and the template", () => {
    const code = unitWithEvent("Worker", queueEvent);
    const declared = [
      declaredSubscription("Worker"),
      runtimeConfigProvider({
        instanceName: "Worker",
        codeScopePath: "src/worker/",
        envVarTargets: {},
      }),
    ];

    for (const run of [
      [code, ...declared],
      [...declared, code],
    ]) {
      const { findings, compared } = checkInvokeOf("Worker", run);
      expect(findings).toEqual([]);
      expect(compared.map((p) => p.provider)).toEqual([
        summaryIdentifier(code),
      ]);
    }
  });

  it("finds a function by its binding when its identity has no deployed unit", () => {
    const worker = deployedUnit("Worker", "src/worker/index.ts");
    const { deployableUnit: _unit, ...identity } = worker.identity;
    const { findings, compared } = checkInvokeOf("Worker", [
      { ...worker, identity },
    ]);

    expect(findings).toEqual([]);
    expect(compared).toHaveLength(1);
  });

  it("still reports a name nothing deploys when other functions have events", () => {
    const { findings, compared } = checkInvokeOf("legacy-pricing", [
      unitWithEvent("Worker", queueEvent),
      declaredSubscription("Worker"),
    ]);

    expect(findings.map((f) => f.kind)).toEqual([
      "unitInvocationTargetUnknown",
    ]);
    expect(compared).toEqual([]);
  });

  it("says nothing about an invoke whose target arrives at run time", () => {
    const findings = checkUnitInvocation([
      deployedUnit("ReportBuilder", "src/report-builder/index.ts"),
      invoker({
        instanceName: "OrderApi",
        file: "src/order-api/index.ts",
        invokes: null,
      }),
    ]);

    expect(findings).toEqual([]);
  });

  it("leaves an env var no template points anywhere unpaired and quiet", () => {
    const findings = checkUnitInvocation([
      deployedUnit("ReportBuilder", "src/report-builder/index.ts"),
      invoker({
        instanceName: "OrderApi",
        file: "src/order-api/index.ts",
        invokes: "{REPORT_BUILDER_FUNCTION}",
      }),
    ]);

    expect(findings).toEqual([]);
  });
});

describe("invokersOfUnits", () => {
  it("says who invokes each unit", () => {
    const invokes = invokersOfUnits([
      deployedUnit("ReportBuilder", "src/report-builder/index.ts"),
      invoker({
        instanceName: "OrderApi",
        file: "src/order-api/index.ts",
        invokes: "ReportBuilder",
      }),
    ]);

    expect(
      invokes.byUnit
        .get("unit:lambda ReportBuilder")
        ?.map((s) => s.identity.name),
    ).toEqual(["OrderApi.handler"]);
    expect(invokes.unsettled).toBe(0);
  });

  it("counts the invokes that settle their target at run time", () => {
    const invokes = invokersOfUnits([
      invoker({
        instanceName: "OrderApi",
        file: "src/order-api/index.ts",
        invokes: null,
      }),
    ]);

    expect(invokes.byUnit.size).toBe(0);
    expect(invokes.unsettled).toBe(1);
  });

  it("lists one invoker once however many times it calls", () => {
    const twice = invoker({
      instanceName: "OrderApi",
      file: "src/order-api/index.ts",
      invokes: "ReportBuilder",
    });
    const [only] = twice.transitions;
    if (only === undefined) {
      throw new Error("the invoker fixture must have one transition");
    }
    const invokes = invokersOfUnits([
      deployedUnit("ReportBuilder", "src/report-builder/index.ts"),
      { ...twice, transitions: [only, { ...only, id: "t1" }] },
    ]);

    expect(invokes.byUnit.get("unit:lambda ReportBuilder")).toHaveLength(1);
  });
});
