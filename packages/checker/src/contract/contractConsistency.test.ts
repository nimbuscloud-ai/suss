import { describe, expect, it } from "vitest";

import {
  readHttpMetadata,
  unfollowedCallGap,
  withHttpMetadata,
} from "@suss/behavioral-ir";

import {
  catchEntry,
  consumer,
  negated,
  provider,
  response,
  statusEq,
  statusInRange,
  testedInHandle,
  throwsOnFailure,
  transition,
  unhandledCaseGap,
  unreadOutcomeGap,
  withContract,
  withContractBodies,
  withRangeContract,
} from "../__fixtures__/pairs.js";
import { checkContractConsistency } from "./contractConsistency.js";

import type {
  BehavioralSummary,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

describe("checkContractConsistency", () => {
  it("returns no findings when provider has no declared contract", () => {
    const p = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("does not blame the contract for a return nobody could read", () => {
    // The handler may be answering correctly, in a shape the pack was
    // never taught. Failing the contract on that fails correct code.
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200],
      [
        unreadOutcomeGap(
          "One return in this function doesn't match any of the terminal shapes this pack looks for",
        ),
      ],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    expect(
      findings.filter((f) => f.kind === "providerContractViolation"),
    ).toEqual([]);
    const noted = findings.filter((f) => f.kind === "lowConfidence");
    expect(noted).toHaveLength(1);
    expect(noted[0].severity).toBe("info");
  });

  it("does not take a call suss couldn't follow for a contract violation", () => {
    // `store.find(id)` on an interface lands on a declaration, and the
    // handler still sends what its contract declares.
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200],
      [unfollowedCallGap({ callee: "store.find", reason: "noBody" })],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("still reports a declared status never sent by a handler with a call suss couldn't follow", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404],
      [
        unfollowedCallGap({ callee: "store.find", reason: "noBody" }),
        unhandledCaseGap(
          "Declared response 404 is never produced by the handler",
        ),
      ],
    );
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(
      checkContractConsistency(p, c).map((f) => [
        f.kind,
        f.severity,
        f.description,
      ]),
    ).toEqual([
      [
        "providerContractViolation",
        "error",
        "Declared response 404 is never produced by the handler",
      ],
    ]);
  });

  it("calls no declared status unhandled by a consumer that returns its response to its caller", () => {
    const p = withContract(
      provider("listCrates", [
        transition("t-422", { output: response(422) }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 422],
    );
    const returning = (http: Record<string, unknown>) =>
      consumer(
        "listCrates",
        [
          transition("ct", {
            output: { type: "return", value: null },
            isDefault: true,
          }),
        ],
        { http },
      );
    const unhandled = (c: BehavioralSummary) =>
      checkContractConsistency(p, c).filter(
        (f) => f.kind === "consumerContractViolation",
      );
    expect(unhandled(returning({ handsResponseToCaller: true }))).toEqual([]);
    expect(unhandled(returning({}))).toHaveLength(1);
  });

  it("reports a declared status unhandled by a consumer suss could not read at its own severity, marked low", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-404", { output: response(404) }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404],
    );
    const crashed = {
      ...consumer("UserPage", []),
      gaps: [unreadOutcomeGap("Reading this unit threw: boom")],
    };
    const findings = checkContractConsistency(p, crashed);
    const unhandled = findings.filter(
      (f) => f.kind === "consumerContractViolation",
    );
    expect(unhandled.map((f) => [f.severity, f.confidence?.level])).toEqual([
      ["warning", "low"],
      ["warning", "low"],
    ]);
    expect(findings.filter((f) => f.kind === "lowConfidence")).toEqual([]);
  });

  it("surfaces each provider summary.gaps entry as a providerContractViolation finding", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 500],
      [
        unhandledCaseGap(
          "Declared response 500 is never produced by the handler",
        ),
      ],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      transition("ct-500", {
        conditions: [statusEq(500)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    const providerViolations = findings.filter(
      (f) => f.kind === "providerContractViolation",
    );
    expect(providerViolations).toHaveLength(1);
    expect(providerViolations[0].severity).toBe("error");
    expect(providerViolations[0].description).toContain("500");
  });

  it("flags consumer as violating the contract when it handles an undeclared status", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404],
    );
    const c = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-418", {
        conditions: [statusEq(418)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    const undeclared = findings.find(
      (f) =>
        f.kind === "consumerContractViolation" && f.description.includes("418"),
    );
    expect(undeclared).toBeDefined();
    expect(undeclared?.severity).toBe("warning");
  });

  describe("a status that a function the consumer calls tests", () => {
    const output = { type: "return", value: null } as const;
    const is418 = transition("ct-418", { conditions: [statusEq(418)], output });
    const goesOn = transition("ct-default", {
      conditions: [negated(statusEq(418))],
      output,
      isDefault: true,
    });
    const inHandle = [
      testedInHandle(is418, statusEq(418)),
      testedInHandle(goesOn, negated(statusEq(418))),
    ];

    /** What the contract check says about a consumer with these paths, next to a contract with these statuses. */
    const against = (declared: number[], paths: Transition[]): string[] =>
      checkContractConsistency(
        withContract(
          provider("getUser", [
            transition("t-200", { output: response(200), isDefault: true }),
          ]),
          declared,
        ),
        consumer("UserPage", paths),
      )
        .filter(({ kind }) => kind === "consumerContractViolation")
        .map(({ description }) => description);

    it("isn't one the contract has to declare", () => {
      expect(against([200], inHandle)).toEqual([]);
      expect(against([200], [is418, goesOn])).toEqual([
        "Consumer handles status 418 but contract does not declare it",
      ]);
    });

    it("is one the consumer handles when the contract declares it", () => {
      expect(against([200, 418], inHandle)).toEqual([]);
      expect(
        against(
          [200, 418],
          [transition("ct-any", { output, isDefault: true })],
        ),
      ).toEqual([
        "Contract declares response 418 but consumer does not handle it",
      ]);
    });
  });

  it("flags consumer as violating when it fails to handle a declared non-success status", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404, 500],
    );
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    const unhandled = findings.filter(
      (f) =>
        f.kind === "consumerContractViolation" &&
        f.description.startsWith("Contract declares"),
    );
    expect(unhandled).toHaveLength(1);
    expect(unhandled[0].description).toContain("500");
    expect(unhandled[0].severity).toBe("warning");
  });

  it("counts a catch on a client that throws on failure as handling every declared failure", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 401, 404],
    );
    // axios rejects on a non-2xx, so the caller's catch takes every failure.
    const c = throwsOnFailure(
      consumer("UserPage", [
        transition("ct-catch", {
          conditions: [catchEntry()],
          output: { type: "return", value: null },
        }),
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]),
    );
    expect(
      checkContractConsistency(p, c).filter(
        (f) => f.kind === "consumerContractViolation",
      ),
    ).toEqual([]);
  });

  it("treats consumer default branch as handling declared 2xx statuses", () => {
    const p = withContract(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404],
    );
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("does not call a status inside a declared range undeclared", () => {
    const p = withRangeContract(provider("getPet", []), {
      responses: [{ statusCode: 200 }],
      responseRanges: [{ min: 400, max: 499, spec: "4XX" }],
    });
    const c = consumer("PetPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("does not call any status undeclared when the contract has a default", () => {
    const p = withRangeContract(provider("getPet", []), {
      responses: [{ statusCode: 200 }],
      defaultResponse: {},
    });
    const c = consumer("PetPage", [
      transition("ct-418", {
        conditions: [statusEq(418)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("reports a declared range the consumer handles no member of, once", () => {
    const p = withRangeContract(provider("getPet", []), {
      responses: [{ statusCode: 200 }],
      responseRanges: [{ min: 400, max: 499, spec: "4XX" }],
    });
    const c = consumer("PetPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    expect(findings.map((f) => f.description)).toEqual([
      "Contract declares 4XX responses but the consumer doesn't handle any of them",
    ]);
    expect(findings[0].severity).toBe("warning");
  });

  it("counts a `!res.ok` guard as handling a declared failure range", () => {
    const p = withRangeContract(provider("getPet", []), {
      responseRanges: [
        { min: 200, max: 299, spec: "2XX" },
        { min: 400, max: 499, spec: "4XX" },
      ],
    });
    const c = consumer("PetPage", [
      transition("ct-failed", {
        conditions: [negated(statusInRange(200, 299))],
        output: { type: "return", value: null },
      }),
      transition("ct-ok", {
        conditions: [negated(negated(statusInRange(200, 299)))],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("treats a consumer default branch as handling a declared 2XX range", () => {
    const p = withRangeContract(provider("getPet", []), {
      responseRanges: [{ min: 200, max: 299, spec: "2XX" }],
    });
    const c = consumer("PetPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkContractConsistency(p, c)).toEqual([]);
  });

  it("emits providerContractViolation when actual body is missing a declared field", () => {
    const declaredBody: TypeShape = {
      type: "record",
      properties: {
        id: { type: "text" },
        name: { type: "text" },
      },
    };
    const actualBody: TypeShape = {
      type: "record",
      properties: { id: { type: "text" } },
    };
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", {
          output: response(200, actualBody),
          isDefault: true,
        }),
      ]),
      [{ statusCode: 200, body: declaredBody }],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    const bodyViolations = findings.filter(
      (f) =>
        f.kind === "providerContractViolation" &&
        f.description.includes("body"),
    );
    expect(bodyViolations).toHaveLength(1);
    expect(bodyViolations[0].severity).toBe("error");
    expect(bodyViolations[0].provider.transitionId).toBe("t-200");
  });

  it("produces no body findings when actual record conforms to declared schema", () => {
    const schema: TypeShape = {
      type: "record",
      properties: { id: { type: "text" } },
    };
    const actual: TypeShape = {
      type: "record",
      properties: { id: { type: "literal", value: "abc" } },
    };
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200, actual), isDefault: true }),
      ]),
      [{ statusCode: 200, body: schema }],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(
      checkContractConsistency(p, c).filter((f) =>
        f.description.includes("body"),
      ),
    ).toEqual([]);
  });

  it("emits lowConfidence when actual body has spreads that obscure the shape", () => {
    const declared: TypeShape = {
      type: "record",
      properties: {
        id: { type: "text" },
        admin: { type: "boolean" },
      },
    };
    const actual: TypeShape = {
      type: "record",
      properties: { admin: { type: "literal", value: true } },
      spreads: [{ sourceText: "user" }],
    };
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200, actual), isDefault: true }),
      ]),
      [{ statusCode: 200, body: declared }],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkContractConsistency(p, c);
    const low = findings.filter(
      (f) => f.kind === "lowConfidence" && f.description.includes("body"),
    );
    expect(low).toHaveLength(1);
    expect(low[0].severity).toBe("info");
  });

  it("skips body matching when actual transition carries no body shape", () => {
    const declared: TypeShape = {
      type: "record",
      properties: { id: { type: "text" } },
    };
    const p = withContractBodies(
      provider("getUser", [
        transition("t-200", { output: response(200, null), isDefault: true }),
      ]),
      [{ statusCode: 200, body: declared }],
    );
    const c = consumer("UserPage", [
      transition("ct", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(
      checkContractConsistency(p, c).filter((f) =>
        f.description.includes("body"),
      ),
    ).toEqual([]);
  });

  it("ignores malformed declaredContract metadata", () => {
    const base = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const withBadContract: typeof base = {
      ...base,
      metadata: { http: { declaredContract: "not-an-object" } },
    };
    const c = consumer("UserPage", [
      transition("ct", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkContractConsistency(withBadContract, c)).toEqual([]);
  });
});

describe("what contract checking takes for granted", () => {
  const derivedFrom = (
    summary: BehavioralSummary,
    statuses: number[],
  ): BehavioralSummary => ({
    ...summary,
    metadata: withHttpMetadata(summary.metadata, {
      ...readHttpMetadata(summary),
      declaredContract: {
        framework: "openapi",
        provenance: "derived",
        responses: statuses.map((statusCode) => ({ statusCode })),
      },
    }),
  });

  it("reads a consumer as a statement made apart from the contract, however the consumer was written", () => {
    const p = derivedFrom(
      provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      [200, 404],
    );
    const c = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);

    const findings = checkContractConsistency(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.kind).toBe("consumerContractViolation");
    expect(findings[0]?.description).toContain("404");
  });

  it("leaves a provider's own transitions unchecked against a contract read from the same source", () => {
    const p = derivedFrom(
      provider("getUser", [
        transition("t-500", { output: response(500), isDefault: true }),
      ]),
      [200],
    );
    const c = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);

    expect(
      checkContractConsistency(p, c).filter(
        (f) => f.kind === "providerContractViolation",
      ),
    ).toEqual([]);
  });
});
