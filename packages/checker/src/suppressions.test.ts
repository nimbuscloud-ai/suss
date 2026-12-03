import { describe, expect, it } from "vitest";

import {
  restBinding,
  runtimeConfigBinding,
  storageBinding,
} from "@suss/behavioral-ir";

import {
  applySuppressions,
  countsForThreshold,
  findingRuleBoundaryKey,
  type SuppressionRule,
  SuppressionRuleSchema,
  validateRule,
} from "./suppressions.js";

import type { Finding } from "@suss/behavioral-ir";

function finding(overrides: Partial<Finding> = {}): Finding {
  const base: Finding = {
    kind: "deadConsumerBranch",
    boundary: restBinding({
      transport: "http",
      recognition: "fetch",
      method: "GET",
      path: "/pet/:id",
    }),
    provider: {
      summary: "src/handlers/pet.ts::getPet",
      location: {
        file: "src/handlers/pet.ts",
        range: { start: 1, end: 20 },
        exportName: "getPet",
      },
    },
    consumer: {
      summary: "src/ui/pet.ts::PetPage",
      transitionId: "ct-500",
      location: {
        file: "src/ui/pet.ts",
        range: { start: 1, end: 30 },
        exportName: "PetPage",
      },
    },
    description: "Consumer expects status 500 but provider never produces it",
    severity: "warning",
  };
  return { ...base, ...overrides };
}

function rule(overrides: Partial<SuppressionRule> = {}): SuppressionRule {
  return SuppressionRuleSchema.parse({
    kind: "deadConsumerBranch",
    boundary: "GET /pet/:id",
    reason: "accepted",
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// validateRule: shape preconditions
// ---------------------------------------------------------------------------

describe("validateRule", () => {
  it("accepts a narrow rule with kind + boundary", () => {
    expect(validateRule(rule())).toBeNull();
  });

  it("accepts a narrow rule with kind + consumer.transitionId", () => {
    const r = SuppressionRuleSchema.parse({
      kind: "deadConsumerBranch",
      consumer: { transitionId: "ct-500" },
      reason: "x",
    });
    expect(validateRule(r)).toBeNull();
  });

  it("rejects a narrow rule with only kind (no boundary or transitionId)", () => {
    const r = SuppressionRuleSchema.parse({
      kind: "deadConsumerBranch",
      reason: "x",
    });
    expect(validateRule(r)).toMatch(/narrow-scope/);
  });

  it("rejects a narrow rule with only boundary (no kind)", () => {
    const r = SuppressionRuleSchema.parse({
      boundary: "GET /pet/:id",
      reason: "x",
    });
    expect(validateRule(r)).toMatch(/narrow-scope/);
  });

  it("accepts a broad rule constraining kind only", () => {
    const r = SuppressionRuleSchema.parse({
      kind: "deadConsumerBranch",
      scope: "broad",
      reason: "x",
    });
    expect(validateRule(r)).toBeNull();
  });

  it("rejects a broad rule constraining nothing", () => {
    const r = SuppressionRuleSchema.parse({
      scope: "broad",
      reason: "x",
    });
    expect(validateRule(r)).toMatch(/must constrain at least one field/);
  });
});

// ---------------------------------------------------------------------------
// applySuppressions: matching
// ---------------------------------------------------------------------------

describe("rules for a cause", () => {
  const cause = {
    kind: "store" as const,
    key: "store mysql:Session",
    description: "the queries here don't read 3 of the fields Session declares",
  };

  it("accepts every finding the cause explains, and no other", () => {
    const explained = finding({ causes: [cause] });
    const other = finding({
      causes: [{ ...cause, key: "store mysql:Token" }],
    });
    const out = applySuppressions(
      [explained, other, finding()],
      [
        rule({
          boundary: undefined,
          cause: "store mysql:Session",
        }),
      ],
    );
    expect(out.map((f) => f.suppressed !== undefined)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("accepts a body finding only when every place it differs at is accepted", () => {
    const place = (key: string) => ({
      kind: "shape" as const,
      key,
      description: key,
    });
    const both = finding({ causes: [place("courier"), place("depot")] });
    const one = finding({ causes: [place("courier")] });
    const out = applySuppressions(
      [both, one],
      [rule({ boundary: undefined, cause: ["courier"] })],
    );
    expect(out.map((f) => f.suppressed !== undefined)).toEqual([false, true]);
  });

  it("is narrow enough with a kind beside it", () => {
    expect(
      validateRule(rule({ boundary: undefined, cause: "store mysql:Session" })),
    ).toBeNull();
  });
});

describe("applySuppressions", () => {
  it("never matches a behavioural finding with a rule for a PRD scenario", () => {
    const out = applySuppressions(
      [finding()],
      [rule({ scenario: "cancel twice" })],
    );
    expect(out[0].suppressed).toBeUndefined();
  });

  it("leaves unmatched findings untouched", () => {
    const [out] = applySuppressions(
      [finding()],
      [rule({ kind: "lowConfidence" })],
    );
    expect(out.suppressed).toBeUndefined();
  });

  it("annotates a matching finding with reason + default effect 'mark'", () => {
    const [out] = applySuppressions(
      [finding()],
      [rule({ reason: "accepted outage" })],
    );
    expect(out.suppressed).toEqual({
      reason: "accepted outage",
      effect: "mark",
    });
    expect(out.severity).toBe("warning");
  });

  it("downgrades severity and records the original when effect is 'downgrade'", () => {
    const [out] = applySuppressions(
      [finding({ severity: "error" })],
      [rule({ effect: "downgrade" })],
    );
    expect(out.severity).toBe("warning");
    expect(out.suppressed).toEqual({
      reason: "accepted",
      effect: "downgrade",
      originalSeverity: "error",
    });
  });

  it("removes a 'hide'-effect finding from the output", () => {
    const out = applySuppressions([finding()], [rule({ effect: "hide" })]);
    expect(out).toHaveLength(0);
  });

  it("keeps a 'hide'-effect finding when keepHidden is true", () => {
    const [out] = applySuppressions([finding()], [rule({ effect: "hide" })], {
      keepHidden: true,
    });
    expect(out.suppressed?.effect).toBe("hide");
  });

  it("applies the first matching rule only", () => {
    const rules: SuppressionRule[] = [
      rule({ effect: "hide", reason: "first" }),
      rule({ effect: "mark", reason: "second" }),
    ];
    const out = applySuppressions([finding()], rules);
    expect(out).toHaveLength(0); // hidden by first rule
  });

  it("normalizes boundary syntax (`:id` vs `{id}`) when matching", () => {
    const [out1] = applySuppressions(
      [finding()],
      [rule({ boundary: "GET /pet/{id}" })],
    );
    expect(out1.suppressed).toBeDefined();
    // Also accept uppercase/lowercase differences in static segments
    const [out2] = applySuppressions(
      [finding()],
      [rule({ boundary: "get /Pet/:id" })],
    );
    expect(out2.suppressed).toBeDefined();
  });

  it("matches on consumer.transitionId", () => {
    const rules: SuppressionRule[] = [
      SuppressionRuleSchema.parse({
        kind: "deadConsumerBranch",
        consumer: { transitionId: "ct-500" },
        reason: "x",
      }),
    ];
    const [out] = applySuppressions([finding()], rules);
    expect(out.suppressed?.reason).toBe("x");
  });

  it("does not match when consumer.transitionId differs", () => {
    const rules: SuppressionRule[] = [
      SuppressionRuleSchema.parse({
        kind: "deadConsumerBranch",
        consumer: { transitionId: "ct-OTHER" },
        reason: "x",
      }),
    ];
    const [out] = applySuppressions([finding()], rules);
    expect(out.suppressed).toBeUndefined();
  });

  it("matches a rule for any of the provider transitions one finding covers", () => {
    const grouped = finding({
      kind: "providerContractViolation",
      provider: {
        ...finding().provider,
        transitionId: "check_token:response:403",
        transitionIds: ["check_token:response:403", "check_mfa:response:403"],
      },
    });
    const ruleFor = (transitionId: string) =>
      SuppressionRuleSchema.parse({
        kind: "providerContractViolation",
        provider: { transitionId },
        reason: transitionId,
      });

    const [second] = applySuppressions(
      [grouped],
      [ruleFor("check_mfa:response:403")],
    );
    expect(second.suppressed?.reason).toBe("check_mfa:response:403");

    const [other] = applySuppressions(
      [grouped],
      [ruleFor("check_admin:response:403")],
    );
    expect(other.suppressed).toBeUndefined();
  });

  it("matches on provider.transitionId, and only that provider transition", () => {
    const providerFinding = finding({
      kind: "unhandledProviderCase",
      provider: { ...finding().provider, transitionId: "pt-410" },
    });
    const [hit] = applySuppressions(
      [providerFinding],
      [
        SuppressionRuleSchema.parse({
          kind: "unhandledProviderCase",
          provider: { transitionId: "pt-410" },
          reason: "x",
        }),
      ],
    );
    expect(hit.suppressed?.reason).toBe("x");

    const [miss] = applySuppressions(
      [providerFinding],
      [
        SuppressionRuleSchema.parse({
          kind: "unhandledProviderCase",
          provider: { transitionId: "pt-OTHER" },
          reason: "x",
        }),
      ],
    );
    expect(miss.suppressed).toBeUndefined();
  });

  it("leaves a consumer-side finding alone when the rule names a provider transition", () => {
    const [out] = applySuppressions(
      [finding()],
      [
        SuppressionRuleSchema.parse({
          kind: "deadConsumerBranch",
          provider: { transitionId: "ct-500" },
          reason: "x",
        }),
      ],
    );
    expect(out.suppressed).toBeUndefined();
  });

  it("matches on provider.summary", () => {
    const [out] = applySuppressions(
      [finding()],
      [
        SuppressionRuleSchema.parse({
          kind: "deadConsumerBranch",
          boundary: "GET /pet/:id",
          provider: { summary: "src/handlers/pet.ts::getPet" },
          reason: "x",
        }),
      ],
    );
    expect(out.suppressed?.reason).toBe("x");
  });

  it("keeps matching a document a rule names by file name, now that labels carry the path", () => {
    const declared = finding({
      provider: {
        summary: "cloudformation:services/alpha/template.yaml::OrdersQueue",
        location: {
          file: "cloudformation:services/alpha/template.yaml",
          range: { start: 1, end: 1 },
          exportName: null,
        },
      },
    });
    const [out] = applySuppressions(
      [declared],
      [
        SuppressionRuleSchema.parse({
          kind: "deadConsumerBranch",
          boundary: "GET /pet/:id",
          provider: { summary: "cloudformation:template.yaml::OrdersQueue" },
          reason: "x",
        }),
      ],
    );

    expect(out.suppressed?.reason).toBe("x");
  });

  it("does not read a rule naming source code as a file name to search for", () => {
    const [out] = applySuppressions(
      [finding()],
      [
        SuppressionRuleSchema.parse({
          kind: "deadConsumerBranch",
          boundary: "GET /pet/:id",
          provider: { summary: "pet.ts::getPet" },
          reason: "x",
        }),
      ],
    );

    expect(out.suppressed).toBeUndefined();
  });

  it("keeps a rule for one reader off another reader's document", () => {
    const declared = finding({
      provider: {
        summary: "serverless:services/alpha/template.yaml::OrdersQueue",
        location: {
          file: "serverless:services/alpha/template.yaml",
          range: { start: 1, end: 1 },
          exportName: null,
        },
      },
    });
    const [out] = applySuppressions(
      [declared],
      [
        SuppressionRuleSchema.parse({
          kind: "deadConsumerBranch",
          boundary: "GET /pet/:id",
          provider: { summary: "cloudformation:template.yaml::OrdersQueue" },
          reason: "x",
        }),
      ],
    );

    expect(out.suppressed).toBeUndefined();
  });

  it("broad-scope kind-only rule matches any finding of that kind", () => {
    const rules: SuppressionRule[] = [
      SuppressionRuleSchema.parse({
        kind: "deadConsumerBranch",
        scope: "broad",
        effect: "hide",
        reason: "x",
      }),
    ];
    const out = applySuppressions(
      [
        finding({ consumer: { ...finding().consumer, transitionId: "ct-a" } }),
        finding({ consumer: { ...finding().consumer, transitionId: "ct-b" } }),
        finding({ kind: "lowConfidence" }),
      ],
      rules,
    );
    // Both deadConsumerBranch findings hidden; lowConfidence left alone
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe("lowConfidence");
  });
});

// ---------------------------------------------------------------------------
// countsForThreshold: exit-code logic
// ---------------------------------------------------------------------------

describe("countsForThreshold", () => {
  it("un-suppressed findings count", () => {
    expect(countsForThreshold(finding())).toBe(true);
  });

  it("'mark' suppressions do not count", () => {
    expect(
      countsForThreshold({
        ...finding(),
        suppressed: { reason: "x", effect: "mark" },
      }),
    ).toBe(false);
  });

  it("'hide' suppressions do not count", () => {
    expect(
      countsForThreshold({
        ...finding(),
        suppressed: { reason: "x", effect: "hide" },
      }),
    ).toBe(false);
  });

  it("'downgrade' suppressions DO count, at the downgraded severity", () => {
    expect(
      countsForThreshold({
        ...finding(),
        suppressed: {
          reason: "x",
          effect: "downgrade",
          originalSeverity: "error",
        },
      }),
    ).toBe(true);
  });
});

describe("rules against deduped sources", () => {
  it("suppresses via a provider listed in sources, not only the representative", () => {
    const collapsed = finding({
      sources: [
        "src/handlers/pet.ts::getPet",
        "template.yml::cfn::GetPetIntegration",
      ],
    });
    const byContributor = rule({
      provider: { summary: "template.yml::cfn::GetPetIntegration" },
    });
    const [out] = applySuppressions([collapsed], [byContributor]);
    expect(out.suppressed).toBeDefined();
  });

  it("does not match sources when the rule also names a transition", () => {
    const collapsed = finding({
      sources: ["template.yml::cfn::GetPetIntegration"],
    });
    const withTransition = rule({
      provider: {
        summary: "template.yml::cfn::GetPetIntegration",
        transitionId: "t-200",
      },
    });
    const [out] = applySuppressions([collapsed], [withTransition]);
    expect(out.suppressed).toBeUndefined();
  });

  describe("a finding merged across the documents on its consumer side", () => {
    const collapsed = finding({
      consumer: {
        summary: "openapi:bundle.json::getPet",
        location: {
          file: "openapi:bundle.json",
          range: { start: 1, end: 1 },
          exportName: null,
        },
      },
      sources: ["openapi:bundle.json::getPet", "openapi:pets.yml::getPet"],
    });

    it("suppresses via any document listed in sources", () => {
      const byDocument = rule({
        consumer: { summary: "openapi:pets.yml::getPet" },
      });
      const [out] = applySuppressions([collapsed], [byDocument]);
      expect(out.suppressed).toBeDefined();
    });

    it("does not read the documents as providers", () => {
      const asProvider = rule({
        provider: { summary: "openapi:pets.yml::getPet" },
      });
      const [out] = applySuppressions([collapsed], [asProvider]);
      expect(out.suppressed).toBeUndefined();
    });
  });
});

describe("rules for a store", () => {
  const users = storageBinding({
    recognition: "prisma",
    storageSystem: "postgresql",
    scope: "default",
    container: "users",
  });

  function columnFinding(
    kind: Finding["kind"],
    field: string | undefined,
  ): Finding {
    const side = {
      summary: "prisma/schema.prisma::users",
      location: {
        file: "prisma/schema.prisma",
        range: { start: 1, end: 1 },
        exportName: null,
      },
    };
    return finding({
      kind,
      boundary: users,
      provider: side,
      consumer: { ...side, ...(field !== undefined ? { field } : {}) },
      description: `about ${field ?? "the table"}`,
    });
  }

  it("matches a rule that gives the store's label as its boundary", () => {
    const unused = columnFinding("boundaryFieldUnused", undefined);
    const [out] = applySuppressions(
      [unused],
      [rule({ kind: "boundaryFieldUnused", boundary: "postgresql:users" })],
    );
    expect(out.suppressed?.reason).toBe("accepted");
  });

  it("matches a field rule on that field only", () => {
    const findings = [
      columnFinding("boundaryShapeMismatch", "email"),
      columnFinding("boundaryShapeMismatch", "name"),
      columnFinding("boundaryShapeMismatch", undefined),
    ];
    const out = applySuppressions(findings, [
      rule({
        kind: "boundaryShapeMismatch",
        boundary: "postgresql:users",
        consumer: { field: "email" },
      }),
    ]);
    expect(out.map((f) => f.suppressed !== undefined)).toEqual([
      true,
      false,
      false,
    ]);
  });

  it("keeps a field rule off the same field of another table", () => {
    const elsewhere = {
      ...columnFinding("boundaryShapeMismatch", "email"),
      boundary: storageBinding({
        recognition: "prisma",
        storageSystem: "postgresql",
        scope: "default",
        container: "accounts",
      }),
    };
    const [out] = applySuppressions(
      [elsewhere],
      [
        rule({
          kind: "boundaryShapeMismatch",
          boundary: "postgresql:users",
          consumer: { field: "email" },
        }),
      ],
    );
    expect(out.suppressed).toBeUndefined();
  });
});

describe("rules for an environment read", () => {
  function readFinding(file: string, variable: string): Finding {
    const side = {
      summary: `${file}::chargeCard`,
      location: {
        file,
        range: { start: 1, end: 7 },
        exportName: "chargeCard",
      },
    };
    return finding({
      kind: "boundaryFieldUnknown",
      boundary: runtimeConfigBinding({ recognition: "@suss/runtime-node" }),
      provider: side,
      consumer: { ...side, field: variable },
      sources: ["cloudformation:template.yaml::Checkout"],
      description: `process.env.${variable} read by chargeCard is not declared`,
      severity: "error",
    });
  }

  const accepted = rule({
    kind: "boundaryFieldUnknown",
    boundary: "runtime-config STRIPE_API_KEY",
    consumer: { field: "STRIPE_API_KEY" },
  });

  it("is at the boundary and the variable", () => {
    expect(
      findingRuleBoundaryKey(
        readFinding("src/lib/payments.ts", "STRIPE_API_KEY"),
      ),
    ).toBe("runtime-config STRIPE_API_KEY");
  });

  it("matches a rule that gives the variable, and passes as a narrow rule", () => {
    const [out] = applySuppressions(
      [readFinding("src/lib/payments.ts", "STRIPE_API_KEY")],
      [accepted],
    );
    expect(validateRule(accepted)).toBeNull();
    expect(out.suppressed?.reason).toBe("accepted");
  });

  it("keeps matching after the code that reads the variable moves to another file", () => {
    const [out] = applySuppressions(
      [readFinding("src/billing/payments.ts", "STRIPE_API_KEY")],
      [accepted],
    );
    expect(out.suppressed?.reason).toBe("accepted");
  });

  it("does not match a read of another variable", () => {
    const [out] = applySuppressions(
      [readFinding("src/lib/payments.ts", "STRIPE_WEBHOOK_SECRET")],
      [accepted],
    );
    expect(out.suppressed).toBeUndefined();
  });

  it("leaves a column finding between two declarations of a table at its store", () => {
    const users = storageBinding({
      recognition: "prisma",
      storageSystem: "postgresql",
      scope: "default",
      container: "users",
    });
    const side = {
      summary: "prisma/schema.prisma::users",
      location: {
        file: "prisma/schema.prisma",
        range: { start: 1, end: 1 },
        exportName: null,
      },
    };
    expect(
      findingRuleBoundaryKey(
        finding({
          boundary: users,
          provider: side,
          consumer: { ...side, field: "email" },
        }),
      ),
    ).toBe("postgresql:users");
  });
});

describe("rules that accept a variable for some deployments", () => {
  function readIn(...deployments: string[]): Finding {
    const side = {
      summary: "src/lib/payments.ts::chargeCard",
      location: {
        file: "src/lib/payments.ts",
        range: { start: 1, end: 7 },
        exportName: "chargeCard",
      },
    };
    return finding({
      kind: "boundaryFieldUnknown",
      boundary: runtimeConfigBinding({ recognition: "@suss/runtime-node" }),
      provider: side,
      consumer: { ...side, field: "STRIPE_API_KEY" },
      sources: deployments.map((d) => `cloudformation:template.yaml::${d}`),
      description:
        "process.env.STRIPE_API_KEY read by chargeCard is not declared",
      severity: "error",
    });
  }

  function acceptFor(...deployments: string[]): SuppressionRule {
    return rule({
      kind: "boundaryFieldUnknown",
      boundary: "runtime-config STRIPE_API_KEY",
      consumer: { field: "STRIPE_API_KEY" },
      deployments,
      reason: `injected in ${deployments.join(" and ")}`,
    });
  }

  it("suppresses a finding when the rule lists every deployment it is against", () => {
    const [out] = applySuppressions(
      [readIn("Checkout", "Refund")],
      [acceptFor("Checkout", "Refund")],
    );
    expect(out.suppressed?.reason).toBe("injected in Checkout and Refund");
  });

  it("keeps a finding for the deployments the rule leaves out", () => {
    const [out] = applySuppressions(
      [readIn("Checkout", "Refund")],
      [acceptFor("Checkout")],
    );
    expect(out.suppressed).toBeUndefined();
    expect(out.sources).toEqual(["cloudformation:template.yaml::Refund"]);
  });

  it("suppresses a finding that two rules cover between them, with the second rule's reason", () => {
    const [out] = applySuppressions(
      [readIn("Checkout", "Refund")],
      [acceptFor("Checkout"), acceptFor("Refund")],
    );
    expect(out.suppressed?.reason).toBe("injected in Refund");
  });

  it("reports a deployment added after the rule was written", () => {
    const [out] = applySuppressions(
      [readIn("Checkout", "Refund", "Invoice")],
      [acceptFor("Checkout", "Refund")],
    );
    expect(out.suppressed).toBeUndefined();
    expect(out.sources).toEqual(["cloudformation:template.yaml::Invoice"]);
  });

  it("does not take a deployment off a read of another variable", () => {
    const other = {
      ...readIn("Checkout"),
      consumer: {
        ...readIn("Checkout").consumer,
        field: "STRIPE_WEBHOOK_SECRET",
      },
    };
    const [out] = applySuppressions([other], [acceptFor("Checkout")]);
    expect(out.suppressed).toBeUndefined();
    expect(out.sources).toEqual(["cloudformation:template.yaml::Checkout"]);
  });

  it("never matches a finding that is not about one read", () => {
    const [out] = applySuppressions(
      [finding()],
      [rule({ deployments: ["Checkout"] })],
    );
    expect(out.suppressed).toBeUndefined();
  });

  it("refuses an empty list of deployments", () => {
    expect(() => rule({ deployments: [] })).toThrow();
  });
});
