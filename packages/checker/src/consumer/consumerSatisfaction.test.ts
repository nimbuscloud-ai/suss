import { describe, expect, it } from "vitest";

import {
  unfollowedCallGap,
  withWrapperMetadata,
  wrapperIndex,
  wrapperOutcomesFor,
} from "@suss/behavioral-ir";

import {
  consumer,
  negated,
  opaqueResponse,
  provider,
  rangeResponse,
  response,
  statusEq,
  testedInHandle,
  transition,
  unreadOutcomeGap,
} from "../__fixtures__/pairs.js";
import { checkConsumerSatisfaction } from "./consumerSatisfaction.js";

import type {
  LibraryOutcomes,
  Predicate,
  Transition,
  UnreadWrapper,
} from "@suss/behavioral-ir";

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

  describe("a status that a function the consumer calls tests", () => {
    const p = provider("listLines", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const output = { type: "return", value: null } as const;
    const is422 = transition("ct-422", { conditions: [statusEq(422)], output });
    const goesOn = transition("ct-default", {
      conditions: [negated(statusEq(422))],
      output,
      isDefault: true,
    });
    const is409 = transition("ct-409", {
      conditions: [negated(statusEq(422)), statusEq(409)],
      output,
    });
    const dead = (...transitions: Transition[]) =>
      checkConsumerSatisfaction(p, consumer("loadLines", transitions)).map(
        ({ consumer: { transitionId }, description }) =>
          `${transitionId} ${description.match(/\d{3}/)?.[0]}`,
      );

    it("leaves the status out, on the path that has it and on the one that doesn't", () => {
      expect(
        dead(
          testedInHandle(is422, statusEq(422)),
          testedInHandle(goesOn, negated(statusEq(422))),
        ),
      ).toEqual([]);
    });

    it("still reports the status the consumer tests itself on the same path", () => {
      expect(dead(testedInHandle(is409, negated(statusEq(422))))).toEqual([
        "ct-409 409",
      ]);
    });

    it("reports both when the summary doesn't say what the function tests", () => {
      expect(dead(is409)).toEqual(["ct-409 422", "ct-409 409"]);
    });
  });

  it("says nothing about a branch on a 5xx, which any server can send", () => {
    const p = provider("getUser", [
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer(
      "UserPage",
      [499, 500, 503].map((status) =>
        transition(`ct-${status}`, {
          conditions: [statusEq(status)],
          output: { type: "return", value: null },
        }),
      ),
    );
    const dead = checkConsumerSatisfaction(p, c);
    expect(dead.map((one) => one.consumer.transitionId)).toEqual(["ct-499"]);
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

    describe("from a library, whose pack lists what it sends", () => {
      const REFUSED = "the request has no valid credentials";
      /** The route the way composition leaves it, with the refusal beside its own outcome. */
      const behind = (library: LibraryOutcomes) => {
        const basicAuth = {
          file: "hono/basic-auth",
          name: "basicAuth",
          library,
        };
        return {
          ...provider("getUser", [
            ...(wrapperOutcomesFor(wrapperIndex([]), basicAuth)?.transitions ??
              []),
            transition("t-200", { output: response(200), isDefault: true }),
          ]),
          metadata: withWrapperMetadata(undefined, { applied: [basicAuth] }),
        };
      };
      const refuses = [{ when: REFUSED, status: 401 }];
      const finding = (library: LibraryOutcomes, status: number) =>
        checkConsumerSatisfaction(
          behind(library),
          expecting(status),
          wrapperIndex([]),
        );

      it("takes the listed status as one the route sends", () => {
        expect(finding({ refuses }, 401)).toEqual([]);
      });

      it("calls another failure branch dead at the usual confidence when the list is all of it", () => {
        const [dead] = finding({ refuses }, 403);

        expect(dead?.kind).toBe("deadConsumerBranch");
        expect(dead?.confidence?.level).not.toBe("low");
      });

      it("calls it dead at low confidence when the library may send something else", () => {
        const because = "a passport strategy can send another status";
        const [dead] = finding({ refuses, mayAlso: { because } }, 403);

        expect(dead?.confidence).toMatchObject({
          level: "low",
          reasons: [
            "suss did not read all of basicAuth (hono/basic-auth), which runs on the route and may send this status",
          ],
        });
      });

      it("takes a status the library may send as one a client is right to handle", () => {
        const mayAlso = {
          because: "a body it can't parse gets a 400",
          statuses: [400, 413],
        };

        expect(finding({ refuses: [], mayAlso }, 400)).toEqual([]);
        expect(finding({ refuses: [], mayAlso }, 413)).toEqual([]);
      });

      it("keeps the usual confidence for a status the library doesn't send", () => {
        const mayAlso = {
          because: "a body it can't parse gets a 400",
          statuses: [400, 413],
        };
        const [dead] = finding({ refuses: [], mayAlso }, 401);

        expect(dead?.kind).toBe("deadConsumerBranch");
        expect(dead?.confidence?.level).not.toBe("low");
      });

      it("calls it dead at low confidence when the code passes a status suss couldn't read", () => {
        const [dead] = finding(
          { refuses: [{ when: REFUSED, status: { unread: "statusFor()" } }] },
          403,
        );

        expect(dead?.confidence?.level).toBe("low");
      });
    });

    describe("nobody could read", () => {
      const behind = (runs: UnreadWrapper["runs"]) => ({
        ...routed,
        metadata: withWrapperMetadata(undefined, {
          applied: [
            {
              file: "src/app.ts",
              name: "guard requireKey",
              unread: { callee: "requireKey", kind: "guard", runs },
            },
          ],
        }),
      });
      const confidenceIn = (runs: UnreadWrapper["runs"], status: number) =>
        checkConsumerSatisfaction(
          behind(runs),
          expecting(status),
          wrapperIndex([]),
        ).map(({ confidence }) => confidence);

      it.each([302, 401, 429])(
        "calls a branch on %i dead at low confidence, since a guard may send it",
        (status) => {
          expect(confidenceIn("before", status)).toEqual([
            expect.objectContaining({
              level: "low",
              reasons: [
                "suss did not read all of guard requireKey (src/app.ts), which runs on the route and may send this status",
              ],
            }),
          ]);
        },
      );

      it("still calls a branch on a success dead, since no guard sends one", () => {
        const [confidence] = confidenceIn("before", 204);

        expect(confidenceIn("before", 204)).toHaveLength(1);
        expect(confidence?.level).not.toBe("low");
      });

      it("doubts a success too when the handler hands it the whole request", () => {
        expect(confidenceIn("inside", 204)).toEqual([
          expect.objectContaining({
            level: "low",
            reasons: [
              "the handler hands the request to guard requireKey (src/app.ts), which suss did not read and which may send this status",
            ],
          }),
        ]);
      });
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
