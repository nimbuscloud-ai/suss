import { describe, expect, it } from "vitest";

import {
  readHttpMetadata,
  restBinding,
  withHttpMetadata,
} from "@suss/behavioral-ir";

import { checkContractAgreement } from "./contractAgreement.js";

import type { BehavioralSummary, TypeShape } from "@suss/behavioral-ir";

function providerWithContract(
  name: string,
  file: string,
  framework: string,
  contract: {
    provenance: "derived" | "independent";
    responses: Array<{ statusCode: number; body?: TypeShape | null }>;
    responseRanges?: Array<{
      min: number;
      max: number;
      spec: string;
      body?: TypeShape | null;
    }>;
    defaultResponse?: { body?: TypeShape | null };
  },
): BehavioralSummary {
  return {
    kind: "handler",
    location: { file, range: { start: 0, end: 0 }, exportName: null },
    identity: {
      name,
      exportPath: null,
      boundaryBinding: restBinding({
        transport: "http",
        method: "GET",
        path: "/pet/:id",
        recognition: framework,
      }),
    },
    inputs: [],
    transitions: [],
    gaps: [],
    confidence: { source: "derived", level: "high" },
    metadata: {
      http: {
        declaredContract: {
          framework,
          provenance: contract.provenance,
          responses: contract.responses,
          ...(contract.responseRanges !== undefined
            ? { responseRanges: contract.responseRanges }
            : {}),
          ...(contract.defaultResponse !== undefined
            ? { defaultResponse: contract.defaultResponse }
            : {}),
        },
      },
    },
  };
}

describe("checkContractAgreement", () => {
  it("emits nothing when only one source describes a boundary", () => {
    const only = providerWithContract(
      "pet-openapi",
      "petstore.yaml",
      "openapi",
      { provenance: "derived", responses: [{ statusCode: 200 }] },
    );
    expect(checkContractAgreement([only])).toEqual([]);
  });

  it("emits nothing when sources agree on the status set", () => {
    const a = providerWithContract("pet-openapi", "petstore.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }, { statusCode: 404 }],
    });
    const b = providerWithContract("pet-cfn", "template.yaml", "apigateway", {
      provenance: "independent",
      responses: [{ statusCode: 200 }, { statusCode: 404 }],
    });
    expect(checkContractAgreement([a, b])).toEqual([]);
  });

  it("emits a contractDisagreement finding when a status is declared by one source only", () => {
    const openapi = providerWithContract(
      "pet-openapi",
      "petstore.yaml",
      "openapi",
      {
        provenance: "derived",
        responses: [{ statusCode: 200 }, { statusCode: 404 }],
      },
    );
    const cfn = providerWithContract("pet-cfn", "template.yaml", "apigateway", {
      provenance: "independent",
      responses: [
        { statusCode: 200 },
        { statusCode: 404 },
        { statusCode: 500 },
      ],
    });

    const findings = checkContractAgreement([openapi, cfn]);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("contractDisagreement");
    expect(findings[0].description).toMatch(
      /disagree on status 500.*declared by \[pet-cfn\].*not declared by \[pet-openapi\]/,
    );
    expect(findings[0].sources).toEqual([
      "petstore.yaml::pet-openapi",
      "template.yaml::pet-cfn",
    ]);
  });

  it("reads a source's 4XX range as agreeing with another's 404", () => {
    const a = providerWithContract("pet-openapi", "petstore.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }],
      responseRanges: [{ min: 400, max: 499, spec: "4XX" }],
    });
    const b = providerWithContract("pet-cfn", "template.yaml", "cfn", {
      provenance: "independent",
      responses: [{ statusCode: 200 }, { statusCode: 404 }],
    });
    expect(checkContractAgreement([a, b])).toEqual([]);
  });

  it("reads a source's default as agreeing with any literal another declares", () => {
    const a = providerWithContract("pet-openapi", "petstore.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }],
      defaultResponse: {},
    });
    const b = providerWithContract("pet-cfn", "template.yaml", "cfn", {
      provenance: "independent",
      responses: [{ statusCode: 200 }, { statusCode: 500 }],
    });
    expect(checkContractAgreement([a, b])).toEqual([]);
  });

  it("emits one finding per status that isn't unanimous (not per pair)", () => {
    const a = providerWithContract("a", "a.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }, { statusCode: 400 }],
    });
    const b = providerWithContract("b", "b.yaml", "apigateway", {
      provenance: "independent",
      responses: [{ statusCode: 200 }, { statusCode: 404 }],
    });
    const c = providerWithContract("c", "c.yaml", "custom", {
      provenance: "independent",
      responses: [{ statusCode: 200 }, { statusCode: 500 }],
    });
    // 200 is unanimous; 400, 404, 500 each declared by exactly one
    // source → three disagreements, not six pairwise ones.
    const findings = checkContractAgreement([a, b, c]);
    expect(findings).toHaveLength(3);
    const statuses = findings
      .map((f) => {
        const m = /status (\d+)/.exec(f.description);
        return m?.[1];
      })
      .sort();
    expect(statuses).toEqual(["400", "404", "500"]);
  });

  it("emits body-shape disagreements at shared statuses", () => {
    const record = (props: Record<string, TypeShape>): TypeShape => ({
      type: "record",
      properties: props,
    });
    const a = providerWithContract("a", "a.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200, body: record({ id: { type: "text" } }) }],
    });
    const b = providerWithContract("b", "b.yaml", "apigateway", {
      provenance: "independent",
      responses: [
        { statusCode: 200, body: record({ id: { type: "integer" } }) },
      ],
    });

    const findings = checkContractAgreement([a, b]);
    const bodyFindings = findings.filter((f) =>
      /body shape/.test(f.description),
    );
    expect(bodyFindings).toHaveLength(1);
    expect(bodyFindings[0].description).toMatch(
      /body shape for status 200.*incompatible/,
    );
  });

  it("compares bodies at a status when a range-only source comes first", () => {
    const record = (props: Record<string, TypeShape>): TypeShape => ({
      type: "record",
      properties: props,
    });
    const rangeOnly = providerWithContract("orders-spec", "a.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }],
      responseRanges: [
        {
          min: 400,
          max: 499,
          spec: "4XX",
          body: record({ message: { type: "text" } }),
        },
      ],
    });
    const textCode = providerWithContract("orders-cfn", "b.yaml", "cfn", {
      provenance: "independent",
      responses: [
        { statusCode: 200 },
        { statusCode: 404, body: record({ code: { type: "text" } }) },
      ],
    });
    const integerCode = providerWithContract(
      "orders-router",
      "c.ts",
      "custom",
      {
        provenance: "independent",
        responses: [
          { statusCode: 200 },
          { statusCode: 404, body: record({ code: { type: "integer" } }) },
        ],
      },
    );

    const findings = checkContractAgreement([rangeOnly, textCode, integerCode]);
    const bodyFindings = findings.filter((f) =>
      /body shape/.test(f.description),
    );
    expect(bodyFindings).toHaveLength(1);
    expect(bodyFindings[0].description).toMatch(
      /body shape for status 404.*orders-cfn and orders-router/,
    );
  });

  it("ignores body-shape 'unknown' results — Layer 1 surfaces those already", () => {
    const ref = (name: string): TypeShape => ({ type: "ref", name });
    const a = providerWithContract("a", "a.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200, body: ref("Pet") }],
    });
    const b = providerWithContract("b", "b.yaml", "apigateway", {
      provenance: "independent",
      responses: [{ statusCode: 200, body: ref("Animal") }],
    });
    const findings = checkContractAgreement([a, b]);
    const bodyFindings = findings.filter((f) =>
      /body shape/.test(f.description),
    );
    expect(bodyFindings).toEqual([]);
  });

  it("ignores summaries with no declaredContract", () => {
    const a = providerWithContract("a", "a.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }],
    });
    const bNoContract: BehavioralSummary = {
      ...providerWithContract("b", "b.yaml", "other", {
        provenance: "independent",
        responses: [{ statusCode: 200 }],
      }),
      metadata: undefined,
    };
    // Only one source has a contract → no cross-source comparison
    expect(checkContractAgreement([a, bNoContract])).toEqual([]);
  });

  it("groups by normalized boundary key — `:id` and `{id}` treated as the same boundary", () => {
    const a = providerWithContract("a", "a.yaml", "openapi", {
      provenance: "derived",
      responses: [{ statusCode: 200 }],
    });
    const b: BehavioralSummary = providerWithContract(
      "b",
      "b.yaml",
      "apigateway",
      {
        provenance: "independent",
        responses: [{ statusCode: 200 }, { statusCode: 500 }],
      },
    );
    // Force the second source to use brace syntax.
    if (
      b.identity.boundaryBinding !== null &&
      b.identity.boundaryBinding.semantics.name === "rest"
    ) {
      b.identity.boundaryBinding = {
        ...b.identity.boundaryBinding,
        semantics: {
          ...b.identity.boundaryBinding.semantics,
          path: "/pet/{id}",
        },
      };
    }
    const findings = checkContractAgreement([a, b]);
    // Boundaries normalize to the same key → one disagreement on 500.
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toMatch(/status 500/);
  });

  it("does not treat trailing-slash operations in the same OpenAPI document as disagreeing sources", () => {
    const withPath = (
      summary: BehavioralSummary,
      routePath: string,
    ): BehavioralSummary => ({
      ...summary,
      identity: {
        ...summary.identity,
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: routePath,
          recognition: "openapi",
        }),
      },
    });
    const accountMetrics = withPath(
      providerWithContract(
        "getAccountMetrics",
        "openapi:index.yml",
        "openapi",
        {
          provenance: "derived",
          responses: [
            {
              statusCode: 200,
              body: {
                type: "record",
                properties: { open: { type: "integer" } },
              },
            },
            { statusCode: 401 },
          ],
          defaultResponse: {},
        },
      ),
      "/reports/conversations",
    );
    const agentMetrics = withPath(
      providerWithContract("getAgentMetrics", "openapi:index.yml", "openapi", {
        provenance: "derived",
        responses: [
          {
            statusCode: 200,
            body: {
              type: "array",
              items: {
                type: "record",
                properties: { id: { type: "integer" } },
              },
            },
          },
          { statusCode: 403, body: { type: "text" } },
        ],
      }),
      "/reports/conversations/",
    );

    expect(checkContractAgreement([accountMetrics, agentMetrics])).toEqual([]);

    const noDefaultsA = withPath(
      providerWithContract("listA", "openapi:plain.yml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200, body: { type: "text" } }],
      }),
      "/plain",
    );
    const noDefaultsB = withPath(
      providerWithContract("listB", "openapi:plain.yml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200 }],
      }),
      "/plain/",
    );
    expect(checkContractAgreement([noDefaultsA, noDefaultsB])).toEqual([]);

    const rival = withPath(
      providerWithContract("getReportsV2", "openapi:other.yml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200, body: { type: "boolean" } }],
      }),
      "/reports/conversations",
    );
    const againstRival = checkContractAgreement([
      accountMetrics,
      agentMetrics,
      rival,
    ]);
    expect(
      againstRival.some((f) => /body shape for status 200/.test(f.description)),
    ).toBe(true);
  });

  it("does not treat documents declaring disjoint servers hosts as disagreeing sources, while still comparing same-host or unhosted sources", () => {
    const withServers = (
      summary: BehavioralSummary,
      servers: string[],
    ): BehavioralSummary => {
      const http = readHttpMetadata(summary);
      return {
        ...summary,
        metadata: withHttpMetadata(summary.metadata, {
          ...http,
          ...(http?.declaredContract === undefined
            ? {}
            : {
                declaredContract: {
                  ...http.declaredContract,
                  servers,
                },
              }),
        }),
      };
    };
    const alpha = withServers(
      providerWithContract("getPet", "openapi:alpha.yaml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200, body: { type: "text" } }],
      }),
      ["api.alpha.com"],
    );
    const beta = withServers(
      providerWithContract("getPet", "openapi:beta.yaml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200, body: { type: "integer" } }],
      }),
      ["api.beta.com"],
    );
    expect(checkContractAgreement([alpha, beta])).toEqual([]);

    const alphaBridge = withServers(
      providerWithContract("getPet", "openapi:bridge.yaml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200, body: { type: "boolean" } }],
      }),
      ["api.alpha.com", "api.beta.com"],
    );
    expect(
      checkContractAgreement([alpha, beta, alphaBridge]).length,
    ).toBeGreaterThan(0);

    const alphaCopy = withServers(
      providerWithContract("getPetV2", "openapi:alpha2.yaml", "openapi", {
        provenance: "derived",
        responses: [{ statusCode: 200, body: { type: "integer" } }],
      }),
      ["api.alpha.com:8443"],
    );
    expect(checkContractAgreement([alpha, alphaCopy]).length).toBeGreaterThan(
      0,
    );
  });
});

describe("what contract agreement takes for granted", () => {
  it("compares sources of one method and path, unless two services declare them", () => {
    const inWorkspace = (
      summary: BehavioralSummary,
      workspace: string,
    ): BehavioralSummary => ({
      ...summary,
      location: { ...summary.location, workspace },
    });
    const billing = inWorkspace(
      providerWithContract("billing", "src/status.ts", "nestjs-rest", {
        provenance: "independent",
        responses: [{ statusCode: 200 }, { statusCode: 402 }],
      }),
      "billing",
    );
    const other = providerWithContract(
      "identity",
      "src/health.ts",
      "nestjs-rest",
      { provenance: "independent", responses: [{ statusCode: 200 }] },
    );

    expect(
      checkContractAgreement([billing, inWorkspace(other, "identity")]),
    ).toEqual([]);

    const findings = checkContractAgreement([
      billing,
      inWorkspace(other, "billing"),
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("contractDisagreement");
    expect(findings[0]?.description).toMatch(/status 402/);
  });
});
