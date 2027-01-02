import { describe, expect, it } from "vitest";

import {
  runtimeConfigBinding,
  storageBinding,
  summaryIdentifier,
  withRuntimeContractMetadata,
} from "@suss/behavioral-ir";

import { checkAll } from "../index.js";
import { buildInteractionIndex } from "../interactions/dispatcher.js";
import { findingIdentity } from "../since/findingIdentity.js";
import { applySuppressions } from "../suppressions.js";
import { checkRuntimeConfig, runtimeReads } from "./runtimeConfigPairing.js";

import type { BehavioralSummary, Transition } from "@suss/behavioral-ir";
import type { ComparedPair } from "../pairing/comparedPair.js";
import type { UncheckedRead } from "./runtimeConfigPairing.js";

function makeRuntimeProvider(opts: {
  instanceName: string;
  envVars: string[];
  codeScope: {
    kind: "codeUri" | "unknown";
    path?: string;
    entry?: string;
    workspace?: string;
  };
  namesUnit?: boolean;
  envVarSources?: Record<string, "template" | "globals" | "platform">;
}): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "template.yaml",
      range: { start: 1, end: 10 },
      exportName: null,
    },
    identity: {
      name: opts.instanceName,
      exportPath: null,
      boundaryBinding: runtimeConfigBinding({
        recognition: "cloudformation",
        deploymentTarget: "lambda",
        instanceName: opts.instanceName,
      }),
      ...(opts.namesUnit === true
        ? {
            deployableUnit: {
              deploymentTarget: "lambda" as const,
              instanceName: opts.instanceName,
            },
          }
        : {}),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      runtimeContract: {
        envVars: opts.envVars,
        ...(opts.envVarSources !== undefined
          ? { envVarSources: opts.envVarSources }
          : {}),
      },
      codeScope: opts.codeScope,
    },
  };
}

/** The same provider, with more of the runtime contract filled in. */
function withContract(
  runtime: BehavioralSummary,
  extra: Record<string, unknown>,
): BehavioralSummary {
  const metadata = runtime.metadata as Record<string, unknown>;
  return {
    ...runtime,
    metadata: {
      ...metadata,
      runtimeContract: {
        ...(metadata.runtimeContract as Record<string, unknown>),
        ...extra,
      },
    },
  };
}

function calleeOf(
  varName: string,
  callee: string | null | undefined,
): { callee?: string } {
  if (callee === null) {
    return {};
  }
  return { callee: callee ?? `process.env.${varName}` };
}

/** The summary with a helper's own `process.env[name]` read added, which records no name. */
function withNamelessRead(summary: BehavioralSummary): BehavioralSummary {
  const [transition] = summary.transitions;
  if (transition === undefined) {
    return summary;
  }
  transition.effects.push({
    type: "interaction",
    binding: runtimeConfigBinding({ recognition: "@suss/runtime-node" }),
    callee: "process.env[name]",
    interaction: { class: "config-read", name: null, defaulted: false },
  });
  return summary;
}

function makeCodeSummary(opts: {
  name: string;
  file: string;
  envReads: string[];
  /** What the runtime hands the code itself: `__dirname`, `process.cwd`. */
  metadataReads?: string[];
  runsInUnit?: string;
  moduleImports?: string[];
  defaulted?: boolean;
  /** How the source spelled every read; null leaves the callee off. */
  callee?: string | null;
}): BehavioralSummary {
  const runtimeConfig = {
    transport: "os",
    semantics: { name: "runtime-config" as const },
    recognition: "@suss/runtime-node",
  };
  const transition: Transition = {
    id: "t0",
    conditions: [],
    output: { type: "return", value: null },
    effects: [
      ...opts.envReads.map((varName) => ({
        type: "interaction" as const,
        binding: runtimeConfig,
        ...calleeOf(varName, opts.callee),
        interaction: {
          class: "config-read" as const,
          name: varName,
          defaulted: opts.defaulted === true,
        },
      })),
      ...(opts.metadataReads ?? []).map((name) => ({
        type: "interaction" as const,
        binding: runtimeConfig,
        callee: name,
        interaction: { class: "metadata-read" as const, name },
      })),
    ],
    location: { start: 5, end: 10 },
    isDefault: true,
  };
  return {
    kind: "handler",
    location: {
      file: opts.file,
      range: { start: 1, end: 20 },
      exportName: null,
    },
    identity: {
      name: opts.name,
      exportPath: [opts.name],
      boundaryBinding: null,
      ...(opts.runsInUnit !== undefined
        ? {
            deployableUnit: {
              deploymentTarget: "lambda" as const,
              instanceName: opts.runsInUnit,
            },
          }
        : {}),
    },
    inputs: [],
    transitions: [transition],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    ...(opts.moduleImports !== undefined
      ? { metadata: { moduleImports: opts.moduleImports } }
      : {}),
  };
}

describe("checkRuntimeConfig", () => {
  it("emits envVarUnprovided when code reads an env var the runtime doesn't supply", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "checkout",
      envVars: ["STRIPE_KEY"], // typo: code reads STRIPE_API_KEY
      codeScope: { kind: "codeUri", path: "src/checkout/" },
    });
    const code = makeCodeSummary({
      name: "checkoutHandler",
      file: "src/checkout/index.ts",
      envReads: ["STRIPE_API_KEY"],
    });
    const findings = checkRuntimeConfig([runtime, code]);
    const unprovided = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unprovided).toHaveLength(1);
    expect(unprovided[0].severity).toBe("error");
    expect(unprovided[0].description).toContain("STRIPE_API_KEY");
    expect(unprovided[0].description).toContain("checkout");
  });

  it("emits envVarUnused when runtime supplies a var no code reads", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "batch",
      envVars: ["DATABASE_URL", "LEGACY_FLAG"],
      codeScope: { kind: "codeUri", path: "src/batch/" },
    });
    const code = makeCodeSummary({
      name: "batchHandler",
      file: "src/batch/index.ts",
      envReads: ["DATABASE_URL"],
    });
    const findings = checkRuntimeConfig([runtime, code]);
    const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
    expect(unused).toHaveLength(1);
    expect(unused[0].severity).toBe("warning");
    expect(unused[0].description).toContain("LEGACY_FLAG");
  });

  it("says nothing about a metadata read the runtime cannot declare", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "reports",
      envVars: ["PORT"],
      codeScope: { kind: "codeUri", path: "src/reports/" },
    });
    const code = makeCodeSummary({
      name: "reportHandler",
      file: "src/reports/index.ts",
      envReads: ["PORT"],
      metadataReads: ["__dirname", "process.cwd"],
    });
    expect(checkRuntimeConfig([runtime, code])).toEqual([]);
  });

  it("pairs nothing against a read with no name, with or without an interaction index", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "orders",
      envVars: ["TABLE_NAME"],
      codeScope: { kind: "codeUri", path: "src/orders/" },
    });
    const helper = withNamelessRead(
      makeCodeSummary({
        name: "requireEnv",
        file: "src/orders/env.ts",
        envReads: [],
      }),
    );
    const caller = makeCodeSummary({
      name: "ordersHandler",
      file: "src/orders/index.ts",
      envReads: ["TABLE_NAME"],
    });
    const summaries = [runtime, helper, caller];

    expect(checkRuntimeConfig(summaries)).toEqual([]);
    expect(
      checkRuntimeConfig(summaries, buildInteractionIndex(summaries)),
    ).toEqual([]);
  });

  it("counts no environment read when the only one has no name", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "orders",
      envVars: ["TABLE_NAME"],
      codeScope: { kind: "codeUri", path: "src/orders/" },
    });
    const helper = withNamelessRead(
      makeCodeSummary({
        name: "requireEnv",
        file: "src/orders/env.ts",
        envReads: [],
      }),
    );
    const summaries = [runtime, helper];
    const findings = checkRuntimeConfig(
      summaries,
      buildInteractionIndex(summaries),
    );

    expect(findings.map((f) => f.severity)).toEqual(["info"]);
    expect(findings[0]?.description).toContain(
      "have no environment read in them",
    );
  });

  it("counts no environment read when a unit reads only runtime metadata", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "reports",
      envVars: ["PORT"],
      codeScope: { kind: "codeUri", path: "src/reports/" },
    });
    const code = makeCodeSummary({
      name: "reportHandler",
      file: "src/reports/index.ts",
      envReads: [],
      metadataReads: ["__dirname"],
    });
    const findings = checkRuntimeConfig([runtime, code]);
    expect(findings).toHaveLength(1);
    expect(findings[0].severity).toBe("info");
    expect(findings[0].description).toContain(
      "have no environment read in them",
    );
  });

  it("records the runtime and the file it was asked about as compared", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "checkout",
      envVars: ["A", "B"],
      codeScope: { kind: "codeUri", path: "src/checkout/" },
    });
    const code = makeCodeSummary({
      name: "checkoutHandler",
      file: "src/checkout/index.ts",
      envReads: ["A", "B"],
    });
    const compared: ComparedPair[] = [];
    checkRuntimeConfig([runtime, code], undefined, compared);

    expect(compared).toEqual([
      {
        key: "runtime-config:checkout",
        provider: "template.yaml::checkout",
        consumer: "src/checkout/index.ts::checkoutHandler",
      },
    ]);
  });

  it("records one comparison for a file that reads four variables", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "checkout",
      envVars: ["A", "B", "C", "D"],
      codeScope: { kind: "codeUri", path: "src/checkout/" },
    });
    const code = makeCodeSummary({
      name: "checkoutHandler",
      file: "src/checkout/index.ts",
      envReads: ["A", "B", "C", "D"],
    });
    const compared: ComparedPair[] = [];
    checkRuntimeConfig([runtime, code], undefined, compared);

    expect(compared).toHaveLength(1);
  });

  it("emits no findings when reads and provided sets match exactly", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "ok",
      envVars: ["A", "B"],
      codeScope: { kind: "codeUri", path: "src/ok/" },
    });
    const code = makeCodeSummary({
      name: "okHandler",
      file: "src/ok/index.ts",
      envReads: ["A", "B"],
    });
    expect(checkRuntimeConfig([runtime, code])).toEqual([]);
  });

  it("scopes the same way however the template spelled the trailing slash", () => {
    for (const path of ["src/ok", "src/ok/", "./src/ok/"]) {
      const runtime = makeRuntimeProvider({
        instanceName: "ok",
        envVars: ["A"],
        codeScope: { kind: "codeUri", path },
      });
      const code = makeCodeSummary({
        name: "okHandler",
        file: "src/ok/index.ts",
        envReads: ["A"],
      });
      expect(checkRuntimeConfig([runtime, code])).toEqual([]);
    }
  });

  it("keeps a scope of src/foo from reaching code in src/foobar", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "foo",
      envVars: ["A"],
      codeScope: { kind: "codeUri", path: "src/foo" },
    });
    const code = makeCodeSummary({
      name: "neighbour",
      file: "src/foobar/index.ts",
      envReads: ["A"],
    });
    const findings = checkRuntimeConfig([runtime, code]);
    // The neighbour is out of scope, so its read cannot count for A, and
    // A comes out as declared but never used.
    expect(findings.map((f) => f.kind)).toEqual(["boundaryFieldUnused"]);
  });

  it("keeps a sibling package's file at the same path out of a template's directory", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "api",
      envVars: ["A"],
      codeScope: { kind: "codeUri", path: "src", workspace: "@acme/api" },
    });
    const inProject = (summary: BehavioralSummary, workspace: string) => ({
      ...summary,
      location: { ...summary.location, workspace },
    });
    const own = inProject(
      makeCodeSummary({
        name: "handler",
        file: "src/handler.ts",
        envReads: ["A"],
      }),
      "@acme/api",
    );
    const sibling = inProject(
      makeCodeSummary({
        name: "config",
        file: "src/config.ts",
        envReads: ["B"],
      }),
      "@acme/shared",
    );

    expect(checkRuntimeConfig([runtime, own, sibling])).toEqual([]);
    expect(
      checkRuntimeConfig([runtime, own, inProject(sibling, "@acme/api")]).map(
        (finding) => finding.kind,
      ),
    ).toEqual(["boundaryFieldUnknown"]);
  });

  it("lets a scope of . cover the whole project", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "wholeService",
      envVars: ["A"],
      codeScope: { kind: "codeUri", path: "." },
    });
    const code = makeCodeSummary({
      name: "handler",
      file: "src/handlers/index.ts",
      envReads: ["A"],
    });
    expect(checkRuntimeConfig([runtime, code])).toEqual([]);
  });

  it("emits runtimeScopeUnknown when codeScope.kind is unknown", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "noScope",
      envVars: ["X"],
      codeScope: { kind: "unknown" },
    });
    const code = makeCodeSummary({
      name: "h",
      file: "src/index.ts",
      envReads: ["X"],
    });
    const findings = checkRuntimeConfig([runtime, code]);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("runtimeScopeUnknown");
    expect(findings[0].severity).toBe("info");
    expect(findings[0].description).toContain("SussCodeScope");
  });

  it("names the image a container runs instead of asking for a CodeUri", () => {
    const runtime = withContract(
      makeRuntimeProvider({
        instanceName: "api",
        envVars: ["X"],
        codeScope: { kind: "unknown" },
      }),
      { image: "example/api:3" },
    );
    const [finding] = checkRuntimeConfig([
      runtime,
      makeCodeSummary({ name: "h", file: "src/index.ts", envReads: ["X"] }),
    ]);

    expect(finding?.description).toContain("example/api:3");
    expect(finding?.description).not.toContain("SussCodeScope");
  });

  it("names the entry point that matched no module", () => {
    const runtime = withContract(
      makeRuntimeProvider({
        instanceName: "confirm",
        envVars: ["X"],
        codeScope: { kind: "unknown", entry: "dist/confirm" },
      }),
      { entryPoint: "dist/confirm.handler" },
    );
    const [finding] = checkRuntimeConfig([
      runtime,
      makeCodeSummary({ name: "h", file: "src/index.ts", envReads: ["X"] }),
    ]);

    expect(finding?.description).toContain("dist/confirm.handler");
  });

  it("scopes reads by file-path prefix; out-of-scope reads do not pair", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "alpha",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src/alpha/" },
    });
    const code = makeCodeSummary({
      name: "betaHandler",
      file: "src/beta/index.ts", // out of alpha's scope
      envReads: ["ALPHA_KEY"],
    });
    const findings = checkRuntimeConfig([runtime, code]);
    expect(findings).toEqual([]);
  });

  it("says which runtime runs a shared util cannot be told, rather than blaming both", () => {
    const runtimeA = makeRuntimeProvider({
      instanceName: "alpha",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src/" },
    });
    const runtimeB = makeRuntimeProvider({
      instanceName: "bravo",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src/" },
    });
    const shared = makeCodeSummary({
      name: "sharedUtil",
      file: "src/shared.ts",
      envReads: ["SHARED_VAR"],
    });
    const findings = checkRuntimeConfig([runtimeA, runtimeB, shared]);
    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
    const unplaced = findings.filter((f) => f.kind === "runtimeScopeUnknown");
    expect(unplaced).toHaveLength(1);
    expect(unplaced[0].severity).toBe("info");
    expect(unplaced[0].description).toContain("src/shared.ts");
    expect(unplaced[0].description).toContain("2 runtimes");
  });

  it("recurses into call-shaped EffectArg for env reads inside nested calls", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "wrapped",
      envVars: ["A"],
      codeScope: { kind: "codeUri", path: "src/" },
    });
    // log(formatError(process.env.NESTED_VAR))
    const summary: BehavioralSummary = {
      kind: "handler",
      location: {
        file: "src/index.ts",
        range: { start: 1, end: 5 },
        exportName: null,
      },
      identity: { name: "h", exportPath: ["h"], boundaryBinding: null },
      inputs: [],
      transitions: [
        {
          id: "t0",
          conditions: [],
          output: { type: "return", value: null },
          effects: [
            {
              type: "invocation",
              callee: "log",
              args: [
                {
                  kind: "call",
                  callee: "formatError",
                  args: [
                    { kind: "identifier", name: "process.env.NESTED_VAR" },
                  ],
                },
              ],
              async: false,
            },
          ],
          location: { start: 2, end: 4 },
          isDefault: true,
        },
      ],
      gaps: [],
      confidence: { source: "inferred_static", level: "high" },
    };
    const findings = checkRuntimeConfig([runtime, summary]);
    const unprovided = findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unprovided).toHaveLength(1);
    expect(unprovided[0].description).toContain("NESTED_VAR");
  });

  it("ignores identifier args that don't match the process.env pattern", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "rt",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src/" },
    });
    const summary: BehavioralSummary = {
      kind: "handler",
      location: {
        file: "src/index.ts",
        range: { start: 1, end: 5 },
        exportName: null,
      },
      identity: { name: "h", exportPath: ["h"], boundaryBinding: null },
      inputs: [],
      transitions: [
        {
          id: "t0",
          conditions: [],
          output: { type: "return", value: null },
          effects: [
            {
              type: "invocation",
              callee: "f",
              args: [
                { kind: "identifier", name: "userId" },
                { kind: "identifier", name: "config.host" },
                { kind: "identifier", name: "process.env.OK" }, // matches
              ],
              async: false,
            },
          ],
          location: { start: 2, end: 4 },
          isDefault: true,
        },
      ],
      gaps: [],
      confidence: { source: "inferred_static", level: "high" },
    };
    const findings = checkRuntimeConfig([runtime, summary]);
    expect(
      findings.filter((f) => f.kind === "boundaryFieldUnknown"),
    ).toHaveLength(1);
  });

  describe("two runtimes built from one source directory", () => {
    const sharedScope = { kind: "codeUri" as const, path: "" };

    function twoRuntimes(): BehavioralSummary[] {
      return [
        makeRuntimeProvider({
          instanceName: "IndexerFunction",
          envVars: ["INDEX_TABLE_NAME"],
          codeScope: sharedScope,
          namesUnit: true,
        }),
        makeRuntimeProvider({
          instanceName: "NotifierFunction",
          envVars: ["NOTIFY_TOPIC_ARN"],
          codeScope: sharedScope,
          namesUnit: true,
        }),
      ];
    }

    it("pairs each read against the runtime it names", () => {
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "indexer",
          file: "src/handlers/indexer.ts",
          envReads: ["INDEX_TABLE_NAME"],
          runsInUnit: "IndexerFunction",
        }),
        makeCodeSummary({
          name: "notifier",
          file: "src/handlers/notifier.ts",
          envReads: ["NOTIFY_TOPIC_ARN"],
          runsInUnit: "NotifierFunction",
        }),
      ]);
      expect(findings).toEqual([]);
    });

    it("still reports a read no runtime declares", () => {
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "notifier",
          file: "src/handlers/notifier.ts",
          envReads: ["NOTIFY_TOPIC_ARN", "RETRY_LIMIT"],
          runsInUnit: "NotifierFunction",
        }),
        makeCodeSummary({
          name: "indexer",
          file: "src/handlers/indexer.ts",
          envReads: ["INDEX_TABLE_NAME"],
          runsInUnit: "IndexerFunction",
        }),
      ]);
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(1);
      expect(unknown[0].description).toContain("RETRY_LIMIT");
      expect(unknown[0].sources).toEqual([
        expect.stringContaining("NotifierFunction"),
      ]);
    });

    it("gives a helper the unit of the handler in its module", () => {
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "handler",
          file: "src/handlers/indexer.ts",
          envReads: [],
          runsInUnit: "IndexerFunction",
        }),
        makeCodeSummary({
          name: "indexTable",
          file: "src/handlers/indexer.ts",
          envReads: ["INDEX_TABLE_NAME"],
        }),
        makeCodeSummary({
          name: "notifier",
          file: "src/handlers/notifier.ts",
          envReads: ["NOTIFY_TOPIC_ARN"],
          runsInUnit: "NotifierFunction",
        }),
      ]);
      expect(findings).toEqual([]);
    });

    it("runs a helper in both units its module is deployed as", () => {
      // A module with two handlers is deployed twice, so the helper
      // beside them runs in each and is bound by both contracts.
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "indexHandler",
          file: "src/handlers/both.ts",
          envReads: [],
          runsInUnit: "IndexerFunction",
        }),
        makeCodeSummary({
          name: "notifyHandler",
          file: "src/handlers/both.ts",
          envReads: [],
          runsInUnit: "NotifierFunction",
        }),
        makeCodeSummary({
          name: "shared",
          file: "src/handlers/both.ts",
          envReads: ["INDEX_TABLE_NAME", "NOTIFY_TOPIC_ARN"],
        }),
      ]);
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(2);
    });

    it("pairs code no summary places against neither runtime", () => {
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "sharedConfig",
          file: "src/lib/config.ts",
          envReads: ["INDEX_TABLE_NAME"],
        }),
      ]);
      expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
        [],
      );
      const unplaced = findings.filter((f) => f.kind === "runtimeScopeUnknown");
      expect(unplaced).toHaveLength(1);
      expect(unplaced[0].description).toContain("sharedConfig");
    });

    it("does not call a variable unread when the code reading it went unplaced", () => {
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "sharedConfig",
          file: "src/lib/config.ts",
          envReads: ["INDEX_TABLE_NAME", "NOTIFY_TOPIC_ARN"],
        }),
      ]);
      expect(findings.filter((f) => f.kind === "boundaryFieldUnused")).toEqual(
        [],
      );
    });

    it("still reports a handler reading what its own function does not declare", () => {
      const findings = checkRuntimeConfig([
        ...twoRuntimes(),
        makeCodeSummary({
          name: "indexer",
          file: "src/handlers/indexer.ts",
          envReads: ["NOTIFY_TOPIC_ARN"],
          runsInUnit: "IndexerFunction",
        }),
        makeCodeSummary({
          name: "sharedConfig",
          file: "src/lib/config.ts",
          envReads: ["ANYTHING"],
        }),
      ]);
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(1);
      expect(unknown[0].description).toContain("NOTIFY_TOPIC_ARN");
      expect(unknown[0].sources).toEqual([
        expect.stringContaining("IndexerFunction"),
      ]);
    });

    it("lets one runtime's directory answer on its own", () => {
      const findings = checkRuntimeConfig([
        makeRuntimeProvider({
          instanceName: "IndexerFunction",
          envVars: [],
          codeScope: { kind: "codeUri", path: "" },
          namesUnit: true,
        }),
        makeCodeSummary({
          name: "sharedConfig",
          file: "src/lib/config.ts",
          envReads: ["INDEX_TABLE_NAME"],
        }),
      ]);
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(1);
      expect(unknown[0].description).toContain("INDEX_TABLE_NAME");
    });
  });

  describe("a variable the document supplies to every runtime", () => {
    const documentRuntimes = () => [
      makeRuntimeProvider({
        instanceName: "IndexerFunction",
        envVars: ["LOG_LEVEL", "SENTRY_DSN"],
        envVarSources: { LOG_LEVEL: "globals", SENTRY_DSN: "globals" },
        codeScope: { kind: "codeUri", path: "src/" },
        namesUnit: true,
      }),
      makeRuntimeProvider({
        instanceName: "NotifierFunction",
        envVars: ["LOG_LEVEL", "SENTRY_DSN"],
        envVarSources: { LOG_LEVEL: "globals", SENTRY_DSN: "globals" },
        codeScope: { kind: "codeUri", path: "src/" },
        namesUnit: true,
      }),
    ];

    it("stays quiet for the runtimes that do not read it", () => {
      const findings = checkRuntimeConfig([
        ...documentRuntimes(),
        makeCodeSummary({
          name: "indexer",
          file: "src/handlers/indexer.ts",
          envReads: ["LOG_LEVEL"],
          runsInUnit: "IndexerFunction",
        }),
      ]);
      const unused = findings.filter(
        (f) =>
          f.kind === "boundaryFieldUnused" &&
          f.description.includes("LOG_LEVEL"),
      );
      expect(unused).toEqual([]);
    });

    it("reports it once when no runtime in the document reads it", () => {
      const findings = checkRuntimeConfig([
        ...documentRuntimes(),
        makeCodeSummary({
          name: "indexer",
          file: "src/handlers/indexer.ts",
          envReads: ["LOG_LEVEL"],
          runsInUnit: "IndexerFunction",
        }),
      ]);
      const unused = findings.filter(
        (f) =>
          f.kind === "boundaryFieldUnused" &&
          f.description.includes("SENTRY_DSN"),
      );
      expect(unused).toHaveLength(1);
      expect(unused[0].description).toContain("template.yaml");
    });

    it("says the run recorded no reads rather than judging each variable, when it recorded none", () => {
      const findings = checkRuntimeConfig(documentRuntimes());
      const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
      expect(unused).toHaveLength(1);
      expect(unused[0].severity).toBe("info");
      expect(unused[0].description).toContain("no environment read in them");
      expect(unused[0].description).toContain("-f node");
    });

    it("abstains about a resource's own variable too, when the run recorded no reads", () => {
      const findings = checkRuntimeConfig([
        makeRuntimeProvider({
          instanceName: "IndexerFunction",
          envVars: ["LOG_LEVEL", "INDEX_TABLE_NAME"],
          envVarSources: {
            LOG_LEVEL: "globals",
            INDEX_TABLE_NAME: "template",
          },
          codeScope: { kind: "codeUri", path: "src/" },
          namesUnit: true,
        }),
      ]);
      const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
      expect(unused).toHaveLength(1);
      // A run with no read anywhere cannot judge this variable either, so
      // the one finding is the abstention.
      expect(unused[0].description).toContain("no environment read in them");
    });

    it("reports a resource's own unread variable once some read exists in the run", () => {
      const findings = checkRuntimeConfig([
        makeRuntimeProvider({
          instanceName: "IndexerFunction",
          envVars: ["LOG_LEVEL", "INDEX_TABLE_NAME"],
          envVarSources: {
            LOG_LEVEL: "globals",
            INDEX_TABLE_NAME: "template",
          },
          codeScope: { kind: "codeUri", path: "src/" },
          namesUnit: true,
        }),
        makeCodeSummary({
          name: "indexer",
          file: "src/indexer.ts",
          envReads: ["LOG_LEVEL"],
          runsInUnit: "IndexerFunction",
        }),
      ]);
      const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
      expect(unused).toHaveLength(1);
      expect(unused[0].description).toContain("INDEX_TABLE_NAME");
    });
  });

  describe("variables a pack-declared library reads", () => {
    const marker: BehavioralSummary = {
      kind: "library",
      location: {
        file: "src/handlers/indexer.ts",
        range: { start: 0, end: 0 },
        exportName: null,
      },
      identity: {
        name: "@aws-lambda-powertools/ env reads",
        exportPath: null,
        boundaryBinding: {
          transport: "in-process",
          semantics: { name: "function-call" },
          recognition: "aws-lambda",
        },
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata: {
        libraryEnvReads: {
          module: "@aws-lambda-powertools/",
          prefixes: ["POWERTOOLS_"],
        },
      },
    };
    const runtime = makeRuntimeProvider({
      instanceName: "indexer",
      envVars: ["POWERTOOLS_SERVICE_NAME", "TABLE_NAME"],
      codeScope: { kind: "codeUri", path: "src/" },
    });
    const code = makeCodeSummary({
      name: "indexerHandler",
      file: "src/handlers/indexer.ts",
      envReads: ["TABLE_NAME"],
    });

    it("does not call a variable unused when a marker's library reads it", () => {
      const findings = checkRuntimeConfig([runtime, code, marker]);
      expect(findings.filter((f) => f.kind === "boundaryFieldUnused")).toEqual(
        [],
      );
    });

    it("still calls it unused when no marker covers it", () => {
      const findings = checkRuntimeConfig([runtime, code]);
      const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
      expect(unused).toHaveLength(1);
      expect(unused[0].description).toContain("POWERTOOLS_SERVICE_NAME");
    });

    it("counts a library for a function that imports it through another folder", () => {
      const libraryInShared: BehavioralSummary = {
        ...marker,
        location: { ...marker.location, file: "shared/logger.ts" },
      };
      const findings = checkRuntimeConfig([runtime, code, libraryInShared]);
      expect(findings.filter((f) => f.kind === "boundaryFieldUnused")).toEqual(
        [],
      );
    });
  });

  describe("variables the platform or a language reads itself", () => {
    const functionIn = (folder: string, envVars: string[]) =>
      makeRuntimeProvider({
        instanceName: folder,
        envVars,
        codeScope: {
          kind: "codeUri",
          path: `functions/${folder}/`,
          entry: `functions/${folder}/index`,
        },
      });
    const handlerIn = (
      folder: string,
      file = "index.ts",
      envReads = ["TABLE_NAME"],
    ) =>
      makeCodeSummary({
        name: folder,
        file: `functions/${folder}/${file}`,
        envReads,
      });
    const unusedIn = (summaries: BehavioralSummary[]) =>
      checkRuntimeConfig(summaries)
        .filter((f) => f.kind === "boundaryFieldUnused")
        .map((f) => f.description);

    it("reports another language's variable on a function that doesn't run it", () => {
      const envVars = ["TABLE_NAME", "NODE_OPTIONS", "PYTHONUNBUFFERED"];
      expect(
        unusedIn([
          functionIn("node", envVars),
          functionIn("python", envVars),
          handlerIn("node"),
          handlerIn("python", "index.py"),
        ]),
      ).toEqual([
        expect.stringContaining(
          "node declares environment variable PYTHONUNBUFFERED",
        ),
        expect.stringContaining(
          "python declares environment variable NODE_OPTIONS",
        ),
      ]);
    });

    it("counts a language's variables for a function whose code reads none", () => {
      expect(
        unusedIn([
          functionIn("a", ["TABLE_NAME"]),
          functionIn("quiet", ["NODE_OPTIONS"]),
          handlerIn("a"),
          handlerIn("quiet", "index.ts", []),
        ]),
      ).toEqual([]);
    });

    it.each([
      { language: "Ruby", file: "index.rb", own: "RUBYOPT" },
      { language: "Go", file: "main.go", own: "GOMEMLIMIT" },
      { language: "Rust", file: "main.rs", own: "RUST_BACKTRACE" },
    ])(
      "counts $own for a $language function and not Node's variables",
      ({ file, own }) => {
        expect(
          unusedIn([
            makeRuntimeProvider({
              instanceName: "fn",
              envVars: ["TABLE_NAME", own, "NODE_OPTIONS"],
              codeScope: { kind: "codeUri", path: "functions/fn/" },
            }),
            handlerIn("fn", file),
          ]),
        ).toEqual([expect.stringContaining("variable NODE_OPTIONS")]);
      },
    );

    it("counts every language's variables when none of the function's code is in the run", () => {
      expect(
        unusedIn([
          makeRuntimeProvider({
            instanceName: "elsewhere",
            envVars: ["NODE_OPTIONS", "PYTHONUNBUFFERED", "LOG_LEVEL"],
            codeScope: { kind: "codeUri", path: "functions/elsewhere/" },
          }),
          functionIn("a", ["TABLE_NAME"]),
          handlerIn("a"),
        ]),
      ).toEqual([expect.stringContaining("variable LOG_LEVEL")]);
    });

    it("counts a variable that Lambda reads on a Lambda and not on a container", () => {
      const envVars = ["TABLE_NAME", "AWS_LAMBDA_EXEC_WRAPPER"];
      const lambda = functionIn("a", envVars);
      const container: BehavioralSummary = {
        ...functionIn("b", envVars),
        identity: {
          ...lambda.identity,
          name: "b",
          boundaryBinding: runtimeConfigBinding({
            recognition: "cloudformation",
            deploymentTarget: "ecs-task",
            instanceName: "b",
          }),
        },
      };
      expect(
        unusedIn([lambda, container, handlerIn("a"), handlerIn("b")]),
      ).toEqual([expect.stringContaining("b declares")]);
    });

    it("still requires a declaration when code reads a variable that Lambda or Node reads", () => {
      const findings = checkRuntimeConfig([
        functionIn("a", []),
        handlerIn("a", "index.ts", ["AWS_LAMBDA_EXEC_WRAPPER", "NODE_OPTIONS"]),
      ]);
      expect(findings.map((f) => f.kind)).toEqual([
        "boundaryFieldUnknown",
        "boundaryFieldUnknown",
      ]);
    });

    it("gives an unused variable low confidence when a layer may read it", () => {
      const layered = withContract(functionIn("a", ["TABLE_NAME", "DT_KEY"]), {
        hasLayers: true,
      });
      const findings = checkRuntimeConfig([
        layered,
        handlerIn("a", "index.ts", ["TABLE_NAME", "NOT_SET"]),
      ]);
      const unused = findings.find((f) => f.kind === "boundaryFieldUnused");
      const unknown = findings.find((f) => f.kind === "boundaryFieldUnknown");

      expect(unused?.confidence).toEqual({
        level: "low",
        reasons: [
          "a has Lambda layers, and suss doesn't read their code, which can read the variable",
        ],
      });
      expect(unknown?.confidence).toBeUndefined();
    });

    it("gives an undeclared variable low confidence when a wrapper script may set it", () => {
      const findings = checkRuntimeConfig([
        functionIn("a", ["TABLE_NAME", "AWS_LAMBDA_EXEC_WRAPPER"]),
        handlerIn("a", "index.ts", ["TABLE_NAME", "API_KEY"]),
      ]);

      expect(findings.map((f) => f.kind)).toEqual(["boundaryFieldUnknown"]);
      expect(findings[0]?.confidence).toEqual({
        level: "low",
        reasons: [
          "a starts through the script in AWS_LAMBDA_EXEC_WRAPPER, which suss doesn't read and which can set variables",
        ],
      });
    });

    it("leaves out a read that needs an unset variable, unless a wrapper script may set that", () => {
      const load = handlerIn("a", "index.ts", ["TABLE_NAME", "API_KEY"]);
      const [transition] = load.transitions;
      const cached = handlerIn("a", "index.ts", ["CACHE"]).transitions[0];
      const needsApiKey: BehavioralSummary = {
        ...load,
        transitions: [transition, cached].flatMap((one, i) =>
          one === undefined
            ? []
            : [
                {
                  ...one,
                  id: `t${i}`,
                  conditions:
                    one === cached
                      ? [
                          {
                            type: "truthinessCheck" as const,
                            subject: {
                              type: "derived" as const,
                              from: {
                                type: "unresolved" as const,
                                sourceText: "process.env",
                              },
                              derivation: {
                                type: "propertyAccess" as const,
                                property: "API_KEY",
                              },
                            },
                            negated: false,
                          },
                        ]
                      : [],
                },
              ],
        ),
      };
      const reportedFor = (envVars: string[]) =>
        checkRuntimeConfig([functionIn("a", envVars), needsApiKey])
          .filter((f) => f.kind === "boundaryFieldUnknown")
          .map((f) => f.consumer.field);

      expect(reportedFor(["TABLE_NAME"])).toEqual(["API_KEY"]);
      expect(reportedFor(["TABLE_NAME", "API_KEY"])).toEqual(["CACHE"]);
      expect(reportedFor(["TABLE_NAME", "AWS_LAMBDA_EXEC_WRAPPER"])).toEqual([
        "API_KEY",
        "CACHE",
      ]);
    });

    describe("declared in a template's Globals", () => {
      it("gives a variable no function reads low confidence when one of them has layers", () => {
        const layered = withContract(
          withGlobals("b", ["TABLE_NAME", "DT_KEY"]),
          { hasLayers: true },
        );
        const findings = checkRuntimeConfig([
          withGlobals("a", ["TABLE_NAME", "DT_KEY"]),
          layered,
          handlerIn("a"),
          handlerIn("b"),
        ]);

        expect(findings.map((f) => f.confidence?.level)).toEqual(["low"]);
      });

      const withGlobals = (folder: string, envVars: string[]) =>
        makeRuntimeProvider({
          instanceName: folder,
          envVars,
          envVarSources: Object.fromEntries(
            envVars.map((name) => [name, "globals" as const]),
          ),
          codeScope: { kind: "codeUri", path: `functions/${folder}/` },
        });

      it("counts a variable that one function's language reads for the whole template", () => {
        const envVars = ["TABLE_NAME", "NODE_OPTIONS", "PYTHONUNBUFFERED"];
        expect(
          unusedIn([
            withGlobals("node", envVars),
            withGlobals("python", envVars),
            handlerIn("node"),
            handlerIn("python", "index.py"),
          ]),
        ).toEqual([]);
      });

      it("doesn't take a language's read as a sign that the template's code was read", () => {
        expect(
          unusedIn([
            withGlobals("elsewhere", ["LOG_LEVEL", "NODE_OPTIONS"]),
            handlerIn("a"),
          ]),
        ).toEqual([]);
      });
    });
  });

  describe("runtimes scoped by their handler entry's import closure", () => {
    const runtimeA = makeRuntimeProvider({
      instanceName: "fnA",
      envVars: ["A_TABLE"],
      codeScope: { kind: "codeUri", path: "src/", entry: "src/a" },
    });
    const runtimeB = makeRuntimeProvider({
      instanceName: "fnB",
      envVars: ["B_TABLE", "SHARED_SECRET"],
      codeScope: { kind: "codeUri", path: "src/", entry: "src/b" },
    });
    const entryA = makeCodeSummary({
      name: "aHandler",
      file: "src/a.ts",
      envReads: [],
      moduleImports: ["src/helperA.ts", "src/shared.ts"],
    });
    const entryB = makeCodeSummary({
      name: "bHandler",
      file: "src/b.ts",
      envReads: [],
      moduleImports: ["src/shared.ts"],
    });

    it("pairs a helper with the one runtime whose entry imports it", () => {
      const helperA = makeCodeSummary({
        name: "helperA",
        file: "src/helperA.ts",
        envReads: ["MISSING_VAR"],
      });
      const findings = checkRuntimeConfig([
        runtimeA,
        runtimeB,
        entryA,
        entryB,
        helperA,
      ]);
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(1);
      expect(unknown[0].sources).toEqual([expect.stringContaining("fnA")]);
      const unplaced = findings.filter((f) => f.kind === "runtimeScopeUnknown");
      expect(unplaced).toHaveLength(0);
    });

    it("pairs a file in both closures with both runtimes", () => {
      const shared = makeCodeSummary({
        name: "shared",
        file: "src/shared.ts",
        envReads: ["SHARED_SECRET"],
      });
      const findings = checkRuntimeConfig([
        runtimeA,
        runtimeB,
        entryA,
        entryB,
        shared,
      ]);
      // fnB supplies it; fnA does not, and the shared module loads in
      // both, so only fnA has the gap.
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(1);
      expect(unknown[0].sources).toEqual([expect.stringContaining("fnA")]);
    });

    it("stays quiet about an undeclared var the code reads with a fallback", () => {
      const helperA = makeCodeSummary({
        name: "helperA",
        file: "src/helperA.ts",
        envReads: ["MISSING_VAR"],
        defaulted: true,
      });
      const findings = checkRuntimeConfig([
        runtimeA,
        runtimeB,
        entryA,
        entryB,
        helperA,
      ]);
      expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
        [],
      );
    });

    it("keeps the unused accusation away from a var read outside every closure", () => {
      const orphan = makeCodeSummary({
        name: "orphan",
        file: "src/orphan.ts",
        envReads: ["A_TABLE"],
      });
      const findings = checkRuntimeConfig([
        runtimeA,
        runtimeB,
        entryA,
        entryB,
        orphan,
      ]);
      const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
      expect(unused.map((f) => f.description)).not.toContainEqual(
        expect.stringContaining("A_TABLE"),
      );
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown).toHaveLength(0);
    });

    it("does the same for a runtime that gives its handler's file and no directory", () => {
      const reading = (file: string, envReads: string[]) =>
        makeCodeSummary({ name: "lazy", file, envReads });
      const unusedWith = (...beside: BehavioralSummary[]) =>
        checkRuntimeConfig([
          makeRuntimeProvider({
            instanceName: "fnA",
            envVars: ["A_TABLE", "LEFTOVER"],
            codeScope: { kind: "unknown", entry: "src/a" },
          }),
          entryA,
          ...beside,
        ])
          .filter((f) => f.kind === "boundaryFieldUnused")
          .map((f) => f.description);

      expect(
        unusedWith(reading("src/helperA.ts", ["A_TABLE"])).join(),
      ).not.toContain("A_TABLE");
      expect(unusedWith(reading("src/loadedLater.ts", ["A_TABLE"]))).toEqual([
        expect.stringContaining("LEFTOVER"),
      ]);
    });
  });

  it("doesn't check a runtime that gives no code, even when a handler says it runs there", () => {
    const findings = checkRuntimeConfig([
      makeRuntimeProvider({
        instanceName: "EnqueueFn",
        envVars: ["ORDERS_URL", "READ_IN_A_HELPER"],
        codeScope: { kind: "unknown" },
        namesUnit: true,
      }),
      makeCodeSummary({
        name: "enqueueOrder",
        file: "src/orders.ts",
        envReads: ["ORDERS_URL"],
        runsInUnit: "EnqueueFn",
      }),
    ]);

    expect(findings.map((f) => f.kind)).toEqual(["runtimeScopeUnknown"]);
  });

  describe("a runtime whose entry file the run did not read", () => {
    // `main = ".build/worker.js"`: a build step writes the entry, and it
    // bundles code from outside the source that reads the variables.
    const runtime = makeRuntimeProvider({
      instanceName: "report-site",
      envVars: ["REPORT_BUCKET", "SITE_NAME", "BUILD_SLOT"],
      codeScope: {
        kind: "codeUri",
        path: "site/",
        entry: "site/.build/worker",
      },
    });
    const page = makeCodeSummary({
      name: "reportPage",
      file: "site/src/page.ts",
      envReads: ["SITE_NAME", "MISSING_VAR"],
    });

    it("says which variables went unchecked instead of calling them unused", () => {
      const findings = checkRuntimeConfig([runtime, page]);
      const unused = findings.filter((f) => f.kind === "boundaryFieldUnused");
      expect(unused).toHaveLength(1);
      expect(unused[0]?.severity).toBe("info");
      expect(unused[0]?.description).toBe(
        "report-site runs site/.build/worker, which is not among the files this run read, so whether it reads BUILD_SLOT and REPORT_BUCKET was not checked. A build step usually writes that file, and code it bundles from outside the source can read them.",
      );
    });

    it("still reports a read in the source the runtime does not supply", () => {
      const findings = checkRuntimeConfig([runtime, page]);
      const unknown = findings.filter((f) => f.kind === "boundaryFieldUnknown");
      expect(unknown.map((f) => f.description)).toEqual([
        expect.stringContaining("MISSING_VAR"),
      ]);
    });

    it("still calls a variable unused when the entry file was read and imports nothing", () => {
      const readRuntime = makeRuntimeProvider({
        instanceName: "report-job",
        envVars: ["REPORT_BUCKET"],
        codeScope: { kind: "codeUri", path: "jobs/", entry: "jobs/report" },
      });
      const job = makeCodeSummary({
        name: "handler",
        file: "jobs/report.ts",
        envReads: ["REPORT_REGION"],
      });
      const unused = checkRuntimeConfig([readRuntime, job]).filter(
        (f) => f.kind === "boundaryFieldUnused",
      );
      expect(unused.map((f) => f.severity)).toEqual(["warning"]);
    });

    it("says nothing when the source reads every variable", () => {
      const readsAll = makeCodeSummary({
        name: "reportPage",
        file: "site/src/page.ts",
        envReads: ["REPORT_BUCKET", "SITE_NAME", "BUILD_SLOT"],
      });
      expect(checkRuntimeConfig([runtime, readsAll])).toEqual([]);
    });
  });
});

describe("a runtime whose code reads its configuration off an argument", () => {
  it("tells the author to look where the code actually reads", () => {
    const deployableUnit = {
      deploymentTarget: "worker" as const,
      instanceName: "greeting-router",
    };
    const runtime: BehavioralSummary = {
      kind: "library",
      location: {
        file: "wrangler.toml",
        range: { start: 1, end: 1 },
        exportName: null,
      },
      identity: {
        name: "greeting-router",
        exportPath: null,
        boundaryBinding: runtimeConfigBinding({
          recognition: "wrangler",
          ...deployableUnit,
        }),
        deployableUnit,
      },
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata: withRuntimeContractMetadata(
        { codeScope: { kind: "codeUri", path: "src" } },
        { envVars: ["GREETING_TABLE"] },
      ),
    };

    const findings = checkRuntimeConfig([
      runtime,
      makeCodeSummary({
        name: "fetch",
        file: "src/index.ts",
        envReads: ["MISSING_ORIGIN"],
        callee: null,
      }),
    ]);

    const unprovided = findings.find((f) => f.kind === "boundaryFieldUnknown");
    expect(unprovided?.description).toContain("env.MISSING_ORIGIN read by");
    expect(unprovided?.description).not.toContain("process.env");

    const unused = findings.find((f) => f.kind === "boundaryFieldUnused");
    expect(unused?.description).toContain("reads env.GREETING_TABLE");
  });
});

describe("a read the source spelled its own way", () => {
  it("repeats the source's spelling, so a Python read is not described as process.env", () => {
    const findings = checkRuntimeConfig([
      makeRuntimeProvider({
        instanceName: "ApiFunction",
        envVars: [],
        codeScope: { kind: "codeUri", path: "src" },
      }),
      makeCodeSummary({
        name: "list_items",
        file: "src/app.py",
        envReads: ["ASSET_BUCKET"],
        callee: 'os.environ["ASSET_BUCKET"]',
      }),
    ]);

    const unprovided = findings.find((f) => f.kind === "boundaryFieldUnknown");
    expect(unprovided?.description).toContain(
      'os.environ["ASSET_BUCKET"] read by list_items',
    );
    expect(unprovided?.description).not.toContain("process.env");
  });

  it("spells unused variables from the template's declared runtime, defaulting to process.env", () => {
    const cases: Array<{ runtimeName?: string; expected: string }> = [
      { runtimeName: "python3.12", expected: 'os.environ["UNUSED_VAR"]' },
      { runtimeName: "ruby3.3", expected: 'ENV["UNUSED_VAR"]' },
      { runtimeName: "go1.x", expected: 'os.Getenv("UNUSED_VAR")' },
      { runtimeName: "nodejs22.x", expected: "process.env.UNUSED_VAR" },
      { runtimeName: "provided.al2023", expected: "process.env.UNUSED_VAR" },
      { expected: "process.env.UNUSED_VAR" },
    ];

    for (const c of cases) {
      const provider = makeRuntimeProvider({
        instanceName: "ApiFunction",
        envVars: ["USED_VAR", "UNUSED_VAR"],
        codeScope: { kind: "codeUri", path: "src" },
      });
      const runtime =
        c.runtimeName === undefined
          ? provider
          : withContract(provider, { runtime: c.runtimeName });
      const findings = checkRuntimeConfig([
        runtime,
        makeCodeSummary({
          name: "handler",
          file: "src/app.py",
          envReads: ["USED_VAR"],
        }),
      ]);
      const unused = findings.find((f) => f.kind === "boundaryFieldUnused");
      expect(unused?.description).toContain(`reads ${c.expected}.`);
    }
  });

  it("spells document-level unused variables in the document's runtime language, or plainly when runtimes mix", () => {
    const pyOnly = checkRuntimeConfig([
      withContract(
        makeRuntimeProvider({
          instanceName: "PyFn",
          envVars: ["USED_VAR", "GLOBAL_UNUSED"],
          envVarSources: { USED_VAR: "template", GLOBAL_UNUSED: "globals" },
          codeScope: { kind: "codeUri", path: "src" },
        }),
        { runtime: "python3.12" },
      ),
      makeCodeSummary({
        name: "handler",
        file: "src/app.py",
        envReads: ["USED_VAR"],
      }),
    ]);
    const pyUnused = pyOnly.find((f) => f.kind === "boundaryFieldUnused");
    expect(pyUnused?.description).toContain(
      'reads os.environ["GLOBAL_UNUSED"].',
    );
    expect(pyUnused?.description).not.toContain("process.env");

    const mixed = checkRuntimeConfig([
      withContract(
        makeRuntimeProvider({
          instanceName: "PyFn",
          envVars: ["USED_PY", "GLOBAL_UNUSED"],
          envVarSources: { USED_PY: "template", GLOBAL_UNUSED: "globals" },
          codeScope: { kind: "codeUri", path: "py" },
        }),
        { runtime: "python3.12" },
      ),
      withContract(
        makeRuntimeProvider({
          instanceName: "NodeFn",
          envVars: ["USED_NODE", "GLOBAL_UNUSED"],
          envVarSources: { USED_NODE: "template", GLOBAL_UNUSED: "globals" },
          codeScope: { kind: "codeUri", path: "node" },
        }),
        { runtime: "nodejs22.x" },
      ),
      makeCodeSummary({
        name: "pyHandler",
        file: "py/app.py",
        envReads: ["USED_PY"],
      }),
      makeCodeSummary({
        name: "nodeHandler",
        file: "node/app.ts",
        envReads: ["USED_NODE"],
      }),
    ]);
    const mixedUnused = mixed.find((f) => f.kind === "boundaryFieldUnused");
    expect(mixedUnused?.description).toContain("reads GLOBAL_UNUSED.");
    expect(mixedUnused?.description).not.toContain("process.env");
  });
});

describe("what runtime-config pairing takes for granted", () => {
  it("reads every config-read effect as an environment variable, whatever protocol its binding states", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "checkout",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src/checkout/" },
    });
    const code = makeCodeSummary({
      name: "checkoutHandler",
      file: "src/checkout/index.ts",
      envReads: ["SECRETS_MANAGER_KEY"],
    });
    const [transition] = code.transitions;
    code.transitions = [
      {
        ...transition,
        effects: transition.effects.map((effect) =>
          effect.type === "interaction"
            ? {
                ...effect,
                binding: storageBinding({
                  recognition: "test",
                  storageSystem: "aws.secretsmanager",
                  scope: "default",
                  container: "app/secrets",
                  accessPath: null,
                }),
              }
            : effect,
        ),
      },
    ];

    const unprovided = checkRuntimeConfig([runtime, code]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(unprovided).toHaveLength(1);
    expect(unprovided[0]?.severity).toBe("error");
    expect(unprovided[0]?.description).toContain("SECRETS_MANAGER_KEY");
  });

  it("compares a variable by its name and never by the value behind it", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "checkout",
      envVars: ["DATABASE_URL"],
      codeScope: { kind: "codeUri", path: "src/checkout/" },
    });
    const code = makeCodeSummary({
      name: "checkoutHandler",
      file: "src/checkout/index.ts",
      envReads: ["DATABASE_URL"],
    });

    expect(checkRuntimeConfig([runtime, code])).toEqual([]);
  });
});

describe("runtimeReads", () => {
  it("gives each runtime the reads of the code that runs in it", () => {
    const checkout = makeRuntimeProvider({
      instanceName: "checkout",
      envVars: ["DATABASE_URL"],
      codeScope: { kind: "codeUri", path: "src/checkout/" },
    });
    const batch = makeRuntimeProvider({
      instanceName: "batch",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src/batch/" },
    });
    const code = makeCodeSummary({
      name: "checkoutHandler",
      file: "src/checkout/index.ts",
      envReads: ["DATABASE_URL", "STRIPE_API_KEY"],
    });

    const reads = runtimeReads([checkout, batch, code]).map((one) => ({
      runtime: one.runtime.identity.name,
      names: one.reads.map((read) => read.name),
    }));

    expect(reads).toEqual([
      { runtime: "checkout", names: ["DATABASE_URL", "STRIPE_API_KEY"] },
      { runtime: "batch", names: [] },
    ]);
  });

  it("gives a read in a file two runtimes' directories contain to neither", () => {
    const first = makeRuntimeProvider({
      instanceName: "first",
      envVars: [],
      codeScope: { kind: "codeUri", path: "" },
    });
    const second = makeRuntimeProvider({
      instanceName: "second",
      envVars: [],
      codeScope: { kind: "codeUri", path: "" },
    });
    const shared = makeCodeSummary({
      name: "logLevel",
      file: "src/config.ts",
      envReads: ["LOG_LEVEL"],
    });

    expect(
      runtimeReads([first, second, shared]).flatMap((one) => one.reads),
    ).toEqual([]);
  });
});

/** Two Lambdas whose handlers both import `src/lib/flags.ts`, built from one directory. */
function twoHandlersAndAHelper(opts: {
  helperKind?: BehavioralSummary["kind"];
  /** How the first handler calls the helper: settled, through a table, or not at all. */
  firstCalls: "settled" | "possible" | "none";
}) {
  const runtimes = ["orders", "billing"].map((name) =>
    makeRuntimeProvider({
      instanceName: name,
      envVars: [],
      namesUnit: true,
      codeScope: {
        kind: "codeUri",
        path: "",
        entry: `src/handlers/${name}`,
      },
    }),
  );
  const helper = {
    ...makeCodeSummary({
      name: "flagEnabled",
      file: "src/lib/flags.ts",
      envReads: ["FLAG_TABLE"],
    }),
    kind: opts.helperKind ?? "library",
  } satisfies BehavioralSummary;
  const handlers = ["orders", "billing"].map((name) =>
    makeCodeSummary({
      name: `${name}Handler`,
      file: `src/handlers/${name}.ts`,
      envReads: [],
      runsInUnit: name,
      moduleImports: ["src/lib/flags.ts"],
    }),
  );
  const call = {
    type: "invocation" as const,
    callee: "flagEnabled",
    args: [],
    async: false,
  };
  const [first] = handlers;
  if (first !== undefined && opts.firstCalls !== "none") {
    first.transitions[0]?.effects.push(
      opts.firstCalls === "settled"
        ? { ...call, summary: summaryIdentifier(helper) }
        : { ...call, possibleSummaries: [summaryIdentifier(helper)] },
    );
  }
  return [...runtimes, ...handlers, helper];
}

function unknownVariables(summaries: BehavioralSummary[]): string[] {
  return checkRuntimeConfig(summaries)
    .filter((f) => f.kind === "boundaryFieldUnknown")
    .map((f) => f.description);
}

describe("charging a read to the runtimes whose calls reach it", () => {
  it("charges a helper's read only to the handler that calls it", () => {
    const findings = checkRuntimeConfig(
      twoHandlersAndAHelper({ firstCalls: "settled" }),
    ).filter((f) => f.kind === "boundaryFieldUnknown");
    expect(findings.map((f) => f.sources)).toEqual([["template.yaml::orders"]]);
  });

  it("lists the read as unchecked for a handler that loads the file and never calls it", () => {
    const unchecked: UncheckedRead[] = [];
    checkRuntimeConfig(
      twoHandlersAndAHelper({ firstCalls: "settled" }),
      undefined,
      undefined,
      unchecked,
    );
    expect(unchecked).toEqual([
      {
        runtime: "template.yaml::billing",
        reader: "src/lib/flags.ts::flagEnabled",
        variable: "FLAG_TABLE",
        reason: "notReached",
      },
    ]);
  });

  it("charges nothing through a call that takes its function from a table, and says so", () => {
    const summaries = twoHandlersAndAHelper({ firstCalls: "possible" });
    const unchecked: UncheckedRead[] = [];
    const findings = checkRuntimeConfig(
      summaries,
      undefined,
      undefined,
      unchecked,
    ).filter((f) => f.kind === "boundaryFieldUnknown");
    expect(findings).toEqual([]);
    expect(unchecked.map((one) => `${one.runtime} ${one.reason}`)).toEqual([
      "template.yaml::orders possibleCall",
      "template.yaml::billing notReached",
    ]);
  });

  it("charges a unit a framework runs from a file the runtime loads, with no call to it", () => {
    const findings = unknownVariables(
      twoHandlersAndAHelper({ helperKind: "handler", firstCalls: "none" }),
    );
    expect(findings).toHaveLength(2);
  });

  it("charges a file's load-time read to every runtime that loads the file", () => {
    const summaries = twoHandlersAndAHelper({ firstCalls: "none" }).map(
      (summary) =>
        summary.identity.name === "flagEnabled"
          ? { ...summary, kind: "module-init" as const }
          : summary,
    );
    expect(unknownVariables(summaries)).toHaveLength(2);
  });

  it("starts at the function the template's entryExport says, when no pack stamped a handler", () => {
    const runtime = makeRuntimeProvider({
      instanceName: "reports",
      envVars: [],
      codeScope: { kind: "codeUri", path: "", entry: "src/reports" },
    });
    const scope = runtime.metadata?.codeScope as Record<string, unknown>;
    scope.entryExport = "Reports::Nightly.run";
    const run = {
      ...makeCodeSummary({
        name: "Reports::Nightly.run",
        file: "src/reports.rb",
        envReads: ["REPORTS_BUCKET"],
      }),
      kind: "library",
    } satisfies BehavioralSummary;
    const cleanup = makeCodeSummary({
      name: "Reports::Nightly.cleanup",
      file: "src/reports.rb",
      envReads: ["CLEANUP_BUCKET"],
    });
    const other = {
      ...cleanup,
      kind: "library",
      location: { ...cleanup.location, range: { start: 30, end: 40 } },
    } satisfies BehavioralSummary;
    expect(unknownVariables([runtime, run, other])).toEqual([
      expect.stringContaining("REPORTS_BUCKET"),
    ]);
  });
});

/** Functions whose handlers each call `loadOrders`, which reads TABLE_NAME, and declare nothing. */
function functionsReaching(names: string[]): BehavioralSummary[] {
  const loadOrders = makeCodeSummary({
    name: "loadOrders",
    file: "src/lib/orders.ts",
    envReads: ["TABLE_NAME"],
  });
  const loadOrdersKind = { ...loadOrders, kind: "library" as const };
  return [
    loadOrdersKind,
    ...names.flatMap((name) => {
      const handler = makeCodeSummary({
        name: `${name}Handler`,
        file: `src/handlers/${name}.ts`,
        envReads: [],
        runsInUnit: name,
        moduleImports: ["src/lib/orders.ts"],
      });
      handler.transitions[0]?.effects.push({
        type: "invocation",
        callee: "loadOrders",
        args: [],
        async: false,
        summary: summaryIdentifier(loadOrdersKind),
      });
      return [
        makeRuntimeProvider({
          instanceName: name,
          envVars: [],
          namesUnit: true,
          codeScope: {
            kind: "codeUri",
            path: "",
            entry: `src/handlers/${name}`,
          },
        }),
        handler,
      ];
    }),
  ];
}

describe("one finding per read", () => {
  const unknownOf = (summaries: BehavioralSummary[]) =>
    checkAll(summaries).findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );

  it("reports a read three functions run once, with the functions in its sources", () => {
    const [finding, ...more] = unknownOf(
      functionsReaching(["ListOrders", "GetOrder", "ArchiveOrder"]),
    );
    expect(more).toEqual([]);
    expect(finding?.sources).toEqual([
      "template.yaml::ArchiveOrder",
      "template.yaml::GetOrder",
      "template.yaml::ListOrders",
    ]);
    expect(finding?.consumer).toMatchObject({
      summary: "src/lib/orders.ts::loadOrders",
      field: "TABLE_NAME",
    });
    expect(finding?.boundary.semantics).toEqual({ name: "runtime-config" });
    expect(finding?.description).not.toContain("ListOrders");
  });

  it("gives the read the same identity when a branch adds a function that runs it", () => {
    const before = unknownOf(functionsReaching(["ListOrders", "GetOrder"]));
    const after = unknownOf(
      functionsReaching(["AuditOrders", "ListOrders", "GetOrder"]),
    );
    expect(after.map(findingIdentity)).toEqual(before.map(findingIdentity));
  });

  it("is silenced by a rule naming the read's summary and variable", () => {
    const findings = unknownOf(functionsReaching(["ListOrders", "GetOrder"]));
    const kept = applySuppressions(findings, [
      {
        kind: "boundaryFieldUnknown",
        consumer: {
          summary: "src/lib/orders.ts::loadOrders",
          field: "TABLE_NAME",
        },
        reason: "read only on a path the deployed functions never take",
        effect: "hide",
        scope: "narrow",
      },
    ]);
    expect(kept).toEqual([]);
  });
});

describe("command-line arguments (process.argv)", () => {
  function summaryWithConfigReads(
    reads: Array<{ name: string; callee?: string }>,
  ): BehavioralSummary {
    return {
      kind: "handler",
      location: {
        file: "src/cli.ts",
        range: { start: 1, end: 10 },
        exportName: "handler",
      },
      identity: {
        name: "handler",
        exportPath: null,
        boundaryBinding: null,
      },
      inputs: [],
      transitions: [
        {
          id: "t1",
          conditions: [],
          output: { type: "void" },
          effects: reads.map(({ name, callee }) => ({
            type: "interaction" as const,
            binding: runtimeConfigBinding({
              recognition: "@suss/runtime-node",
            }),
            ...(callee === undefined ? {} : { callee }),
            interaction: {
              class: "config-read" as const,
              name,
              defaulted: false,
            },
          })),
          location: { start: 1, end: 10 },
          isDefault: true,
        },
      ],
      gaps: [],
      confidence: { source: "inferred_static", level: "high" },
    };
  }

  it("skips process.argv, aliased argv, and indexed argv[N] reads during env-var pairing", () => {
    const provider = makeRuntimeProvider({
      instanceName: "Fn",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src", entry: "src/cli" },
    });
    const code = summaryWithConfigReads([
      { name: "argv", callee: "process.argv" },
      { name: "argv[2]", callee: "process.argv[2]" },
      { name: "argv", callee: "argv" },
      { name: "argv", callee: "proc.argv" },
    ]);
    const findings = checkRuntimeConfig([provider, code]);
    expect(findings.filter((f) => f.kind === "boundaryFieldUnknown")).toEqual(
      [],
    );
  });

  it("still checks an actual environment variable named argv", () => {
    const provider = makeRuntimeProvider({
      instanceName: "Fn",
      envVars: [],
      codeScope: { kind: "codeUri", path: "src", entry: "src/cli" },
    });
    const code = summaryWithConfigReads([
      { name: "argv", callee: "process.env.argv" },
      { name: "argv", callee: "env.argv" },
      { name: "argv" },
    ]);
    const findings = checkRuntimeConfig([provider, code]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(findings).toHaveLength(3);
  });

  it("lowers boundaryFieldUnknown when the runtime provider has low confidence", () => {
    const provider: BehavioralSummary = {
      ...makeRuntimeProvider({
        instanceName: "Fn",
        envVars: [],
        codeScope: { kind: "codeUri", path: "src", entry: "src/cli" },
      }),
      confidence: {
        source: "declared",
        level: "low",
        reason: "the service loads plugins",
      },
    };
    const code = summaryWithConfigReads([
      { name: "SECRET", callee: "process.env.SECRET" },
    ]);
    const [finding] = checkRuntimeConfig([provider, code]).filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(finding?.confidence).toEqual({
      level: "low",
      reasons: [
        "suss read template.yaml::Fn with low confidence: the service loads plugins",
      ],
    });
  });
});
