import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  functionCallBinding,
  restBinding,
  runtimeConfigBinding,
  storageBinding,
} from "@suss/behavioral-ir";

import { check, checkDir, checkDirectory, renderFindings } from "./check.js";
import { CHECK_EXIT_CODES } from "./checkOutcome.js";
import { runCli } from "./run.js";

import type {
  BehavioralSummary,
  Finding,
  Predicate,
} from "@suss/behavioral-ir";

function transition(
  id: string,
  opts: {
    statusCode?: number;
    conditionStatus?: number;
    isDefault?: boolean;
    /** The response gets a record body with these fields. */
    bodyFields?: string[];
    /** The branch reads these fields off the response body. */
    readsBodyFields?: string[];
  } = {},
): BehavioralSummary["transitions"][number] {
  const conditions =
    opts.conditionStatus !== undefined
      ? [
          {
            type: "comparison" as const,
            left: {
              type: "derived" as const,
              from: {
                type: "dependency" as const,
                name: "fetch",
                accessChain: [],
              },
              derivation: {
                type: "propertyAccess" as const,
                property: "status",
              },
            },
            op: "eq" as const,
            right: {
              type: "literal" as const,
              value: opts.conditionStatus,
            },
          },
        ]
      : [];
  const body =
    opts.bodyFields !== undefined
      ? {
          type: "record" as const,
          properties: Object.fromEntries(
            opts.bodyFields.map((field) => [field, { type: "text" as const }]),
          ),
        }
      : null;
  const expectedInput =
    opts.readsBodyFields !== undefined
      ? {
          type: "record" as const,
          properties: {
            body: {
              type: "record" as const,
              properties: Object.fromEntries(
                opts.readsBodyFields.map((field) => [
                  field,
                  { type: "unknown" as const },
                ]),
              ),
            },
          },
        }
      : undefined;
  return {
    id,
    conditions,
    output:
      opts.statusCode !== undefined
        ? {
            type: "response",
            statusCode: { type: "literal", value: opts.statusCode },
            body,
            headers: {},
          }
        : { type: "return", value: null },
    effects: [],
    location: { start: 1, end: 10 },
    isDefault: opts.isDefault ?? false,
    ...(expectedInput !== undefined ? { expectedInput } : {}),
  };
}

function provider(
  name: string,
  transitions: BehavioralSummary["transitions"],
): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `src/handlers/${name}.ts`,
      range: { start: 1, end: 50 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "ts-rest",
        method: "GET",
        path: `/${name}`,
      }),
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function consumer(
  name: string,
  transitions: BehavioralSummary["transitions"],
): BehavioralSummary {
  return {
    kind: "client",
    location: {
      file: `src/ui/${name}.ts`,
      range: { start: 1, end: 30 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: functionCallBinding({
        transport: "http",
        recognition: "fetch",
      }),
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("check CLI command", () => {
  let tmpDir: string;
  let providerPath: string;
  let consumerPath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-check-"));
    providerPath = path.join(tmpDir, "provider.json");
    consumerPath = path.join(tmpDir, "consumer.json");
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function captureStdout(fn: () => void): string {
    const chunks: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      chunks.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      fn();
    } finally {
      process.stdout.write = orig;
    }
    return chunks.join("");
  }

  it("emits zero findings when provider and consumer agree", () => {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
          transition("t-404", { statusCode: 404 }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-404", { conditionStatus: 404 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => {
      const result = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
      });
      expect(result.findings).toEqual([]);
      expect(result.hasErrors).toBe(false);
    });
    expect(output).toContain("No findings");
  });

  it("reports deadConsumerBranch when consumer expects a status the provider cannot produce", () => {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-410", { conditionStatus: 410 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const result = check({
      providerFile: providerPath,
      consumerFile: consumerPath,
      output: path.join(tmpDir, "findings.txt"),
    });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].kind).toBe("deadConsumerBranch");
    expect(result.findings[0].severity).toBe("warning");
    expect(result.hasErrors).toBe(false);
  });

  it("hasErrors is true when any finding has error severity", () => {
    // The 200 body has only "name"; the consumer's 200 branch reads
    // "email", so the body check reports an error-severity finding.
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", {
            statusCode: 200,
            isDefault: true,
            bodyFields: ["name"],
          }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-200", {
            conditionStatus: 200,
            readsBodyFields: ["email"],
          }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    captureStdout(() => {
      const result = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
      });
      expect(result.hasErrors).toBe(true);
      const errors = result.findings.filter((f) => f.severity === "error");
      expect(errors.map((f) => f.kind)).toContain("misreadProviderResponse");
    });
  });

  it("--json writes structured JSON to stdout", () => {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-410", { conditionStatus: 410 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => {
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        json: true,
      });
    });
    const parsed = JSON.parse(output) as unknown;
    expect(Array.isArray(parsed)).toBe(true);
    expect(parsed).toHaveLength(1);
    expect((parsed as Array<{ kind: string }>)[0].kind).toBe(
      "deadConsumerBranch",
    );
  });

  it("-o output writes findings to the given file and skips stdout", () => {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-410", { conditionStatus: 410 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );
    const outPath = path.join(tmpDir, "findings.json");

    const stdout = captureStdout(() => {
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        json: true,
        output: outPath,
      });
    });
    expect(stdout).toBe("");
    const onDisk = JSON.parse(fs.readFileSync(outPath, "utf-8"));
    expect(onDisk).toHaveLength(1);
    expect(onDisk[0].kind).toBe("deadConsumerBranch");
  });

  it("throws on missing provider file", () => {
    fs.writeFileSync(consumerPath, JSON.stringify([]));
    expect(() =>
      check({
        providerFile: path.join(tmpDir, "does-not-exist.json"),
        consumerFile: consumerPath,
      }),
    ).toThrow("No file at");
  });

  it("throws with parse issues when summary JSON is not an array", () => {
    fs.writeFileSync(providerPath, JSON.stringify({ not: "an array" }));
    fs.writeFileSync(consumerPath, JSON.stringify([]));
    expect(() =>
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
      }),
    ).toThrow(/could not read/);
  });

  it("throws with parse issues when a summary element is malformed", () => {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([{ kind: "handler" /* missing required fields */ }]),
    );
    fs.writeFileSync(consumerPath, JSON.stringify([]));
    expect(() =>
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
      }),
    ).toThrow(/could not read/);
  });

  it("keeps a finding on a side read with low confidence at its severity, with the reason, and filters it out with --confidence high", () => {
    const prov = provider("getUser", [
      transition("t-200", { statusCode: 200, isDefault: true }),
    ]);
    prov.confidence = {
      source: "inferred_static",
      level: "low",
      reason: "one of its returns matches nothing its pack reads",
    };
    const cons = consumer("UserPage", [
      transition("ct-410", { conditionStatus: 410 }),
      transition("ct-default", { isDefault: true }),
    ]);

    fs.writeFileSync(providerPath, JSON.stringify([prov]));
    fs.writeFileSync(consumerPath, JSON.stringify([cons]));

    let unfiltered: ReturnType<typeof check> | undefined;
    const output = captureStdout(() => {
      unfiltered = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        failOn: "warning",
      });
    });
    let filtered: ReturnType<typeof check> | undefined;
    const filteredOutput = captureStdout(() => {
      filtered = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        failOn: "warning",
        confidence: "high",
      });
    });

    expect(output).toContain("[WARNING] deadConsumerBranch");
    expect(output).toContain(
      `  confidence: low, because suss read ${prov.location.file}::getUser with low confidence: one of its returns matches nothing its pack reads`,
    );
    expect(output).toContain(
      "1 finding: 0 error, 1 warning (1 low confidence), 0 info",
    );
    expect(unfiltered?.hasErrors).toBe(true);
    expect(filteredOutput).toContain(
      "Left out 1 low-confidence finding because of --confidence high.",
    );
    expect(filtered?.hasErrors).toBe(false);
  });

  it("human output does not annotate when both sides are high confidence", () => {
    // Sanity check: high confidence is the default, no noise in output.
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-410", { conditionStatus: 410 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );
    const output = captureStdout(() => {
      check({ providerFile: providerPath, consumerFile: consumerPath });
    });
    expect(output).not.toMatch(/confidence:/);
  });

  // ---------------------------------------------------------------------
  // .sussignore: suppression
  // ---------------------------------------------------------------------

  function writeDeadBranchScenario() {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-410", { conditionStatus: 410 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );
  }

  /** A pair that disagrees on both sides at once. */
  function writeTwoSidedScenario() {
    fs.writeFileSync(
      providerPath,
      JSON.stringify([
        provider("getUser", [
          transition("t-200", { statusCode: 200, isDefault: true }),
          transition("t-410", { statusCode: 410 }),
        ]),
      ]),
    );
    fs.writeFileSync(
      consumerPath,
      JSON.stringify([
        consumer("UserPage", [
          transition("ct-409", { conditionStatus: 409 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );
  }

  it("prints a rule that names the side the finding's transition sits on", () => {
    writeTwoSidedScenario();
    const output = captureStdout(() => {
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        all: true,
      });
    });
    expect(output).toContain('provider: { transitionId: "t-410" }');
    expect(output).toContain('consumer: { transitionId: "ct-409" }');
  });

  it("silences the finding whose printed rule was copied, and only that one", () => {
    writeTwoSidedScenario();
    const ignore = path.join(tmpDir, ".sussignore.yml");
    fs.writeFileSync(
      ignore,
      [
        "version: 1",
        "rules:",
        "  - kind: unhandledProviderCase",
        '    boundary: "GET /getUser"',
        '    provider: { transitionId: "t-410" }',
        "    reason: the caller retries anything unexpected",
      ].join("\n"),
    );

    captureStdout(() => {
      const result = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: ignore,
      });
      const suppressed = result.findings.filter(
        (f) => f.suppressed !== undefined,
      );
      expect(suppressed).toHaveLength(1);
      expect(suppressed[0].kind).toBe("unhandledProviderCase");
      expect(
        result.findings.some(
          (f) => f.kind === "deadConsumerBranch" && f.suppressed === undefined,
        ),
      ).toBe(true);
    });
  });

  it("stops offering a rule for a finding that a rule already covers", () => {
    writeTwoSidedScenario();
    const ignore = path.join(tmpDir, ".sussignore.yml");
    fs.writeFileSync(
      ignore,
      [
        "version: 1",
        "rules:",
        "  - kind: unhandledProviderCase",
        '    provider: { transitionId: "t-410" }',
        "    reason: the caller retries anything unexpected",
      ].join("\n"),
    );

    const output = captureStdout(() => {
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: ignore,
        all: true,
      });
    });
    expect(output).not.toContain('provider: { transitionId: "t-410" }');
    expect(output).toContain('consumer: { transitionId: "ct-409" }');
  });

  it("marks a suppressed finding and excludes it from the failure threshold", () => {
    writeDeadBranchScenario();
    fs.writeFileSync(
      path.join(tmpDir, ".sussignore.yml"),
      [
        "version: 1",
        "rules:",
        "  - kind: deadConsumerBranch",
        "    boundary: GET /getUser",
        "    reason: consumer retries 410 via middleware",
      ].join("\n"),
    );

    const output = captureStdout(() => {
      const result = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: path.join(tmpDir, ".sussignore.yml"),
        failOn: "warning",
      });
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].suppressed).toEqual({
        reason: "consumer retries 410 via middleware",
        effect: "mark",
      });
      // Marked findings are excluded from --fail-on warning
      expect(result.hasErrors).toBe(false);
    });
    expect(output).toMatch(/suppressed \(mark\): consumer retries 410/);
    expect(output).toMatch(/WARNING, suppressed/);
  });

  it("hides a suppressed finding with effect=hide from the output entirely", () => {
    writeDeadBranchScenario();
    fs.writeFileSync(
      path.join(tmpDir, ".sussignore.yml"),
      [
        "version: 1",
        "rules:",
        "  - kind: deadConsumerBranch",
        "    boundary: GET /getUser",
        "    effect: hide",
        "    reason: legacy quirk",
      ].join("\n"),
    );

    const output = captureStdout(() => {
      const result = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: path.join(tmpDir, ".sussignore.yml"),
      });
      expect(result.findings).toEqual([]);
    });
    expect(output).toMatch(/No findings/);
  });

  it("downgrades severity when effect=downgrade and retains threshold participation", () => {
    writeDeadBranchScenario();
    fs.writeFileSync(
      path.join(tmpDir, ".sussignore.yml"),
      [
        "version: 1",
        "rules:",
        "  - kind: deadConsumerBranch",
        "    boundary: GET /getUser",
        "    effect: downgrade",
        "    reason: not blocking, still watch",
      ].join("\n"),
    );

    const output = captureStdout(() => {
      const result = check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: path.join(tmpDir, ".sussignore.yml"),
        failOn: "info",
      });
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0].severity).toBe("info");
      expect(result.findings[0].suppressed?.originalSeverity).toBe("warning");
      // downgrade DOES count at its post-downgrade severity;
      // fail-on=info catches it
      expect(result.hasErrors).toBe(true);
    });
    expect(output).toMatch(/downgraded from WARNING/);
  });

  it("auto-discovers .sussignore.yml next to the cwd when no --sussignore override", () => {
    writeDeadBranchScenario();
    fs.writeFileSync(
      path.join(tmpDir, ".sussignore.yml"),
      [
        "version: 1",
        "rules:",
        "  - kind: deadConsumerBranch",
        "    boundary: GET /getUser",
        "    effect: hide",
        "    reason: auto-discovery works",
      ].join("\n"),
    );

    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const result = captureStdout(() => {
        const r = check({
          providerFile: providerPath,
          consumerFile: consumerPath,
        });
        expect(r.findings).toEqual([]);
        return r;
      });
      expect(result).toMatch(/No findings/);
    } finally {
      process.chdir(origCwd);
    }
  });

  it("--no-suppressions skips the .sussignore even if one exists", () => {
    writeDeadBranchScenario();
    fs.writeFileSync(
      path.join(tmpDir, ".sussignore.yml"),
      [
        "version: 1",
        "rules:",
        "  - kind: deadConsumerBranch",
        "    boundary: GET /getUser",
        "    effect: hide",
        "    reason: would hide if applied",
      ].join("\n"),
    );

    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      captureStdout(() => {
        const r = check({
          providerFile: providerPath,
          consumerFile: consumerPath,
          noSuppressions: true,
        });
        expect(r.findings).toHaveLength(1);
        expect(r.findings[0].suppressed).toBeUndefined();
      });
    } finally {
      process.chdir(origCwd);
    }
  });

  it("throws when .sussignore has rules with invalid shape", () => {
    writeDeadBranchScenario();
    fs.writeFileSync(
      path.join(tmpDir, ".sussignore.yml"),
      [
        "version: 1",
        "rules:",
        // narrow-scope rule with only kind → invalid
        "  - kind: deadConsumerBranch",
        "    reason: too broad",
      ].join("\n"),
    );
    expect(() =>
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: path.join(tmpDir, ".sussignore.yml"),
      }),
    ).toThrow(/narrow-scope/);
  });

  it("throws when --sussignore points at a missing file", () => {
    writeDeadBranchScenario();
    expect(() =>
      check({
        providerFile: providerPath,
        consumerFile: consumerPath,
        sussignore: path.join(tmpDir, "does-not-exist.yml"),
      }),
    ).toThrow(/Suppressions file not found/);
  });
});

// ---------------------------------------------------------------------------
// checkDir: automatic boundary pairing
// ---------------------------------------------------------------------------

function providerWithRoute(
  name: string,
  method: string,
  routePath: string,
  transitions: BehavioralSummary["transitions"],
): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `src/handlers/${name}.ts`,
      range: { start: 1, end: 50 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "ts-rest",
        method,
        path: routePath,
      }),
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function openapiDocument(
  method: string,
  routePath: string,
  statuses: number[],
): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: "openapi:openapi.yaml",
      range: { start: 0, end: 0 },
      exportName: null,
    },
    identity: {
      name: `${method} ${routePath}`,
      exportPath: null,
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "openapi",
        method,
        path: routePath,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "derived", level: "high" },
    metadata: {
      http: {
        declaredContract: {
          framework: "openapi",
          provenance: "derived",
          responses: statuses.map((statusCode) => ({ statusCode })),
        },
      },
    },
  };
}

function consumerWithRoute(
  name: string,
  method: string,
  routePath: string,
  transitions: BehavioralSummary["transitions"],
): BehavioralSummary {
  return {
    kind: "client",
    location: {
      file: `src/ui/${name}.ts`,
      range: { start: 1, end: 30 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "fetch",
        method,
        path: routePath,
      }),
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("checkDir", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-checkdir-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function captureStdout(fn: () => void): string {
    const chunks: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      chunks.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    try {
      fn();
    } finally {
      process.stdout.write = orig;
    }
    return chunks.join("");
  }

  it("says which declared artifact a run left unread", () => {
    // A provider on its own, so the boundary pairs with nothing, and a
    // suss.json saying the project declares a schema nobody read.
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "suss.json"),
      JSON.stringify({
        version: 1,
        read: [
          { kind: "contract", from: "prisma", file: "prisma/schema.prisma" },
        ],
      }),
    );

    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const output = captureStdout(() => checkDir({ dir: tmpDir }));
      expect(output).toContain("1 artifact this project declares was not read");
      expect(output).toContain(
        "suss contract --from prisma prisma/schema.prisma",
      );
    } finally {
      process.chdir(origCwd);
    }
  });

  it("says nothing about an artifact the run did read", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "suss.json"),
      JSON.stringify({
        version: 1,
        read: [
          { kind: "contract", from: "prisma", file: "src/handlers/getUser.ts" },
        ],
      }),
    );

    const origCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const output = captureStdout(() => checkDir({ dir: tmpDir }));
      expect(output).not.toContain("was not read");
    } finally {
      process.chdir(origCwd);
    }
  });

  it("pairs provider and consumer from separate files by method+path", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
          transition("t-404", { statusCode: 404 }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "consumer.json"),
      JSON.stringify([
        consumerWithRoute("UserPage", "GET", "/users/:id", [
          transition("ct-404", { conditionStatus: 404 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => {
      const result = checkDir({ dir: tmpDir });
      expect(result.findings).toEqual([]);
      expect(result.hasErrors).toBe(false);
      expect(result.result.pairs).toHaveLength(1);
      expect(result.result.pairs[0].key).toBe("GET /users/{id}");
    });
    expect(output).toContain("Compared 1 boundary");
    expect(output).toContain("No findings");
  });

  it("says when two files claim the same boundary", () => {
    // suss tells HTTP boundaries apart by method and path alone, so two
    // services that both serve GET /users look like one, and whoever
    // calls either gets compared against both.
    for (const service of ["svc-a", "svc-b"]) {
      fs.writeFileSync(
        path.join(tmpDir, `${service}.json`),
        JSON.stringify([
          providerWithRoute(`${service}Handler`, "GET", "/users", [
            transition(`${service}-200`, { statusCode: 200, isDefault: true }),
          ]),
        ]),
      );
    }

    const output = captureStdout(() => {
      checkDir({ dir: tmpDir });
    });
    expect(output).toContain("claimed by more than one file");
    expect(output).toContain("GET /users");
    expect(output).toContain("svc-a.json and svc-b.json");
    expect(output).toContain("was\n  compared against both.");
    expect(output).not.toContain("ambiguousProvider");
  });

  it("says a client outside two named services sharing a route is compared with neither", () => {
    for (const service of ["svc-a", "svc-b"]) {
      const handler = providerWithRoute(`${service}Handler`, "GET", "/users", [
        transition(`${service}-200`, { statusCode: 200, isDefault: true }),
      ]);
      handler.location = { ...handler.location, workspace: service };
      fs.writeFileSync(
        path.join(tmpDir, `${service}.json`),
        JSON.stringify([handler]),
      );
    }

    const output = captureStdout(() => {
      checkDir({ dir: tmpDir, allowEmpty: true });
    });
    expect(output).toContain("svc-a.json and svc-b.json");
    expect(output).toContain(
      "A client inside one of these\n  services is compared with its own service's route.",
    );
    expect(output).toContain("gets an ambiguousProvider warning");
    expect(output).not.toContain("compared against both");
  });

  describe("a route a deployment template declares for a handler", () => {
    function handler(): BehavioralSummary {
      const code = providerWithRoute(
        "GetUserFunction.handler",
        "GET",
        "/users",
        [transition("t-200", { statusCode: 200, isDefault: true })],
      );
      return {
        ...code,
        identity: {
          ...code.identity,
          deployableUnit: {
            deploymentTarget: "lambda",
            instanceName: "GetUserFunction",
          },
        },
      };
    }

    function gateway(functionLogicalId: string): BehavioralSummary {
      const declared = providerWithRoute(
        "GetUserFunction:Get",
        "GET",
        "/users",
        [transition("t-502", { statusCode: 502 })],
      );
      return {
        ...declared,
        metadata: {
          http: {
            implementingHandler: {
              handler: "src/getUser.handler",
              modulePath: "src/getUser",
              exportName: "handler",
              functionLogicalId,
            },
          },
        },
      };
    }

    function claimed(declared: BehavioralSummary): string {
      fs.writeFileSync(
        path.join(tmpDir, "0-extract.json"),
        JSON.stringify([handler()]),
      );
      fs.writeFileSync(
        path.join(tmpDir, "1-contract.json"),
        JSON.stringify([declared]),
      );
      return captureStdout(() => {
        checkDir({ dir: tmpDir });
      });
    }

    it("is one claim with the handler it points at, since both describe one service", () => {
      expect(claimed(gateway("GetUserFunction"))).not.toContain(
        "claimed by more than one file",
      );
    });

    it("is a second claim when it points at a handler neither file has", () => {
      expect(claimed(gateway("ListUsersFunction"))).toContain(
        "GET /users  in 0-extract.json and 1-contract.json",
      );
    });
  });

  it("lists the claims by the commands suss.json gives for the reads that wrote them", () => {
    const summaries = path.join(tmpDir, "summaries");
    fs.mkdirSync(summaries);
    fs.writeFileSync(
      path.join(tmpDir, "suss.json"),
      JSON.stringify({
        version: 1,
        read: [
          {
            kind: "extract",
            language: "typescript",
            project: "tsconfig.json",
            packs: ["express"],
          },
          { kind: "extract", language: "ruby", packs: ["rails"] },
        ],
      }),
    );
    for (const [index, name] of ["usersApi", "usersController"].entries()) {
      fs.writeFileSync(
        path.join(summaries, `${index}-extract.json`),
        JSON.stringify([
          providerWithRoute(name, "GET", "/users", [
            transition(`${name}-200`, { statusCode: 200, isDefault: true }),
          ]),
        ]),
      );
    }

    const cwd = process.cwd();
    process.chdir(tmpDir);
    try {
      const output = captureStdout(() => {
        checkDir({ dir: summaries });
      });
      expect(output).toContain(
        [
          "  GET /users  in what each of these reads wrote:",
          "    suss extract --lang typescript -p tsconfig.json -f express",
          "    suss extract --lang ruby -f rails",
        ].join("\n"),
      );
    } finally {
      process.chdir(cwd);
    }
  });

  it("stays quiet when each boundary comes from one file", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => {
      checkDir({ dir: tmpDir });
    });
    expect(output).not.toContain("claimed by more than one file");
  });

  it("compares a handler with the OpenAPI document for its route", () => {
    fs.writeFileSync(
      path.join(tmpDir, "api.json"),
      JSON.stringify([
        providerWithRoute("createUser", "POST", "/users", [
          transition("t-422", { statusCode: 422 }),
          transition("t-201", { statusCode: 201, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "openapi.json"),
      JSON.stringify([openapiDocument("POST", "/users", [201, 410])]),
    );

    const output = captureStdout(() => {
      const result = checkDir({ dir: tmpDir, all: true });
      expect(result.result.pairs).toHaveLength(1);
      expect(result.result.unmatched.providers).toEqual([]);
      expect(result.hasErrors).toBe(true);
    });
    expect(output).toContain("Compared 1 boundary");
    expect(output).toContain(
      "Handler produces status 422 which the openapi document does not declare",
    );
    expect(output).toContain(
      "The openapi document declares response 410, and the handler has no path that produces it",
    );
    expect(output).not.toContain("claimed by more than one file");
    expect(output).not.toContain("suss didn't compare anything");
  });

  it("checks intent specs against code summaries via --intent", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const intentDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-intentdir-"));
    fs.writeFileSync(
      path.join(intentDir, "users.intent.json"),
      JSON.stringify({
        kind: "boundary",
        name: "users-lookup",
        purpose: "Look up a user by id.",
        audience: "web-client",
        boundary: {
          transport: "http",
          semantics: "rest",
          method: "GET",
          path: "/users/:id",
        },
        transitions: [
          { id: "found", when: "user exists", response: { status: 200 } },
          {
            id: "not-found",
            when: "missing",
            response: {
              status: 404,
              body: { properties: { error: { type: "string" } } },
            },
          },
        ],
      }),
    );
    try {
      const output = captureStdout(() => {
        const result = checkDir({ dir: tmpDir, intent: intentDir });
        const kinds = (result.intent?.findings ?? []).map((f) => f.kind);
        // Code produces 200 but not the declared 404.
        expect(kinds).toContain("uncoveredOutcome");
        expect(result.hasErrors).toBe(true);
        // The intent was paired and compared: coverage accounting.
        expect(result.intent?.checked).toHaveLength(1);
        expect(result.intent?.unchecked).toHaveLength(0);
        // Provider summaries alone pair nothing, but checking them
        // against an intent doc is a comparison, so the run is not empty.
        expect(result.run).toBeUndefined();

        // --fail-on none keeps the same intent findings but never fails.
        const lenient = checkDir({
          dir: tmpDir,
          intent: intentDir,
          failOn: "none",
        });
        expect(lenient.intent?.findings).toHaveLength(
          result.intent?.findings.length ?? 0,
        );
        expect(lenient.hasErrors).toBe(false);

        // JSON output includes the intent pass alongside behavioural findings.
        const asJson = checkDir({ dir: tmpDir, intent: intentDir, json: true });
        expect((asJson.intent?.findings ?? []).length).toBeGreaterThan(0);

        // Writing to a file works with --intent.
        const outFile = path.join(tmpDir, "out.txt");
        checkDir({ dir: tmpDir, intent: intentDir, output: outFile });
        expect(fs.readFileSync(outFile, "utf8")).toContain("Intent:");
      });
      expect(output).toContain("Intent:");
      expect(output).toContain("1 boundary intent checked against code");
      expect(output).toContain('"intent"');
    } finally {
      fs.rmSync(intentDir, { recursive: true, force: true });
    }
  });

  it("suppresses intent findings via .sussignore with the same rule shape", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const intentDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-intsupp-"));
    fs.writeFileSync(
      path.join(intentDir, "users.intent.json"),
      JSON.stringify({
        kind: "boundary",
        name: "users-lookup",
        purpose: "Look up a user by id.",
        audience: "web-client",
        boundary: {
          transport: "http",
          semantics: "rest",
          method: "GET",
          path: "/users/:id",
        },
        transitions: [
          { id: "not-found", when: "missing", response: { status: 404 } },
        ],
      }),
    );
    const sussignore = path.join(intentDir, ".sussignore.json");
    fs.writeFileSync(
      sussignore,
      JSON.stringify({
        version: 1,
        rules: [
          {
            kind: "uncoveredOutcome",
            boundary: "GET /users/:id",
            reason: "404 path ships next sprint",
            effect: "mark",
          },
        ],
      }),
    );
    try {
      const output = captureStdout(() => {
        const result = checkDir({
          dir: tmpDir,
          intent: intentDir,
          sussignore,
        });
        // The finding is still reported, annotated: but mark excludes
        // it from gating, so the run passes.
        expect(result.intent?.findings[0].suppressed).toEqual({
          reason: "404 path ships next sprint",
          effect: "mark",
        });
        expect(result.hasErrors).toBe(false);
      });
      expect(output).toContain("suppressed (mark): 404 path ships next sprint");
    } finally {
      fs.rmSync(intentDir, { recursive: true, force: true });
    }
  });

  it("rejects .sussignore rules that target an unknown finding kind", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const sussignore = path.join(tmpDir, ".sussignore.json");
    fs.writeFileSync(
      sussignore,
      JSON.stringify({
        version: 1,
        rules: [
          {
            kind: "unconvexedOutcome",
            boundary: "GET /users/:id",
            reason: "typo'd kind",
          },
        ],
      }),
    );
    expect(() => checkDir({ dir: tmpDir, sussignore })).toThrow(
      /unknown finding kind "unconvexedOutcome"/,
    );
  });

  it("checks PRD scenario coverage against loaded system intents", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const intentDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-prd-"));
    // A system intent the PRD scenarios link into. Its single 200 outcome
    // is fully covered by the provider, so the boundary pass is silent and
    // every finding below comes from PRD coverage.
    fs.writeFileSync(
      path.join(intentDir, "users.intent.json"),
      JSON.stringify({
        kind: "boundary",
        name: "users-lookup",
        purpose: "Look up a user by id.",
        audience: "web-client",
        boundary: {
          transport: "http",
          semantics: "rest",
          method: "GET",
          path: "/users/:id",
        },
        transitions: [
          { id: "found", when: "user exists", response: { status: 200 } },
        ],
      }),
    );
    fs.writeFileSync(
      path.join(intentDir, "profile.prd.json"),
      JSON.stringify({
        kind: "prd",
        title: "profile-lookup",
        purpose: "Fetch a user profile by id.",
        audience: "web-client",
        scenarios: [
          {
            title: "Successful lookup",
            when: "a request arrives with a known id",
            expect: "the caller receives the profile",
            link: "users-lookup.found",
          },
          {
            title: "Missing id",
            when: "the id is omitted",
            expect: "the caller is told the id is required",
            // Neither a link nor a covering test, so nothing checks it.
          },
          {
            title: "Soft-deleted user",
            when: "the user was soft-deleted",
            expect: "the caller is told the user is gone",
            link: "users-lookup.gone",
          },
        ],
      }),
    );
    try {
      const output = captureStdout(() => {
        const result = checkDir({ dir: tmpDir, intent: intentDir });
        const kinds = (result.intent?.findings ?? []).map((f) => f.kind);
        expect(kinds).toContain("unlinkedScenario"); // Missing id
        expect(kinds).toContain("danglingScenarioLink"); // links to unknown outcome
        // Never silently dropped: the PRD is checked, not shelved.
        expect(result.intent?.unchecked).toHaveLength(0);
        expect(result.intent?.checked).toContainEqual({
          kind: "prd",
          intent: "profile-lookup",
          scenarios: 3,
          resolved: 1,
          covered: 0,
          unlinked: 1,
        });
        // Both are warnings: they gate at --fail-on warning but not at
        // the default error threshold.
        expect(result.hasErrors).toBe(false);
        expect(
          checkDir({
            dir: tmpDir,
            intent: intentDir,
            failOn: "warning",
          }).hasErrors,
        ).toBe(true);
      });
      expect(output).toContain("Intent:");
      expect(output).toContain(
        "1 PRD checked: 3 scenarios, 1 resolved, 0 covered by tests, 1 unlinked",
      );
    } finally {
      fs.rmSync(intentDir, { recursive: true, force: true });
    }
  });

  it("rejects an intent directory containing no intent docs", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const intentDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-noint-"));
    try {
      expect(() => checkDir({ dir: tmpDir, intent: intentDir })).toThrow(
        /no intent docs/,
      );
    } finally {
      fs.rmSync(intentDir, { recursive: true, force: true });
    }
  });

  it("pairs across param syntax styles (:id vs {id})", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "consumer.json"),
      JSON.stringify([
        consumerWithRoute("UserPage", "GET", "/users/{id}", [
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    captureStdout(() => {
      const result = checkDir({ dir: tmpDir });
      expect(result.result.pairs).toHaveLength(1);
    });
  });

  it("reports unmatched providers and consumers", () => {
    fs.writeFileSync(
      path.join(tmpDir, "summaries.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
        consumerWithRoute("OrgPage", "GET", "/orgs/:id", [
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => {
      const result = checkDir({ dir: tmpDir, all: true });
      expect(result.result.pairs).toHaveLength(0);
      expect(result.result.unmatched.providers).toHaveLength(1);
      expect(result.result.unmatched.consumers).toHaveLength(1);
    });
    expect(output).toContain("suss didn't compare anything");
    expect(output).toContain("getUser");
    expect(output).toContain("OrgPage");
  });

  it("checks the summaries beside a file that is not summaries", () => {
    fs.writeFileSync(
      path.join(tmpDir, "summaries.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(path.join(tmpDir, "report.json"), "not json{");

    const errors: string[] = [];
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      errors.push(chunk);
      return true;
    }) as typeof process.stderr.write;
    let summaries = 0;
    try {
      summaries = checkDirectory({ dir: tmpDir }).summaries.length;
    } finally {
      process.stderr.write = original;
    }

    expect(summaries).toBe(1);
    expect(errors.join("")).toContain("report.json");
    expect(errors.join("")).toContain("not JSON suss can read");
  });

  it("reads a folder once until one of its files changes, wherever it moved", () => {
    const summaries = path.join(tmpDir, "summaries.json");
    fs.writeFileSync(
      summaries,
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const first = checkDirectory({ dir: tmpDir });
    const moved = `${tmpDir}-moved`;
    fs.renameSync(tmpDir, moved);
    const again = checkDirectory({ dir: moved });
    fs.renameSync(moved, tmpDir);
    fs.writeFileSync(
      summaries,
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-404", { statusCode: 404, isDefault: true }),
        ]),
      ]),
    );
    const changed = checkDirectory({ dir: tmpDir });

    expect(again.summaries).toBe(first.summaries);
    expect(changed.summaries).not.toBe(first.summaries);
    expect(changed.summaries[0]?.transitions[0]?.id).toBe("t-404");
  });

  it("opens each file of a folder it has not seen once to hash it and once to parse it", () => {
    for (const name of ["api.json", "web.json"]) {
      fs.writeFileSync(
        path.join(tmpDir, name),
        JSON.stringify([
          providerWithRoute(`get_${name}`, "GET", `/${name}`, [
            transition("t-200", { statusCode: 200, isDefault: true }),
          ]),
        ]),
      );
    }
    const read = vi.spyOn(fs, "openSync");
    try {
      checkDirectory({ dir: tmpDir });
      const inFolder = read.mock.calls.filter(
        ([file]) => typeof file === "string" && file.startsWith(tmpDir),
      );
      expect(inFolder).toHaveLength(4);
    } finally {
      read.mockRestore();
    }
  });

  it("reads a folder again each time when one of its entries cannot be read", () => {
    fs.writeFileSync(
      path.join(tmpDir, "summaries.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.mkdirSync(path.join(tmpDir, "nested.json"));
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      const first = checkDirectory({ dir: tmpDir });
      const again = checkDirectory({ dir: tmpDir });

      expect(again.summaries).not.toBe(first.summaries);
      expect(again.summaries).toHaveLength(1);
    } finally {
      process.stderr.write = original;
    }
  });

  it("turns down a folder where nothing is summaries", () => {
    fs.writeFileSync(path.join(tmpDir, "report.json"), "not json{");

    expect(() => checkDirectory({ dir: tmpDir })).toThrow(
      /None of the JSON files in .* is a summaries file/,
    );
  });

  it("says a run with only one side has no other side once, not twice", () => {
    fs.writeFileSync(
      path.join(tmpDir, "summaries.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => checkDir({ dir: tmpDir }));

    expect(output).toContain("none on the client side");
    expect(output).not.toContain("no client to compare against.");
  });

  it("counts the unmatched two instead of naming them, without --all", () => {
    fs.writeFileSync(
      path.join(tmpDir, "summaries.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
        consumerWithRoute("OrgPage", "GET", "/orgs/:id", [
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => checkDir({ dir: tmpDir }));

    expect(output).toContain(
      "1 provider-side boundary has no client to compare against.",
    );
    expect(output).toContain(
      "1 client-side boundary has no provider to compare against.",
    );
    expect(output).toContain("--all to list them");
    expect(output).not.toContain("getUser");
    expect(output).not.toContain("OrgPage");
  });

  it("detects findings across automatically paired summaries", () => {
    fs.writeFileSync(
      path.join(tmpDir, "provider.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
          transition("t-404", { statusCode: 404 }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "consumer.json"),
      JSON.stringify([
        consumerWithRoute("UserPage", "GET", "/users/:id", [
          // Consumer doesn't handle 404
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    captureStdout(() => {
      const result = checkDir({ dir: tmpDir });
      expect(result.findings.length).toBeGreaterThanOrEqual(1);
      expect(
        result.findings.some((f) => f.kind === "unhandledProviderCase"),
      ).toBe(true);
    });
  });

  it("--json emits structured output with pairs and unmatched", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
        consumerWithRoute("UserPage", "GET", "/users/:id", [
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    const output = captureStdout(() => {
      checkDir({ dir: tmpDir, json: true });
    });
    const parsed = JSON.parse(output) as {
      findings: unknown[];
      pairs: Array<{ key: string }>;
      unmatched: {
        providers: unknown[];
        consumers: unknown[];
        noBinding: unknown[];
      };
    };
    expect(parsed.pairs).toHaveLength(1);
    expect(parsed.pairs[0].key).toBe("GET /users/{id}");
    expect(parsed.findings).toEqual([]);
  });

  it("handles multiple endpoints across multiple files", () => {
    fs.writeFileSync(
      path.join(tmpDir, "handlers.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
        providerWithRoute("listUsers", "GET", "/users", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    fs.writeFileSync(
      path.join(tmpDir, "clients.json"),
      JSON.stringify([
        consumerWithRoute("UserPage", "GET", "/users/:id", [
          transition("ct-default", { isDefault: true }),
        ]),
        consumerWithRoute("UserList", "GET", "/users", [
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );

    captureStdout(() => {
      const result = checkDir({ dir: tmpDir });
      expect(result.result.pairs).toHaveLength(2);
    });
  });

  it("throws when directory does not exist", () => {
    expect(() => checkDir({ dir: path.join(tmpDir, "nonexistent") })).toThrow(
      "No directory at",
    );
  });

  it("throws when directory has no JSON files", () => {
    const emptyDir = path.join(tmpDir, "empty");
    fs.mkdirSync(emptyDir);
    expect(() => checkDir({ dir: emptyDir })).toThrow("has no JSON files");
  });
});

// ---------------------------------------------------------------------------
// checkDir: what the report says was compared, and how it spells things
// ---------------------------------------------------------------------------

function storageTable(opts: {
  container: string;
  fields: string[];
}): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file: "infra/tables.tf",
      range: { start: 1, end: 12 },
      exportName: null,
    },
    identity: {
      id: `infra::infra/tables.tf::${opts.container}`,
      name: opts.container,
      exportPath: null,
      boundaryBinding: storageBinding({
        recognition: "terraform",
        storageSystem: "aws.dynamodb",
        scope: "default",
        container: opts.container,
        accessPath: null,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "declared", level: "high" },
    metadata: {
      storageContract: {
        fieldSet: "exhaustive",
        fields: opts.fields.map((name) => ({ name })),
      },
    },
  };
}

function storageReader(opts: {
  name: string;
  container: string;
  fields: string[];
}): BehavioralSummary {
  return {
    kind: "handler",
    location: {
      file: `api/src/${opts.name}.ts`,
      range: { start: 1, end: 20 },
      exportName: opts.name,
    },
    identity: {
      id: `api::api/src/${opts.name}.ts::${opts.name}`,
      name: opts.name,
      exportPath: [opts.name],
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [
      {
        id: "t-read",
        conditions: [],
        output: { type: "return", value: null },
        effects: [
          {
            type: "interaction",
            binding: storageBinding({
              recognition: "dynamodb-sdk",
              storageSystem: "aws.dynamodb",
              scope: "default",
              container: opts.container,
              accessPath: null,
            }),
            interaction: {
              class: "storage-access",
              kind: "read",
              fields: opts.fields,
            },
          },
        ],
        location: { start: 5, end: 12 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("checkDir over a run whose only comparison is a storage pass", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-storagedir-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** The fixture the three problems in the report were found on. */
  function monorepo(): BehavioralSummary[] {
    return [
      storageTable({ container: "orders", fields: ["id", "customerId"] }),
      storageReader({
        name: "listOrders",
        container: "orders",
        fields: ["id", "customerId"],
      }),
      providerWithRoute("health", "GET", "/health", [
        transition("t-200", { statusCode: 200, isDefault: true }),
      ]),
    ];
  }

  it("counts the storage pair in the header instead of saying nothing was compared", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(output).toContain("Compared 1 of 2 boundaries:");
    expect(output).not.toContain("suss didn't compare anything");
    expect(output).toContain("aws.dynamodb:orders");
  });

  it("opens with how many boundaries paired out of those read", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output.split("\n").slice(0, 3)).toEqual([
      "Compared 1 of 2 boundaries.",
      "",
      "  1 provider-side boundary has no client to compare against.",
    ]);
  });

  it("stops saying every boundary agreed when some went unpaired", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).not.toContain("Every compared boundary agreed");
    expect(output).toContain(
      "No findings on the 1 boundary that paired. The other boundary didn't have anything to pair with. suss didn't check anything across it.",
    );
  });

  it("still counts a route as missing its client when its handler paired only at the table it reads", () => {
    const handler = storageReader({
      name: "listOrders",
      container: "orders",
      fields: ["id", "customerId"],
    });
    handler.identity.boundaryBinding = restBinding({
      transport: "http",
      recognition: "express",
      method: "GET",
      path: "/orders",
    });
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        storageTable({ container: "orders", fields: ["id", "customerId"] }),
        handler,
      ]),
    );
    const { output, result } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(result.result.unmatched.providers.map((p) => p.key)).toEqual([
      "GET /orders",
    ]);
    expect(output).toContain("Compared 1 of 2 boundaries.");
  });

  it("says every boundary agreed when every boundary it read paired", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify(monorepo().slice(0, 2)),
    );
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain("Compared 1 boundary.");
    expect(output).toContain("No findings. Every compared boundary agreed.");
  });

  it("stops listing a compared table as a boundary nothing paired with", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output, result } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(output).not.toContain("This run didn't pair anything with");
    expect(result.result.unmatched.unpairable).toEqual([]);
  });

  it("stops counting the reader as internal code that pairs with nothing", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).not.toContain("internal code with no boundary");
  });

  it("spells every side as a boundary key or a summary id, never a bare name", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(output).toContain(
      "  aws.dynamodb:orders\n    infra::infra/tables.tf::orders <-> api::api/src/listOrders.ts::listOrders",
    );
    expect(output).toContain(
      "  GET /health\n    src/handlers/health.ts::health",
    );
    // A bare name would sit on a line of its own, which no line here has.
    expect(output).not.toMatch(/^\s+listOrders$/m);
    expect(output).not.toMatch(/^\s+orders$/m);
    expect(output).not.toMatch(/^\s+health$/m);
  });

  it("says how much of the code the comparison stood for", () => {
    const withGap = storageReader({
      name: "listOrders",
      container: "orders",
      fields: ["id", "customerId"],
    });
    withGap.gaps = [
      {
        type: "unfollowedCall",
        conditions: [],
        consequence: "unknown",
        description:
          "The call to this.dao.getEditions lands on a declaration without a body. What runs there is missing from this summary",
      },
    ];
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        storageTable({ container: "orders", fields: ["id", "customerId"] }),
        withGap,
      ]),
    );
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain(
      "suss met a call it could not follow in one unit, of 2",
    );
    expect(output).toContain("suss inspect");
  });

  it("counts only the units that stopped at a call in the sentence about calls", () => {
    const stopped = storageReader({
      name: "listOrders",
      container: "orders",
      fields: ["id", "customerId"],
    });
    stopped.gaps = [
      {
        type: "unfollowedCall",
        conditions: [],
        consequence: "unknown",
        description: "suss could not settle which function load is.",
        callee: "load",
      },
    ];
    const unread = storageReader({
      name: "countOrders",
      container: "orders",
      fields: ["id"],
    });
    unread.gaps = [
      {
        type: "unreadOutcome",
        conditions: [],
        consequence: "unknown",
        description: "No pack terminal matched what this branch produces.",
      },
    ];
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        storageTable({ container: "orders", fields: ["id", "customerId"] }),
        stopped,
        unread,
      ]),
    );

    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));
    const { output: json } = captureQuietly(() =>
      checkDir({ dir: tmpDir, json: true }),
    );

    expect(output).toContain(
      "suss met a call it could not follow in one unit, of 3, so that one is described in part.",
    );
    expect(JSON.parse(json).summariesWithGaps).toBe(2);
  });

  it("says nothing about coverage when no summary records a gap", () => {
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(monorepo()));
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).not.toContain("could not read");
  });

  it("keeps saying nothing was compared when a run really compared nothing", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        storageTable({ container: "orders", fields: ["id"] }),
        providerWithRoute("health", "GET", "/health", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(output).toContain("suss didn't compare anything.");
    expect(output).toContain(
      "This run didn't pair anything with this boundary",
    );
    expect(output).toContain("    infra::infra/tables.tf::orders");
  });

  it("suggests the tsconfig form of extract after reading TypeScript", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        providerWithRoute("health", "GET", "/health", [
          transition("t-200", { statusCode: 200, isDefault: true }),
        ]),
      ]),
    );
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true }),
    );

    expect(output).toContain(
      "    suss extract -p <tsconfig> -f <pack> -o summaries/<name>.json",
    );
  });

  it("suggests the directory form of extract after reading Python", () => {
    const handler = providerWithRoute("health", "GET", "/health", [
      transition("t-200", { statusCode: 200, isDefault: true }),
    ]);
    handler.location = { ...handler.location, file: "app/api/health.py" };
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify([handler]));
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true }),
    );

    expect(output).toContain(
      "    suss extract --dir <project> -f <pack> -o summaries/<name>.json",
    );
    expect(output).not.toContain("<tsconfig>");
  });

  it("counts one boundary when a table is read from two places", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        storageTable({ container: "orders", fields: ["id", "customerId"] }),
        storageReader({
          name: "listOrders",
          container: "orders",
          fields: ["id"],
        }),
        storageReader({
          name: "getOrder",
          container: "orders",
          fields: ["customerId"],
        }),
      ]),
    );
    const { output, result } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(result.result.pairs).toHaveLength(2);
    expect(output).toContain("Compared 1 boundary:");
    expect(output).toContain(
      "    infra::infra/tables.tf::orders <-> api::api/src/listOrders.ts::listOrders",
    );
    expect(output).toContain(
      "    infra::infra/tables.tf::orders <-> api::api/src/getOrder.ts::getOrder",
    );
  });
});

function captureQuietly<T>(fn: () => T): { output: string; result: T } {
  const chunks: string[] = [];
  const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string) => {
    chunks.push(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    const result = fn();
    return { output: chunks.join(""), result };
  } finally {
    process.stdout.write = orig;
  }
}

// ---------------------------------------------------------------------------
// --fail-on
// ---------------------------------------------------------------------------

describe("--fail-on threshold", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-failon-"));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true });
  });

  function writeJson(name: string, data: unknown) {
    fs.writeFileSync(path.join(tmpDir, name), JSON.stringify(data));
  }

  it("failOn: none: never triggers hasErrors even with error findings", () => {
    const p = provider("test", [
      transition("p1", { statusCode: 200 }),
      transition("p2", { statusCode: 500 }),
    ]);
    const c = consumer("test", [
      transition("c1", { conditionStatus: 200, isDefault: true }),
    ]);

    writeJson("p.json", [p]);
    writeJson("c.json", [c]);

    const result = check({
      providerFile: path.join(tmpDir, "p.json"),
      consumerFile: path.join(tmpDir, "c.json"),
      failOn: "none",
    });
    expect(result.hasErrors).toBe(false);
    expect(result.findings.length).toBeGreaterThan(0);
  });

  it("failOn: warning: triggers on warning-severity findings", () => {
    const p = provider("test", [
      transition("p1", { statusCode: 200 }),
      transition("p2", { statusCode: 200 }),
    ]);
    const c = consumer("test", [
      transition("c1", { conditionStatus: 200, isDefault: true }),
    ]);

    writeJson("p.json", [p]);
    writeJson("c.json", [c]);

    const resultWarning = check({
      providerFile: path.join(tmpDir, "p.json"),
      consumerFile: path.join(tmpDir, "c.json"),
      failOn: "warning",
    });

    const resultError = check({
      providerFile: path.join(tmpDir, "p.json"),
      consumerFile: path.join(tmpDir, "c.json"),
      failOn: "error",
    });

    // Same findings, different threshold
    expect(resultWarning.findings).toEqual(resultError.findings);
    // warning threshold catches more
    if (resultWarning.findings.some((f) => f.severity === "warning")) {
      expect(resultWarning.hasErrors).toBe(true);
      expect(resultError.hasErrors).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// What a default run prints, and what --all adds back
// ---------------------------------------------------------------------------

describe("the collapsed report", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-collapse-"));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** One error and one warning, over one paired route. */
  function mixedSeverities(): void {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", { statusCode: 200, isDefault: true }),
          transition("t-404", { statusCode: 404, bodyFields: ["code"] }),
        ]),
        consumerWithRoute("UserPage", "GET", "/users/:id", [
          // Reads a field the 404 body does not include: the error.
          transition("ct-404", {
            conditionStatus: 404,
            readsBodyFields: ["message"],
          }),
          // Expects a status the provider never produces: the warning.
          transition("ct-410", { conditionStatus: 410 }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );
  }

  it("writes the error and the warning out by default", () => {
    mixedSeverities();
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain("[ERROR] misreadProviderResponse");
    expect(output).toContain("[WARNING] deadConsumerBranch");
    expect(output).not.toContain("Not shown:");
  });

  function infoFinding(kind: Finding["kind"], name: string): Finding {
    return {
      kind,
      severity: "info",
      description: `An info finding on ${name}`,
      provider: {
        summary: `src/${name}.ts::${name}`,
        location: {
          file: `src/${name}.ts`,
          range: { start: 1, end: 2 },
          exportName: name,
        },
      },
      consumer: {
        summary: "src/b.ts::b",
        location: {
          file: "src/b.ts",
          range: { start: 1, end: 2 },
          exportName: "b",
        },
      },
      boundary: {
        transport: "http",
        semantics: { name: "function-call" },
        recognition: "ts-rest",
      },
    };
  }

  it("counts an info finding it leaves out, and names the flag that shows it", () => {
    const output = renderFindings([
      infoFinding("boundaryFieldUnused", "orders"),
    ]);

    expect(output).not.toContain("[INFO]");
    expect(output).toContain("1 finding: 0 error, 0 warning, 1 info");
    expect(output).toContain(
      "Not shown: 1 boundaryFieldUnused (info). Run the same command with --all to see it.",
    );
  });

  it("counts a lowConfidence note as the info finding it is, with how many are low", () => {
    const output = renderFindings([
      {
        ...infoFinding("lowConfidence", "orders"),
        confidence: { level: "low", reasons: ["a body went unread"] },
      },
    ]);

    expect(output).not.toContain("[INFO]");
    expect(output).toContain(
      "1 finding: 0 error, 0 warning, 1 info (1 low confidence)",
    );
    expect(output).toContain(
      "Not shown: 1 lowConfidence (info). Run the same command with --all to see it.",
    );
  });

  it("counts the notes by kind with the findings it did not print", () => {
    const output = renderFindings([
      infoFinding("lowConfidence", "orders"),
      infoFinding("lowConfidence", "accounts"),
      infoFinding("boundaryFieldUnused", "invoices"),
    ]);

    expect(output).toContain("3 findings: 0 error, 0 warning, 3 info");
    expect(output).toContain(
      "Not shown: 2 lowConfidence (info), 1 boundaryFieldUnused (info). Run the same command with --all to see them.",
    );
  });

  it("prints and counts a lowConfidence note under --all and when --fail-on reaches it", () => {
    const findings = [infoFinding("lowConfidence", "orders")];

    for (const scope of [{ all: true }, { failOn: "info" as const }]) {
      const output = renderFindings(findings, scope);
      expect(output).toContain("[INFO] lowConfidence");
      expect(output).toContain("1 finding: 0 error, 0 warning, 1 info");
      expect(output).not.toContain("Not shown:");
    }
  });

  it("writes both out under --all", () => {
    mixedSeverities();
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(output).toContain("[ERROR] misreadProviderResponse");
    expect(output).toContain("[WARNING] deadConsumerBranch");
    expect(output).not.toContain("Not shown:");
  });

  it("keeps the tally over every finding, shown or not", () => {
    mixedSeverities();
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain("2 findings: 1 error, 1 warning, 0 info");
  });

  it("writes out whatever --fail-on gates the run on", () => {
    mixedSeverities();
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, failOn: "warning" }),
    );

    expect(output).toContain("[WARNING] deadConsumerBranch");
    expect(output).not.toContain("Not shown:");
  });

  it("leaves --json reporting every finding", () => {
    mixedSeverities();
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, json: true }),
    );

    const parsed = JSON.parse(output) as { findings: Array<{ kind: string }> };
    expect(parsed.findings).toHaveLength(2);
  });

  it("decides the exit code on the threshold, not on what got printed", () => {
    mixedSeverities();
    const { result } = captureQuietly(() =>
      checkDir({ dir: tmpDir, failOn: "warning" }),
    );

    expect(result.hasErrors).toBe(true);
  });
});

describe("findings one filter gives at many routes", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-shared-cause-"));
  });
  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const BEHIND_FILTER = ["orders", "invoices", "accounts", "users", "teams"];
  const FILTER_403 = "require_login:response:403:aaa";

  /** A 403 composition added from a filter, the way it reaches the checker. */
  function filterForbids(): BehavioralSummary["transitions"][number] {
    return {
      ...transition(FILTER_403, { statusCode: 403 }),
      location: { start: 15, end: 15 },
      metadata: {
        wrappers: {
          from: {
            file: "app/controllers/base_controller.rb",
            name: "require_login",
          },
        },
      },
    };
  }

  /**
   * Five routes behind one filter that sends 403, and one route whose own
   * body sends it, each against a document that declares only 200.
   */
  function writeRoutes(dir = tmpDir, behindFilter = true): void {
    const handlers = BEHIND_FILTER.map((name) =>
      providerWithRoute(name, "GET", `/${name}`, [
        ...(behindFilter ? [filterForbids()] : []),
        transition(`${name}-200`, { statusCode: 200, isDefault: true }),
      ]),
    );
    handlers.push(
      providerWithRoute("health", "GET", "/health", [
        transition("health-403", { statusCode: 403 }),
        transition("health-200", { statusCode: 200, isDefault: true }),
      ]),
    );
    fs.writeFileSync(path.join(dir, "api.json"), JSON.stringify(handlers));
    fs.writeFileSync(
      path.join(dir, "openapi.json"),
      JSON.stringify(
        [...BEHIND_FILTER, "health"].map((name) =>
          openapiDocument("GET", `/${name}`, [200]),
        ),
      ),
    );
  }

  it("prints the filter's status once, with the first few routes under it", () => {
    writeRoutes();
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain(
      "[ERROR] providerContractViolation at 5 boundaries",
    );
    expect(output).toContain(
      "comes from: require_login (app/controllers/base_controller.rb:15)",
    );
    expect(output).toContain("boundary: ts-rest (http) GET /orders");
    expect(output).not.toContain("boundary: ts-rest (http) GET /teams");
    expect(output).toContain(
      "and 2 more. Run the same command with --all to list them.",
    );
    // The route that sends 403 from its own body is a finding of its own.
    expect(output).toContain("boundary: ts-rest (http) GET /health");
    expect(output.match(/\[ERROR\]/g)).toHaveLength(2);
  });

  it("says once what a request has to be for a filter that runs under a condition", () => {
    const signedIn: Predicate = {
      type: "opaque",
      sourceText: "signed_in?",
      reason: "complexExpression",
    };
    const { from } = filterForbids().metadata?.wrappers as {
      from: { file: string; name: string };
    };
    const behind = (name: string, conditions: Predicate[]) => ({
      ...providerWithRoute(name, "GET", `/${name}`, [
        { ...filterForbids(), conditions },
        transition(`${name}-200`, { statusCode: 200, isDefault: true }),
      ]),
      metadata: { wrappers: { applied: [{ ...from, conditions }] } },
    });
    const write = (own: Predicate[]): void => {
      fs.writeFileSync(
        path.join(tmpDir, "api.json"),
        JSON.stringify([behind("orders", [signedIn]), behind("invoices", own)]),
      );
      fs.writeFileSync(
        path.join(tmpDir, "openapi.json"),
        JSON.stringify(
          ["orders", "invoices"].map((name) =>
            openapiDocument("GET", `/${name}`, [200]),
          ),
        ),
      );
    };

    write([signedIn]);
    const alike = captureQuietly(() => checkDir({ dir: tmpDir })).output;
    expect(alike).toContain(
      "comes from: require_login (app/controllers/base_controller.rb:15)\n  only when: signed_in?\n",
    );
    expect(alike.match(/only when/g)).toHaveLength(1);

    write([]);
    const apart = captureQuietly(() => checkDir({ dir: tmpDir })).output;
    expect(apart).toContain("\n      only when: signed_in?\n");
    expect(apart.match(/only when/g)).toHaveLength(1);
  });

  it("lists every route under --all", () => {
    writeRoutes();
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, all: true }),
    );

    expect(output).toContain("boundary: ts-rest (http) GET /teams");
    expect(output).not.toContain("more. Run the same command");
  });

  it("counts every finding and says how many share a cause", () => {
    writeRoutes();
    const { output, result } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain("6 findings: 6 error, 0 warning, 0 info");
    expect(output).toContain(
      "5 of them come from 1 shared cause, each printed once with the boundaries it reaches.",
    );
    expect(result.findings).toHaveLength(6);
    expect(result.hasErrors).toBe(true);
  });

  it("leaves --json reporting every finding", () => {
    writeRoutes();
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, json: true }),
    );

    const parsed = JSON.parse(output) as { findings: Finding[] };
    expect(parsed.findings).toHaveLength(6);
  });

  it("prints one rule that accepts the status at every route behind the filter", () => {
    writeRoutes();
    const { output } = captureQuietly(() => checkDir({ dir: tmpDir }));

    expect(output).toContain(
      "to silence it at all 5, add to the rules in .sussignore.yml:",
    );

    const ignore = path.join(tmpDir, ".sussignore.yml");
    fs.writeFileSync(
      ignore,
      [
        "version: 1",
        "rules:",
        "  - kind: providerContractViolation",
        `    provider: { transitionId: "${FILTER_403}" }`,
        "    reason: the filter's 403 is documented elsewhere",
      ].join("\n"),
    );
    const { result } = captureQuietly(() =>
      checkDir({ dir: tmpDir, sussignore: ignore }),
    );
    const accepted = result.findings.filter((f) => f.suppressed !== undefined);
    expect(accepted).toHaveLength(5);
    // The route that sends 403 itself still fails the run.
    expect(result.hasErrors).toBe(true);
  });

  it("groups the new findings a change brings, as --base and --changed-files report them", () => {
    const before = fs.mkdtempSync(
      path.join(os.tmpdir(), "suss-shared-before-"),
    );
    try {
      writeRoutes(before, false);
      writeRoutes();
      const { output } = captureQuietly(() =>
        checkDir({
          dir: tmpDir,
          since: before,
          changedFiles: BEHIND_FILTER.map((name) => `src/handlers/${name}.ts`),
        }),
      );

      expect(output).toContain("5 new findings, 0 resolved.");
      expect(output).toContain(
        "[ERROR] providerContractViolation at 5 boundaries",
      );
      expect(output).toContain(
        "comes from: require_login (app/controllers/base_controller.rb:15)",
      );
    } finally {
      fs.rmSync(before, { recursive: true, force: true });
    }
  });

  it("leaves the low-confidence findings a change brings out of --since under --confidence high", () => {
    const before = fs.mkdtempSync(path.join(os.tmpdir(), "suss-since-high-"));
    try {
      writeRoutes(before, false);
      writeRoutes();
      const apiPath = path.join(tmpDir, "api.json");
      const handlers = JSON.parse(
        fs.readFileSync(apiPath, "utf8"),
      ) as BehavioralSummary[];
      fs.writeFileSync(
        apiPath,
        JSON.stringify(
          handlers.map((handler) =>
            ["orders", "teams"].includes(handler.identity.name)
              ? {
                  ...handler,
                  confidence: { source: "inferred_static", level: "low" },
                }
              : handler,
          ),
        ),
      );
      const changedFiles = BEHIND_FILTER.map(
        (name) => `src/handlers/${name}.ts`,
      );
      const run = (options: Partial<Parameters<typeof checkDir>[0]>): string =>
        captureQuietly(() =>
          checkDir({ dir: tmpDir, since: before, ...options }),
        ).output;

      expect(run({ changedFiles })).toContain(
        "5 new findings (2 low confidence), 0 resolved.",
      );
      const twoNew =
        "  Left out 2 new low-confidence findings because of --confidence high. Run without it to see them.";
      for (const narrowed of [{}, { changedFiles }]) {
        const output = run({ ...narrowed, confidence: "high" });
        expect(output).toContain(`3 new findings, 0 resolved.\n${twoNew}\n`);
        expect(output.match(/Left out 2/g)).toHaveLength(1);
      }
      const { counts } = JSON.parse(run({ json: true, confidence: "high" }));
      expect(counts).toMatchObject({ leftOut: 2, findings: { total: 3 } });

      const undone = run({
        dir: before,
        since: tmpDir,
        confidence: "high",
        allowEmpty: true,
      });
      expect(undone).toContain(
        "  0 new findings, 3 resolved.\n  Left out 2 resolved low-confidence findings because of --confidence high. Run without it to see them.\n",
      );
    } finally {
      fs.rmSync(before, { recursive: true, force: true });
    }
  });

  it("still matches a rule written against one of the routes", () => {
    writeRoutes();
    const ignore = path.join(tmpDir, ".sussignore.yml");
    fs.writeFileSync(
      ignore,
      [
        "version: 1",
        "rules:",
        "  - kind: providerContractViolation",
        '    boundary: "GET /invoices"',
        `    provider: { transitionId: "${FILTER_403}" }`,
        "    reason: invoices are behind a different gateway",
      ].join("\n"),
    );

    const { output, result } = captureQuietly(() =>
      checkDir({ dir: tmpDir, sussignore: ignore, all: true }),
    );

    const accepted = result.findings.filter((f) => f.suppressed !== undefined);
    expect(accepted).toHaveLength(1);
    expect(formatRouteOf(accepted[0] as Finding)).toBe("GET /invoices");
    expect(output).toContain(
      "[ERROR] providerContractViolation at 4 boundaries",
    );
    expect(output).toContain("[ERROR, suppressed] providerContractViolation\n");
  });
});

function formatRouteOf(f: Finding): string {
  const { semantics } = f.boundary;
  return semantics.name === "rest"
    ? `${semantics.method} ${semantics.path}`
    : "";
}

describe("failing when the run compares nothing", () => {
  it("exits non-zero by default, and --allow-empty opts back out", () => {
    // A check that pairs nothing reports nothing, which reads the same
    // as both sides agreeing. A build gated on green needs the two
    // told apart, so this is the default rather than an opt-in.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-empty-"));
    fs.writeFileSync(
      path.join(dir, "providers.json"),
      JSON.stringify([providerWithRoute("getUser", "GET", "/users/:id", [])]),
    );

    expect(checkDir({ dir }).hasErrors).toBe(true);
    expect(checkDir({ dir, allowEmpty: true }).hasErrors).toBe(false);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("says what went wrong in the report, not only in the exit code", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-empty-finding-"));
    fs.writeFileSync(
      path.join(dir, "providers.json"),
      JSON.stringify([providerWithRoute("getUser", "GET", "/users/:id", [])]),
    );

    // A fixer that reacts to a red run and finds nothing to act on
    // makes no change and gives up, so the exit code alone is not
    // enough. The finding says what happened and what to do.
    const { run } = checkDir({ dir });
    expect(run).toHaveLength(1);
    expect(run?.[0]?.kind).toBe("nothingPaired");
    expect(run?.[0]?.severity).toBe("error");
    expect(run?.[0]?.description).toContain("1 summary");
    expect(run?.[0]?.remedy).not.toBe("");

    expect(checkDir({ dir, allowEmpty: true }).run).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails a folder whose summary files are all empty, and says it read none", () => {
    // A bare `suss check` over a project whose extract recognized nothing
    // writes an empty file, and lands here.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-none-read-"));
    fs.writeFileSync(path.join(dir, "0-extract.json"), "[]");

    const { result } = captureQuietly(() => checkDir({ dir }));
    expect(result.hasErrors).toBe(true);
    expect(result.run?.[0]?.kind).toBe("nothingPaired");
    expect(result.run?.[0]?.description).toContain("Didn't read any summaries");

    const allowed = captureQuietly(() => checkDir({ dir, allowEmpty: true }));
    expect(allowed.result.hasErrors).toBe(false);
    expect(allowed.result.run).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("fails a --since run whose later folder is empty", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-none-since-"));
    for (const name of ["before", "after"]) {
      fs.mkdirSync(path.join(root, name));
      fs.writeFileSync(path.join(root, name, "0-extract.json"), "[]");
    }

    const { output, result } = captureQuietly(() =>
      checkDir({
        dir: path.join(root, "after"),
        since: path.join(root, "before"),
        json: true,
      }),
    );
    expect(result.hasErrors).toBe(true);
    expect(JSON.parse(output).run[0].kind).toBe("nothingPaired");

    fs.rmSync(root, { recursive: true, force: true });
  });

  describe("comparing two files", () => {
    function twoFiles(consumers: BehavioralSummary[]): {
      providerFile: string;
      consumerFile: string;
      root: string;
    } {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-two-files-"));
      const providerFile = path.join(root, "orders.json");
      const consumerFile = path.join(root, "web.json");
      fs.writeFileSync(
        providerFile,
        JSON.stringify([providerWithRoute("getOrder", "GET", "/orders", [])]),
      );
      fs.writeFileSync(consumerFile, JSON.stringify(consumers));
      return { providerFile, consumerFile, root };
    }

    it("fails when one file is empty, and names that file", () => {
      const { root, ...files } = twoFiles([]);

      const { output, result } = captureQuietly(() =>
        check({ ...files, json: true }),
      );
      expect(result.hasErrors).toBe(true);
      const parsed = JSON.parse(output) as {
        findings: unknown[];
        run: Array<{ kind: string; description: string }>;
      };
      expect(parsed.findings).toEqual([]);
      expect(parsed.run[0]?.kind).toBe("nothingPaired");
      expect(parsed.run[0]?.description).toContain(files.consumerFile);

      fs.rmSync(root, { recursive: true, force: true });
    });

    it("passes an empty file with --allow-empty", () => {
      const { root, ...files } = twoFiles([]);

      const { output, result } = captureQuietly(() =>
        check({ ...files, json: true, allowEmpty: true }),
      );
      expect(result.hasErrors).toBe(false);
      expect(result.run).toBeUndefined();
      expect(JSON.parse(output)).toEqual([]);

      fs.rmSync(root, { recursive: true, force: true });
    });

    it("keeps the bare findings array when both files have summaries", () => {
      const { root, ...files } = twoFiles([
        consumerWithRoute("fetchOrder", "GET", "/orders", []),
      ]);

      const { output, result } = captureQuietly(() =>
        check({ ...files, json: true }),
      );
      expect(result.run).toBeUndefined();
      expect(Array.isArray(JSON.parse(output))).toBe(true);

      fs.rmSync(root, { recursive: true, force: true });
    });
  });

  it("stays quiet when something did pair", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-paired-"));
    fs.writeFileSync(
      path.join(dir, "providers.json"),
      JSON.stringify([providerWithRoute("getUser", "GET", "/users/:id", [])]),
    );
    fs.writeFileSync(
      path.join(dir, "consumers.json"),
      JSON.stringify([
        consumerWithRoute("callsGetUser", "GET", "/users/:id", []),
      ]),
    );

    expect(checkDir({ dir }).hasErrors).toBe(false);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("the exit code says how the run ended", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-exit-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function suss(
    args: string[],
    cwd = process.cwd(),
  ): Promise<{ exit: number; stdout: string; stderr: string }> {
    const out: string[] = [];
    const err: string[] = [];
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);
    const before = process.cwd();
    process.stdout.write = ((chunk: string) => {
      out.push(chunk);
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string) => {
      err.push(chunk);
      return true;
    }) as typeof process.stderr.write;
    process.chdir(cwd);
    try {
      const exit = await runCli(args);
      return { exit, stdout: out.join(""), stderr: err.join("") };
    } finally {
      process.chdir(before);
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    }
  }

  function writeSides(
    providerFields: string[],
    consumerReads: string[] | null,
  ): void {
    fs.writeFileSync(
      path.join(dir, "providers.json"),
      JSON.stringify([
        providerWithRoute("getUser", "GET", "/users/:id", [
          transition("t-200", {
            statusCode: 200,
            isDefault: true,
            bodyFields: providerFields,
          }),
        ]),
      ]),
    );
    if (consumerReads === null) {
      return;
    }

    fs.writeFileSync(
      path.join(dir, "consumers.json"),
      JSON.stringify([
        consumerWithRoute("UserPage", "GET", "/users/:id", [
          transition("ct-200", {
            conditionStatus: 200,
            readsBodyFields: consumerReads,
          }),
          transition("ct-default", { isDefault: true }),
        ]),
      ]),
    );
  }

  it("exits 0 when both sides agree", async () => {
    writeSides(["name"], ["name"]);

    const run = await suss(["check", "--dir", dir]);

    expect(run.exit).toBe(CHECK_EXIT_CODES.passed);
    expect(run.exit).toBe(0);
  });

  it("exits 1 on a finding at or above the threshold", async () => {
    writeSides(["name"], ["email"]);

    const run = await suss(["check", "--dir", dir, "--json"]);

    expect(run.exit).toBe(CHECK_EXIT_CODES.findings);
    expect(run.exit).toBe(1);
    expect(JSON.parse(run.stdout).run).toEqual([]);
  });

  it("exits 3 when nothing paired, and the JSON says nothingPaired", async () => {
    writeSides(["name"], null);

    const run = await suss(["check", "--dir", dir, "--json"]);

    expect(run.exit).toBe(CHECK_EXIT_CODES.nothingCompared);
    expect(run.exit).toBe(3);
    expect(JSON.parse(run.stdout).run[0].kind).toBe("nothingPaired");
  });

  it("exits 0 for the same run with --allow-empty", async () => {
    writeSides(["name"], null);

    const run = await suss(["check", "--dir", dir, "--allow-empty"]);

    expect(run.exit).toBe(0);
  });

  it("exits 4 when the project has source and no pack matched it", async () => {
    fs.writeFileSync(path.join(dir, "tool.js"), "module.exports = 1;\n");

    const run = await suss(["check", "--json"], dir);

    expect(run.exit).toBe(CHECK_EXIT_CODES.noPackMatched);
    expect(run.exit).toBe(4);
    expect(JSON.parse(run.stdout)).toEqual({
      findings: [],
      run: [expect.objectContaining({ kind: "noPackMatched" })],
    });
  });

  it("exits 0 with one line when the project has no source suss reads", async () => {
    // A dbt project: SQL and YAML, and a package.json for its formatter.
    fs.mkdirSync(path.join(dir, "models"));
    fs.writeFileSync(
      path.join(dir, "models", "orders.sql"),
      "select id from {{ source('raw', 'orders') }}\n",
    );
    fs.writeFileSync(path.join(dir, "dbt_project.yml"), "name: shop\n");
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ devDependencies: { prettier: "^3.0.0" } }),
    );

    const plain = await suss(["check"], dir);
    expect(plain.exit).toBe(CHECK_EXIT_CODES.notCovered);
    expect(plain.exit).toBe(0);
    expect(plain.stdout.trim().split("\n")).toHaveLength(1);
    expect(plain.stdout).toContain("suss does not cover");

    const json = await suss(["check", "--json"], dir);
    expect(json.exit).toBe(0);
    expect(JSON.parse(json.stdout).run[0].kind).toBe("notCovered");
  });
});

/** A config read in a library function at `file`, at its own lines so each is one function. */
function envReader(
  name: string,
  file: string,
  line: number,
): BehavioralSummary {
  return {
    kind: "library",
    location: { file, range: { start: line, end: line + 2 }, exportName: name },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions: [
      {
        id: `${name}-t`,
        conditions: [],
        output: { type: "return", value: null },
        effects: [
          {
            type: "interaction",
            binding: runtimeConfigBinding({
              recognition: "@suss/runtime-node",
            }),
            callee: `process.env.${name.toUpperCase()}`,
            interaction: {
              class: "config-read",
              name: name.toUpperCase(),
              defaulted: false,
            },
          },
        ],
        location: { start: line, end: line + 2 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

describe("check over a runtime that loads code its handler never calls", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-unreached-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function lambdaWithFlags(): BehavioralSummary[] {
    const unit = {
      deploymentTarget: "lambda" as const,
      instanceName: "Orders",
    };
    const runtime: BehavioralSummary = {
      kind: "library",
      location: {
        file: "template.yaml",
        range: { start: 1, end: 10 },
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
      inputs: [],
      transitions: [],
      gaps: [],
      confidence: { source: "declared", level: "high" },
      metadata: {
        runtimeContract: { envVars: [] },
        codeScope: { kind: "codeUri", path: "", entry: "src/orders" },
      },
    };
    const unread = envReader("featureFlag", "src/flags.ts", 1);
    const picked = envReader("pickedFlag", "src/flags.ts", 10);
    const handler: BehavioralSummary = {
      ...envReader("handler", "src/orders.ts", 1),
      kind: "handler",
      identity: {
        name: "Orders.handler",
        exportPath: ["handler"],
        boundaryBinding: null,
        deployableUnit: unit,
      },
      metadata: { moduleImports: ["src/flags.ts"] },
    };
    handler.transitions[0]?.effects.splice(0, 1, {
      type: "invocation",
      callee: "handlers[kind]",
      args: [],
      async: false,
      possibleSummaries: ["src/flags.ts::pickedFlag"],
    });
    return [runtime, handler, unread, picked];
  }

  it("prints one line for the runtime saying how many reads it did not judge, and why", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify(lambdaWithFlags()),
    );
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true }),
    );
    expect(output).toContain(
      "Orders: 1 read in files it loads was not reached from its handler, and 1 read is reached only through a call that may run another function, so they were not checked against its environment.",
    );
  });

  it("prints a read the handler does reach once, with the deployments that do not declare it and a rule for the read", () => {
    const summaries = lambdaWithFlags();
    const handler = summaries[1];
    handler?.transitions[0]?.effects.push({
      type: "invocation",
      callee: "featureFlag",
      args: [],
      async: false,
      summary: "src/flags.ts::featureFlag",
    });
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(summaries));
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true }),
    );
    expect(output).toContain(
      "process.env.FEATUREFLAG read by featureFlag is not declared in the environment of a deployment that runs it.",
    );
    expect(output).toContain("read: src/flags.ts::featureFlag");
    expect(output).toContain("not declared by: Orders");
    expect(output).toContain('boundary: "runtime-config FEATUREFLAG"');
    expect(output).toContain('consumer: { field: "FEATUREFLAG" }');
    expect(output).toContain('deployments: ["Orders"]');
  });

  it("silences a read with the rule it prints for it", () => {
    const summaries = lambdaWithFlags();
    summaries[1]?.transitions[0]?.effects.push({
      type: "invocation",
      callee: "featureFlag",
      args: [],
      async: false,
      summary: "src/flags.ts::featureFlag",
    });
    fs.writeFileSync(path.join(tmpDir, "all.json"), JSON.stringify(summaries));
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true }),
    );
    const printed = output
      .split("\n")
      .filter((line) =>
        /^ {4}- kind:|^ {6}(boundary|consumer|deployments|reason):/.test(line),
      )
      .map((line) => line.slice(2));
    const ignore = path.join(tmpDir, ".sussignore.yml");
    fs.writeFileSync(ignore, ["version: 1", "rules:", ...printed].join("\n"));

    const { result } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true, sussignore: ignore }),
    );
    const read = result.findings.filter(
      (f) => f.kind === "boundaryFieldUnknown",
    );
    expect(read).toHaveLength(1);
    expect(read[0]?.suppressed).toBeDefined();
  });

  it("lists each unjudged read in the JSON report", () => {
    fs.writeFileSync(
      path.join(tmpDir, "all.json"),
      JSON.stringify(lambdaWithFlags()),
    );
    const { output } = captureQuietly(() =>
      checkDir({ dir: tmpDir, allowEmpty: true, json: true }),
    );
    expect(JSON.parse(output).unchecked.runtimeConfig).toEqual([
      {
        runtime: "template.yaml::Orders",
        reader: "src/flags.ts::featureFlag",
        variable: "FEATUREFLAG",
        reason: "notReached",
      },
      {
        runtime: "template.yaml::Orders",
        reader: "src/flags.ts::pickedFlag",
        variable: "PICKEDFLAG",
        reason: "possibleCall",
      },
    ]);
  });
});
