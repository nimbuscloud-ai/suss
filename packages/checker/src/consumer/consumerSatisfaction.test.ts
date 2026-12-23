import { describe, expect, it } from "vitest";

import {
  unfollowedCallGap,
  withWrapperMetadata,
  wrapperIndex,
} from "@suss/behavioral-ir";

import {
  consumer,
  opaqueResponse,
  provider,
  rangeResponse,
  response,
  statusEq,
  transition,
  unreadOutcomeGap,
} from "../__fixtures__/pairs.js";
import { checkConsumerSatisfaction } from "./consumerSatisfaction.js";

import type { Predicate } from "@suss/behavioral-ir";

describe("checkConsumerSatisfaction", () => {
  it("reports no findings when every consumer-expected status is produced", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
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
    expect(checkConsumerSatisfaction(p, c)).toEqual([]);
  });

  it("emits deadConsumerBranch when consumer handles a status provider never produces", () => {
    const p = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-410", {
        conditions: [statusEq(410)],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkConsumerSatisfaction(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("deadConsumerBranch");
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].description).toContain("410");
    expect(findings[0].consumer.transitionId).toBe("ct-410");
  });

  it("treats a status inside a declared range as produced", () => {
    const p = provider("getPet", [
      transition("t-2xx", {
        output: rangeResponse(),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
      transition("t-4xx", {
        output: rangeResponse(),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("PetPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkConsumerSatisfaction(p, c)).toEqual([]);
  });

  it("still reports a status outside every declared range as dead", () => {
    const p = provider("getPet", [
      transition("t-2xx", {
        output: rangeResponse(),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
    ]);
    const c = consumer("PetPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkConsumerSatisfaction(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("deadConsumerBranch");
    expect(findings[0].description).toContain("404");
  });

  it("treats every status as produced when the provider has a catch-all default", () => {
    const p = provider("getPet", [
      transition("t-200", { output: response(200) }),
      transition("t-default", { output: rangeResponse(), isDefault: true }),
    ]);
    const c = consumer("PetPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkConsumerSatisfaction(p, c)).toEqual([]);
  });

  it("calls the branch dead at low confidence when nothing about the provider was read", () => {
    const p = {
      ...provider("getUser", []),
      gaps: [unreadOutcomeGap("the handler comes from outside this file")],
    };
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkConsumerSatisfaction(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: "deadConsumerBranch",
      severity: "warning",
      confidence: {
        level: "low",
        reasons: [
          "suss didn't read anything of what the provider sends, so it may send this status",
        ],
      },
    });
  });

  it("calls the branch dead at low confidence when the provider has an opaque status", () => {
    const p = provider("getUser", [
      transition("t-dyn", { output: opaqueResponse() }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-410", {
        conditions: [statusEq(410)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkConsumerSatisfaction(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      kind: "deadConsumerBranch",
      severity: "warning",
      confidence: { level: "low" },
    });
  });

  describe("a provider behind a wrapper", () => {
    const AXIOM = { file: "lib/axiom.ts", name: "withAxiom" };
    const routed = {
      ...provider("getUser", [
        transition("t-200", { output: response(200), isDefault: true }),
      ]),
      metadata: withWrapperMetadata(undefined, { applied: [AXIOM] }),
    };
    const expecting = (status: number) =>
      consumer("UserPage", [
        transition(`ct-${status}`, {
          conditions: [statusEq(status)],
          output: { type: "return", value: null },
        }),
      ]);

    it("calls a failure branch dead at low confidence when the run has no summary for the wrapper", () => {
      const findings = checkConsumerSatisfaction(
        routed,
        expecting(401),
        wrapperIndex([]),
      );
      expect(findings.map((f) => f.kind)).toEqual(["deadConsumerBranch"]);
      expect(findings[0]?.confidence?.reasons).toEqual([
        "suss did not read all of withAxiom (lib/axiom.ts), which runs on the route and may send this status",
      ]);
    });

    it("still calls a success branch dead, since a wrapper that stops a request does not send one", () => {
      const findings = checkConsumerSatisfaction(
        routed,
        expecting(204),
        wrapperIndex([]),
      );
      expect(findings.map((f) => f.kind)).toEqual(["deadConsumerBranch"]);
    });

    it("calls a failure branch dead when the wrapper was read and sends nothing of its own", () => {
      const withAxiom = {
        ...provider("withAxiom", [
          transition("t-next", {
            output: { type: "delegate", to: "handler" },
            isDefault: true,
          }),
        ]),
        location: {
          file: AXIOM.file,
          range: { start: 1, end: 9 },
          exportName: null,
        },
      };
      const findings = checkConsumerSatisfaction(
        routed,
        expecting(401),
        wrapperIndex([withAxiom]),
      );
      expect(findings.map((f) => f.kind)).toEqual(["deadConsumerBranch"]);
    });
  });

  it("emits one finding per unmatched expected status", () => {
    const p = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-410", {
        conditions: [statusEq(410)],
        output: { type: "return", value: null },
      }),
      transition("ct-418", {
        conditions: [statusEq(418)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkConsumerSatisfaction(p, c);
    expect(findings).toHaveLength(2);
    const expectedStatuses = findings
      .map((f) => f.consumer.transitionId)
      .sort();
    expect(expectedStatuses).toEqual(["ct-410", "ct-418"]);
  });

  it.each([
    [401, "low"],
    [204, "high"],
  ])(
    "with a hook it didn't read on the route, reports a branch on %s at %s confidence",
    (status, level) => {
      const p = {
        ...provider("getUser", [
          transition("t-200", { output: response(200), isDefault: true }),
        ]),
        gaps: [
          unfollowedCallGap({
            callee: "app.authenticate",
            reason: "unfollowedHook",
          }),
        ],
      };
      const c = consumer("UserPage", [
        transition("ct", {
          conditions: [statusEq(status)],
          output: { type: "return", value: null },
        }),
      ]);
      const [finding] = checkConsumerSatisfaction(p, c);
      expect(finding?.kind).toBe("deadConsumerBranch");
      expect(finding?.confidence?.level ?? "high").toBe(level);
      expect(finding?.confidence?.reasons ?? []).toEqual(
        level === "low" ? [expect.stringContaining("app.authenticate")] : [],
      );
    },
  );

  it("recognises pack-defined status accessors via metadata", () => {
    // Consumer comes from a hypothetical pack whose response object exposes
    // the HTTP status as `.responseStatus` rather than `.status`. Without
    // metadata, the checker would not see the comparison as a status
    // predicate and would think every consumer expectation went unmatched.
    const responseStatusEq = (status: number): Predicate => ({
      type: "comparison",
      op: "eq",
      left: {
        type: "derived",
        from: { type: "dependency", name: "client.get", accessChain: [] },
        derivation: { type: "propertyAccess", property: "responseStatus" },
      },
      right: { type: "literal", value: status },
    });

    const p = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
      transition("t-410", { output: response(410) }),
    ]);
    const c = consumer(
      "UserPage",
      [
        transition("ct-410", {
          conditions: [responseStatusEq(410)],
          output: { type: "return", value: null },
        }),
      ],
      { http: { statusAccessors: ["responseStatus"] } },
    );
    expect(checkConsumerSatisfaction(p, c)).toEqual([]);
  });
});
