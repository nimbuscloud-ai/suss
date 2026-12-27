import { describe, expect, it } from "vitest";

import { runtimeConfigBinding } from "@suss/ir-core";

import { deploymentOf } from "./deployedNames.js";

import type { BehavioralSummary, Input } from "../index.js";

/** A handler in a unit's code, with whatever parameters it declares. */
function code(
  file: string,
  inputs: Input[] = [],
  unit?: string,
): BehavioralSummary {
  return {
    kind: "handler",
    location: { file, range: { start: 1, end: 10 }, exportName: "handler" },
    identity: {
      name: "handler",
      exportPath: ["handler"],
      boundaryBinding: null,
      ...(unit === undefined
        ? {}
        : {
            deployableUnit: {
              deploymentTarget: "lambda" as const,
              instanceName: unit,
            },
          }),
    },
    inputs,
    transitions: [],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

/** A deployment that runs the code under `scope` with what it sets. */
function runtime(opts: {
  name: string;
  scope: string;
  values?: Record<string, string>;
  targets?: Record<string, { kind: "ref"; logicalId: string }>;
}): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 1, end: 5 },
      exportName: null,
    },
    identity: {
      name: opts.name,
      exportPath: null,
      boundaryBinding: runtimeConfigBinding({
        recognition: "cloudformation",
        deploymentTarget: "lambda",
        instanceName: opts.name,
      }),
      deployableUnit: {
        deploymentTarget: "lambda" as const,
        instanceName: opts.name,
      },
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      runtimeContract: {
        envVars: Object.keys(opts.values ?? opts.targets ?? {}),
        ...(opts.values === undefined ? {} : { envVarValues: opts.values }),
        ...(opts.targets === undefined ? {} : { envVarTargets: opts.targets }),
      },
      codeScope: { kind: "codeUri" as const, path: opts.scope },
    },
  };
}

const parameter = (name: string, role: string | null): Input => ({
  type: "parameter",
  name,
  position: 0,
  role,
  shape: { type: "unknown" },
});

const bare = (root: string) => ({ root, fields: [] });

describe("deploymentOf", () => {
  it("doesn't know what a variable with a hidden value is set to", () => {
    const handler = code("src/secrets/index.ts");
    const deployment = deploymentOf([
      handler,
      runtime({
        name: "SecretsRotator",
        scope: "src/secrets",
        values: { STORE: "<hidden>" },
      }),
    ]);

    expect(deployment(handler).setTo(bare("STORE"))).toBeNull();
  });

  it("gives back what the deployment sets a variable to", () => {
    const handler = code("src/secrets/index.ts");
    const deployment = deploymentOf([
      handler,
      runtime({
        name: "SecretsRotator",
        scope: "src/secrets",
        values: { API_KEY_SECRET_ID: "prod/app/api-key" },
      }),
    ]);

    expect(deployment(handler).setTo(bare("API_KEY_SECRET_ID"))).toBe(
      "prod/app/api-key",
    );
  });

  it("gives back the resource a variable points at", () => {
    const handler = code("src/report-builder/index.ts");
    const deployment = deploymentOf([
      handler,
      runtime({
        name: "ReportBuilder",
        scope: "src/report-builder",
        targets: {
          ARCHIVE_WORKER_FUNCTION: { kind: "ref", logicalId: "ArchiveWorker" },
        },
      }),
    ]);

    expect(deployment(handler).pointsAt(bare("ARCHIVE_WORKER_FUNCTION"))).toBe(
      "ArchiveWorker",
    );
  });

  it("settles nothing for a unit no runtime in the set runs", () => {
    const handler = code("other/index.ts");
    const deployment = deploymentOf([
      handler,
      runtime({
        name: "SecretsRotator",
        scope: "src/secrets",
        values: { API_KEY_SECRET_ID: "prod/app/api-key" },
      }),
    ]);

    expect(deployment(handler).setTo(bare("API_KEY_SECRET_ID"))).toBeNull();
  });

  it("settles nothing when two deployments of the code disagree", () => {
    // Picking one of the two would be a guess, and an unpaired
    // boundary says less than a wrong pair.
    const handler = code("src/app/index.ts");
    const staging = runtime({
      name: "Staging",
      scope: "src/app",
      values: { TABLE: "staging-orders" },
      targets: { QUEUE: { kind: "ref", logicalId: "StagingQueue" } },
    });
    const production = runtime({
      name: "Production",
      scope: "src/app",
      values: { TABLE: "prod-orders" },
      targets: { QUEUE: { kind: "ref", logicalId: "ProdQueue" } },
    });
    const deployment = deploymentOf([handler, staging, production]);

    expect(deployment(handler).setTo(bare("TABLE"))).toBeNull();
    expect(deployment(handler).pointsAt(bare("QUEUE"))).toBeNull();
    expect(deployment(handler).valuesOf(bare("TABLE"))).toEqual([
      { value: "staging-orders", source: staging },
      { value: "prod-orders", source: production },
    ]);
    expect(deployment(handler).targetsOf(bare("QUEUE"))).toEqual([
      { logicalId: "StagingQueue", source: staging },
      { logicalId: "ProdQueue", source: production },
    ]);
  });

  it("returns no values or targets for an ordinary parameter or an undeployed unit", () => {
    const handler = code("src/app/index.ts", [parameter("location", null)]);
    const other = code("other/index.ts");
    const env = runtime({
      name: "App",
      scope: "src/app",
      values: { TABLE: "prod-orders" },
      targets: { TABLE: { kind: "ref", logicalId: "OrdersTable" } },
    });
    const deployment = deploymentOf([handler, other, env]);

    expect(
      deployment(handler).valuesOf({ root: "location", fields: ["TABLE"] }),
    ).toEqual([]);
    expect(
      deployment(handler).targetsOf({ root: "location", fields: ["TABLE"] }),
    ).toEqual([]);
    expect(deployment(other).valuesOf(bare("TABLE"))).toEqual([]);
    expect(deployment(other).targetsOf(bare("TABLE"))).toEqual([]);
  });

  it("settles nothing with no deployment in the set at all", () => {
    const handler = code("src/secrets/index.ts");
    const deployment = deploymentOf([handler])(handler);

    expect(deployment.setTo(bare("API_KEY_SECRET_ID"))).toBeNull();
    expect(deployment.pointsAt(bare("ARCHIVE_WORKER_FUNCTION"))).toBeNull();
  });

  it("settles nothing for a variable the deployment never sets", () => {
    const handler = code("src/secrets/index.ts");
    const deployment = deploymentOf([
      handler,
      runtime({
        name: "SecretsRotator",
        scope: "src/secrets",
        values: { API_KEY_SECRET_ID: "prod/app/api-key" },
        targets: {
          ARCHIVE_WORKER_FUNCTION: { kind: "ref", logicalId: "ArchiveWorker" },
        },
      }),
    ])(handler);

    expect(deployment.setTo(bare("SOMETHING_ELSE"))).toBeNull();
    expect(deployment.pointsAt(bare("SOMETHING_ELSE"))).toBeNull();
  });

  it("looks a variable up by the unit the code says, when the deployment doesn't say where its code is", () => {
    const nowhere = (
      opts: Omit<Parameters<typeof runtime>[0], "scope">,
    ): BehavioralSummary => {
      const placeless = runtime({ ...opts, scope: "src/app" });
      return {
        ...placeless,
        metadata: { ...placeless.metadata, codeScope: { kind: "unknown" } },
      };
    };
    const placed = code("src/app/index.ts", [], "Enqueue");
    const helper = code("src/shared/queue.ts");
    const deployment = deploymentOf([
      placed,
      helper,
      nowhere({ name: "Enqueue", values: { BASE_PATH: "/v1" } }),
      nowhere({
        name: "Process",
        targets: { ORDERS_URL: { kind: "ref", logicalId: "Orders" } },
      }),
      nowhere({
        name: "Enqueue",
        targets: { AUDIT_URL: { kind: "ref", logicalId: "Audit" } },
      }),
    ]);

    expect(deployment(placed).setTo(bare("BASE_PATH"))).toBe("/v1");
    expect(deployment(placed).pointsAt(bare("AUDIT_URL"))).toBe("Audit");
    expect(deployment(placed).pointsAt(bare("ORDERS_URL"))).toBeNull();
    expect(deployment(helper).setTo(bare("BASE_PATH"))).toBeNull();
  });
});

describe("which variable a reference asks about", () => {
  const handler = (inputs: Input[]) => code("src/app/index.ts", inputs);
  const asking = (summary: BehavioralSummary, name: string, field: string) =>
    deploymentOf([
      summary,
      runtime({
        name: "App",
        scope: "src/app",
        values: { [field]: "prod-subscribers-v1" },
      }),
    ])(summary).setTo({ root: name, fields: [field] });

  it("reads through the argument a pack calls the configuration", () => {
    const summary = handler([parameter("env", "config")]);

    expect(asking(summary, "env", "SUBSCRIBERS_TABLE")).toBe(
      "prod-subscribers-v1",
    );
  });

  it("leaves a path whose root the unit never takes to whoever calls it", () => {
    const summary = handler([]);

    expect(asking(summary, "env", "SUBSCRIBERS_TABLE")).toBeNull();
  });

  it("leaves a path through an ordinary parameter to whoever calls it", () => {
    const summary = handler([parameter("location", null)]);

    expect(asking(summary, "location", "bucket")).toBeNull();
    expect(
      deploymentOf([summary])(summary).variableFor({
        root: "location",
        fields: ["bucket"],
      }),
    ).toBeNull();
  });

  it("names the root itself when the reference has no fields", () => {
    const summary = handler([]);

    expect(deploymentOf([summary])(summary).variableFor(bare("API_BASE"))).toBe(
      "API_BASE",
    );
  });
});
