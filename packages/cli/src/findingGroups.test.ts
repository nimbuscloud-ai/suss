import { describe, expect, it } from "vitest";

import { restBinding } from "@suss/behavioral-ir";
import { applySuppressions, SuppressionRuleSchema } from "@suss/checker";

import { renderFindings, reportedGroups } from "./check.js";

import type { Finding, FindingCause } from "@suss/behavioral-ir";

function side(file: string, name: string): Finding["provider"] {
  return {
    summary: `${file}::${name}`,
    location: { file, range: { start: 4, end: 9 }, exportName: name },
  };
}

/** One finding on `GET /<name>`, between its handler and the document. */
function finding(name: string, over: Partial<Finding> = {}): Finding {
  return {
    kind: "providerContractViolation",
    boundary: restBinding({
      transport: "http",
      recognition: "express",
      method: "GET",
      path: `/${name}`,
    }),
    provider: side(`src/${name}.ts`, name),
    consumer: side("openapi.yaml", name),
    description: "The handler sends 403, which the document does not declare",
    severity: "error",
    ...over,
  };
}

const OUTCOME: FindingCause = {
  kind: "outcome",
  key: "outcome requireLogin",
  description: "comes from requireLogin (src/auth.ts:12)",
};

/** A finding about what one middleware sends, which cites the transition when it has one. */
function fromMiddleware(name: string, transitionId?: string): Finding {
  return finding(name, {
    provider: {
      ...side(`src/${name}.ts`, name),
      ...(transitionId === undefined ? {} : { transitionId }),
    },
    causes: [OUTCOME],
  });
}

function place(key: string): FindingCause {
  return { kind: "shape", key, description: `differs at ${key}` };
}

describe("why a finding is low confidence", () => {
  it("lists each reason on a line of its own when there are several", () => {
    const output = renderFindings([
      finding("orders", {
        confidence: {
          level: "low",
          reasons: [
            "suss could not evaluate STATUS",
            "suss read the handler in part",
          ],
        },
      }),
    ]);

    expect(output).toContain(
      [
        "  confidence: low, because:",
        "    suss could not evaluate STATUS",
        "    suss read the handler in part",
      ].join("\n"),
    );
  });

  it("says only that it is low when nothing recorded a reason", () => {
    const output = renderFindings([
      finding("orders", { confidence: { level: "low", reasons: [] } }),
    ]);

    expect(output).toContain("  confidence: low\n");
  });
});

describe("the sides printed under a finding", () => {
  it("prints the caller and the service for a call to a missing route, and no provider", () => {
    const caller = side("lib/panel.ts", "loadSummary");
    const output = renderFindings([
      finding("summary", {
        kind: "restMethodOnUnknownPath",
        provider: caller,
        consumer: caller,
        target: { service: "shop", routes: 1, nearby: [] },
      }),
    ]);

    expect(output).toContain(
      [
        "  consumer: lib/panel.ts::loadSummary (lib/panel.ts:4)",
        "  service: shop, 1 route read",
      ].join("\n"),
    );
    expect(output).not.toContain("provider:");
    expect(output).toContain(
      '      consumer: { summary: "lib/panel.ts::loadSummary" }',
    );
  });

  it("calls a service with no name unnamed, and counts its routes", () => {
    const caller = side("lib/panel.ts", "loadSummary");
    const output = renderFindings([
      finding("summary", {
        kind: "restMethodOnUnknownPath",
        provider: caller,
        consumer: caller,
        target: { service: "", routes: 3, nearby: [] },
      }),
    ]);

    expect(output).toContain("  service: (unnamed), 3 routes read");
  });

  it("lists the documents merged into a finding under the side they replace", () => {
    const merged = finding("orders");
    const output = renderFindings([
      {
        ...merged,
        sources: [merged.consumer.summary, "legacy.yaml::orders"],
      },
    ]);

    expect(output).toContain("also from: legacy.yaml::orders");
    expect(output).not.toContain(`also from: ${merged.consumer.summary}`);
  });
});

describe("the rule printed under a group", () => {
  it("accepts the whole group by its transition when that picks out nothing else", () => {
    const group = [
      fromMiddleware("orders", "requireLogin:403"),
      fromMiddleware("teams", "requireLogin:403"),
    ];

    expect(reportedGroups(group)).toMatchObject([
      {
        rule: {
          rule: {
            kind: "providerContractViolation",
            provider: { transitionId: "requireLogin:403" },
          },
          accepts: "group",
          alsoAccepts: 0,
        },
      },
    ]);
  });

  it("prints no rule when the outcome cites no transition", () => {
    const group = [fromMiddleware("orders"), fromMiddleware("teams")];

    expect(reportedGroups(group)).toMatchObject([
      { cause: OUTCOME, rule: null },
    ]);
    expect(renderFindings(group)).not.toContain("to silence it");
  });

  it("falls back to the first boundary's rule when the transition covers a finding outside the group", () => {
    const group = [
      fromMiddleware("orders", "requireLogin:403"),
      fromMiddleware("teams", "requireLogin:403"),
    ];
    const body = finding("users", {
      provider: {
        ...side("src/users.ts", "users"),
        transitionId: "requireLogin:403",
      },
      description: "The 403 body has no error field, which the document needs",
    });

    expect(reportedGroups([...group, body])[0]).toMatchObject({
      rule: {
        rule: {
          kind: "providerContractViolation",
          boundary: "GET /orders",
          provider: { transitionId: "requireLogin:403" },
        },
        accepts: "first",
        alsoAccepts: 1,
      },
    });
    const output = renderFindings([...group, body]);
    expect(output).toContain(
      "to silence it at the first boundary, add to the rules in .sussignore.yml:",
    );
    expect(output).toContain(
      "Without the boundary line the rule would also accept 1 other finding that cites this transition.",
    );
  });

  it("counts the findings the transition covers when there are several", () => {
    const group = [
      fromMiddleware("orders", "requireLogin:403"),
      fromMiddleware("teams", "requireLogin:403"),
    ];
    const others = ["users", "plans"].map((name) =>
      finding(name, {
        provider: {
          ...side(`src/${name}.ts`, name),
          transitionId: "requireLogin:403",
        },
        description: `The 403 body of ${name} has no error field`,
      }),
    );

    expect(renderFindings([...group, ...others])).toContain(
      "Without the boundary line the rule would also accept 2 other findings that cite this transition.",
    );
  });

  it("falls back to the first boundary's rule when the group's findings cite different transitions", () => {
    const group = [
      fromMiddleware("orders", "requireLogin:403"),
      fromMiddleware("teams", "requireLogin:403:second"),
    ];

    const output = renderFindings(group);
    expect(output).toContain("to silence it at the first boundary");
    expect(output).not.toContain("Without the boundary line");
  });

  it("lists every place of a body group, and the rule accepts the group and nothing that differs elsewhere", () => {
    const places = [place("items[].total"), place("items[].paidAt")];
    const bodies = ["orders", "invoices"].map((name) =>
      finding(name, { causes: places }),
    );
    const elsewhere = finding("teams", {
      causes: [...places, place("owner.email")],
    });

    const output = renderFindings([...bodies, elsewhere]);
    expect(output).toContain(
      "cause: differs at items[].total; differs at items[].paidAt",
    );
    expect(output).toContain(
      [
        "  to silence it at both, add to the rules in .sussignore.yml:",
        "    - kind: providerContractViolation",
        "      cause:",
        '        - "items[].total"',
        '        - "items[].paidAt"',
        "      reason: TODO say why you accept this",
      ].join("\n"),
    );

    const rule = reportedGroups([...bodies, elsewhere])[0]?.rule?.rule;
    const marked = applySuppressions(
      [...bodies, elsewhere],
      [SuppressionRuleSchema.parse({ ...rule, reason: "accepted" })],
    );
    expect(marked.map((f) => f.suppressed !== undefined)).toEqual([
      true,
      true,
      false,
    ]);
  });
});
