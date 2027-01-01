import { describe, expect, it } from "vitest";

import {
  readHttpMetadata,
  refusedFor,
  withHttpMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import {
  bodyFieldTruthy,
  catchEntry,
  consumer,
  failureMayGoEitherWay,
  followsRedirects,
  negated,
  opaqueResponse,
  provider,
  rangeResponse,
  recordBody,
  response,
  statusEq,
  statusInRange,
  successFlag,
  throwsOnFailure,
  transition,
  unreadOutcomeGap,
} from "../__fixtures__/pairs.js";
import { checkProviderCoverage } from "./providerCoverage.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

describe("checkProviderCoverage", () => {
  it("reports no findings when consumer explicitly handles every provider status", () => {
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
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("emits unhandledProviderCase when consumer has no default and misses a provider status", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-410", { output: response(410) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("unhandledProviderCase");
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].description).toContain("410");
    expect(findings[0].provider.transitionId).toBe("t-410");
  });

  it("reports an error handler's status at low confidence when the run could not tell whether it catches the throw", () => {
    const uncertain = {
      ...transition("t-403", { output: response(403) }),
      metadata: withWrapperMetadata(undefined, {
        from: { file: "app/controllers/base.rb", name: "refuse", onThrow: true },
        catchUncertain: true,
      }),
    };
    const p = provider("getUser", [
      uncertain,
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([
      expect.objectContaining({
        kind: "unhandledProviderCase",
        severity: "warning",
        confidence: {
          level: "low",
          reasons: [
            "an error handler adds this outcome, and suss could not tell whether it catches what the route throws",
          ],
        },
      }),
    ]);
  });

  it("treats a consumer default branch as covering 2xx statuses", () => {
    const p = provider("getUser", [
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
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("does NOT treat a consumer default as covering non-2xx statuses", () => {
    const p = provider("getUser", [
      transition("t-500", { output: response(500) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("500");
  });

  describe("past a 404 test, with a closing if that has no else", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-422", { output: response(422) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const truthy = (subject: ValueRef): Predicate => ({
      type: "truthinessCheck",
      subject,
      negated: false,
    });
    const reported = (test: Predicate) => {
      const past = [negated(statusEq(404))];
      const goesOn = (id: string, conditions: Predicate[]) =>
        transition(id, {
          conditions: [...past, ...conditions],
          output: { type: "return", value: null },
          isDefault: conditions.length === 0,
        });
      const c = consumer("UserPage", [
        transition("ct-404", {
          conditions: [statusEq(404)],
          output: { type: "throw", exceptionType: "Error", message: null },
        }),
        goesOn("ct-rejoined", []),
        goesOn("ct-arm", [test]),
        goesOn("ct-other-arm", [negated(test)]),
      ]);
      return checkProviderCoverage(p, c).map(({ description }) => description);
    };

    it("reports the other failure when the if tests something the response can't change", () => {
      const verbose = truthy({ type: "input", inputRef: "verbose", path: [] });
      expect(reported(verbose)).toEqual([expect.stringContaining("422")]);
    });

    it("reports nothing when the if may test the response", () => {
      const isFailure = truthy({
        type: "dependency",
        name: "isFailure",
        accessChain: [],
      });
      const unread: Predicate = {
        type: "opaque",
        sourceText: "isFailure(res)",
        reason: "unsupportedSyntax",
      };
      expect(reported(isFailure)).toEqual([]);
      expect(reported(unread)).toEqual([]);
      expect(reported(statusInRange(400, 599))).toEqual([]);
    });
  });

  it("reads an else arm as covering every status its guard left over", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-500", { output: response(500) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-else", {
        conditions: [negated(statusEq(404))],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  describe("the path past a guard with no else", () => {
    const sends = (...statuses: number[]) =>
      provider(
        "getUser",
        statuses.map((status) =>
          transition(`t-${status}`, { output: response(status) }),
        ),
      );
    /** A consumer that returns on `guard` and leaves the rest to `leftover`. */
    const past = (guard: Predicate, leftover: Transition["output"]) =>
      consumer("UserPage", [
        transition("ct-guard", {
          conditions: [guard],
          output: { type: "return", value: null },
        }),
        transition("ct-fallthrough", {
          conditions: [negated(guard)],
          output: leftover,
          isDefault: true,
        }),
      ]);
    const returns: Transition["output"] = { type: "return", value: null };
    const throws: Transition["output"] = {
      type: "throw",
      exceptionType: "Error",
      message: null,
    };
    const unhandled = (p: BehavioralSummary, c: BehavioralSummary) =>
      checkProviderCoverage(p, c).map((f) => f.description);

    it("covers the failures when the guard took every success", () => {
      const c = past(statusEq(200), returns);
      expect(unhandled(sends(200, 404), c)).toEqual([]);
    });

    it("covers whatever the guard left when it throws", () => {
      const c = past(statusEq(404), throws);
      expect(unhandled(sends(200, 404, 422), c)).toEqual([]);
    });

    it("covers no failure when a success gets there too", () => {
      expect(unhandled(sends(200, 404, 422), past(statusEq(404), returns))).toEqual([
        expect.stringContaining("422"),
      ]);
    });

    it("covers the failures past one of several successes when it leaves the body alone", () => {
      const several = sends(200, 201, 404);
      expect(unhandled(several, past(statusEq(200), returns))).toEqual([]);

      const reads = (body: TypeShape, output: Transition["output"]) => {
        const c = past(statusEq(200), output);
        const [guard, leftover] = c.transitions;
        return {
          ...c,
          transitions: [
            guard,
            {
              ...leftover,
              expectedInput: {
                type: "record" as const,
                properties: { body },
              },
            },
          ],
        };
      };
      const unread: TypeShape = { type: "unknown" };
      const returnsNull: Transition["output"] = {
        type: "return",
        value: { type: "null" },
      };
      expect(unhandled(several, reads(unread, returnsNull))).toEqual([]);

      const missed = [expect.stringContaining("404")];
      expect(unhandled(several, reads(unread, returns))).toEqual(missed);
      expect(
        unhandled(several, reads(recordBody("title"), returnsNull)),
      ).toEqual(missed);
    });

    it("reads a guard that also tests something else by the statuses it takes", () => {
      const named = (status: Predicate): Predicate => ({
        type: "compound",
        op: "and",
        operands: [status, bodyFieldTruthy("name")],
      });
      expect(
        unhandled(sends(200, 404), past(named(statusEq(200)), returns)),
      ).toEqual([]);
      expect(
        unhandled(
          sends(200, 404),
          past(named({ ...statusEq(404), op: "neq" } as Predicate), returns),
        ),
      ).toEqual([expect.stringContaining("404")]);
    });

    it("covers no failure when suss can't list the successes", () => {
      const p = provider("getUser", [
        transition("t-404", { output: response(404) }),
      ]);
      expect(unhandled(p, past(statusEq(422), returns))).toEqual([
        expect.stringContaining("404"),
      ]);
    });
  });

  it("counts the status one side of an or tests, whatever the other side asks", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const orStale = (status: Predicate) =>
      consumer("UserPage", [
        transition("ct-or", {
          conditions: [
            {
              type: "compound",
              op: "or",
              operands: [status, bodyFieldTruthy("stale")],
            },
          ],
          output: { type: "return", value: null },
        }),
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]);
    expect(checkProviderCoverage(p, orStale(negated(statusEq(200))))).toEqual([]);
    expect(
      checkProviderCoverage(p, orStale(statusEq(422))).map((f) => f.kind),
    ).toEqual(["unhandledProviderCase"]);
  });

  it("counts a guard on a field only the failing body returns", () => {
    const p = provider("banLink", [
      transition("t-404", { output: response(404, recordBody("error")) }),
      transition("t-200", {
        output: response(200, recordBody("link")),
        isDefault: true,
      }),
    ]);
    const c = consumer("BanLink", [
      transition("ct-error", {
        conditions: [bodyFieldTruthy("error")],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("does not count a field both the failing and the succeeding body return", () => {
    const p = provider("banLink", [
      transition("t-404", { output: response(404, recordBody("message")) }),
      transition("t-200", {
        output: response(200, recordBody("message")),
        isDefault: true,
      }),
    ]);
    const c = consumer("BanLink", [
      transition("ct-default", {
        conditions: [bodyFieldTruthy("message")],
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("404");
  });

  describe("an arm for a field only a success can make truthy", () => {
    const bodyRead = (field: string): ValueRef => ({
      type: "dependency",
      name: "res",
      accessChain: ["body", field],
    });
    const missing = (subject: ValueRef): Predicate => ({
      type: "negation",
      operand: { type: "truthinessCheck", subject, negated: false },
    });
    const faviconProvider = (
      failing: TypeShape,
      succeeding: TypeShape = recordBody("exists", "url"),
    ): BehavioralSummary =>
      provider("checkFavicon", [
        transition("t-400", { output: response(400, recordBody("error")) }),
        transition("t-500", { output: response(500, failing) }),
        transition("t-200", {
          output: response(200, succeeding),
          isDefault: true,
        }),
        transition("t-throw", {
          output: { type: "throw", exceptionType: "Error", message: null },
        }),
      ]);
    const existsFalse: TypeShape = {
      type: "record",
      properties: {
        exists: { type: "literal", value: false },
        error: { type: "text" },
      },
    };
    // `if (data.exists) setLogo(data.url) else log(...)`, with the
    // else's call written only when the test passes, or left out.
    const elseArm = (subject: ValueRef, acts: boolean): Transition => ({
      ...transition("ct-else", {
        conditions: [missing(subject)],
        output: { type: "return", value: null },
      }),
      effects: acts
        ? [
            {
              type: "invocation",
              callee: "log",
              args: [],
              async: false,
              preconditions: [missing(subject)],
            },
          ]
        : [],
    });
    const faviconConsumer = (arm: Transition): BehavioralSummary =>
      consumer("CreateWorkspaceForm", [
        transition("ct-exists", {
          conditions: [bodyFieldTruthy("exists")],
          output: { type: "return", value: null },
        }),
        arm,
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]);
    const statuses = (findings: ReturnType<typeof checkProviderCoverage>) =>
      findings
        .filter((f) => f.kind === "unhandledProviderCase")
        .map((f) => /status (\d+)/.exec(f.description)?.[1]);

    it("counts the else for a body that lacks the field or sends it as false", () => {
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer(elseArm(bodyRead("exists"), true)),
      );
      expect(statuses(findings)).toEqual([]);
    });

    it("still reports both when the code does nothing on the falsy path", () => {
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer(elseArm(bodyRead("exists"), false)),
      );
      expect(statuses(findings)).toEqual(["400", "500"]);
    });

    it("still reports a failure whose body may send the field as true", () => {
      const findings = checkProviderCoverage(
        faviconProvider(recordBody("exists", "error")),
        faviconConsumer(elseArm(bodyRead("exists"), true)),
      );
      expect(statuses(findings)).toEqual(["500"]);
    });

    it("still reports when the field tested is not read off the body", () => {
      const session: ValueRef = {
        type: "dependency",
        name: "session",
        accessChain: ["user", "exists"],
      };
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer(elseArm(session, true)),
      );
      expect(statuses(findings)).toEqual(["400", "500"]);
    });

    const falsyExists = (exists: TypeShape): TypeShape => ({
      type: "record",
      properties: { exists, error: { type: "text" } },
    });
    it.each<[string, TypeShape, string[]]>([
      ["null", falsyExists({ type: "null" }), []],
      [
        "false or undefined",
        falsyExists({
          type: "union",
          variants: [{ type: "literal", value: false }, { type: "undefined" }],
        }),
        [],
      ],
      [
        "a union of bodies that each leave it falsy",
        { type: "union", variants: [recordBody("error"), existsFalse] },
        [],
      ],
      [
        "an object without it, or null",
        { type: "union", variants: [recordBody("error"), { type: "null" }] },
        [],
      ],
      ["text, which may say anything", { type: "text" }, ["500"]],
    ])("reads a 500 that sends %s", (_label, failing, reported) => {
      const findings = checkProviderCoverage(
        faviconProvider(failing),
        faviconConsumer(elseArm(bodyRead("exists"), true)),
      );
      expect(statuses(findings)).toEqual(reported);
    });

    const fromBody: ValueRef = {
      type: "dependency",
      name: "res",
      accessChain: ["body"],
    };
    it.each<[string, ValueRef, string[]]>([
      [
        "a destructured field",
        {
          type: "derived",
          from: fromBody,
          derivation: { type: "destructured", field: "exists" },
        },
        [],
      ],
      [
        "a parameter's field, which isn't the response",
        { type: "input", inputRef: "res", path: ["body", "exists"] },
        ["400", "500"],
      ],
      [
        "a method's result",
        {
          type: "derived",
          from: fromBody,
          derivation: { type: "methodCall", method: "exists", args: [] },
        },
        ["400", "500"],
      ],
      ["a literal", { type: "literal", value: "exists" }, ["400", "500"]],
    ])("reads %s as the field tested", (_label, subject, reported) => {
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer(elseArm(subject, true)),
      );
      expect(statuses(findings)).toEqual(reported);
    });

    it("counts an arm that throws on the falsy path", () => {
      const throwing = transition("ct-else", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: bodyRead("exists"),
            negated: true,
          },
        ],
        output: { type: "throw", exceptionType: "Error", message: null },
      });
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer(throwing),
      );
      expect(statuses(findings)).toEqual([]);
    });

    it("still reports when the arm also tests another body field", () => {
      const arm = elseArm(bodyRead("exists"), true);
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer({
          ...arm,
          conditions: [...arm.conditions, bodyFieldTruthy("url")],
        }),
      );
      expect(statuses(findings)).toEqual(["400", "500"]);
    });

    it("still reports a status the arm's own status guard leaves out", () => {
      const arm = elseArm(bodyRead("exists"), true);
      const findings = checkProviderCoverage(
        faviconProvider(existsFalse),
        faviconConsumer({
          ...arm,
          conditions: [...arm.conditions, statusEq(400)],
        }),
      );
      expect(statuses(findings)).toEqual(["500"]);
    });

    it("still reports when no 2xx body sends the field", () => {
      const findings = checkProviderCoverage(
        faviconProvider(recordBody("error"), recordBody("url")),
        faviconConsumer(elseArm(bodyRead("exists"), true)),
      );
      expect(statuses(findings)).toEqual(["400", "500"]);
    });
  });

  it("counts a catch when the client throws on a non-2xx", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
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
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("does not ask a client that follows redirects to handle one", () => {
    const p = provider("requireLogin", [
      transition("t-301", { output: response(301) }),
      transition("t-302", { output: response(302) }),
      transition("t-304", { output: response(304) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("trackClick", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);

    // A 304 has nowhere to go next, so even fetch hands it back.
    expect(
      checkProviderCoverage(p, followsRedirects(c)).map((f) => f.description),
    ).toEqual(["Provider produces status 304 but no consumer branch handles it"]);
    expect(checkProviderCoverage(p, c)).toHaveLength(3);
  });

  it("does not ask a client that follows redirects to tell two redirects apart", () => {
    const signedOut: Predicate = {
      type: "truthinessCheck",
      subject: { type: "dependency", name: "currentUser", accessChain: [] },
      negated: true,
    };
    const p = provider("requireLogin", [
      transition("t-301-signed-out", {
        conditions: [signedOut],
        output: response(301),
      }),
      transition("t-301-moved", {
        conditions: [negated(signedOut)],
        output: response(301),
      }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("loadPage", [
      transition("ct-ok", {
        conditions: [statusInRange(200, 299)],
        output: { type: "return", value: null },
      }),
      transition("ct-failed", {
        conditions: [negated(statusInRange(200, 299))],
        output: { type: "return", value: null },
      }),
    ]);

    expect(checkProviderCoverage(p, followsRedirects(c))).toEqual([]);
  });

  it("leaves a failure on a throwing client with no catch to the caller", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    // `const { data } = await api.get(url)`: a 404 rejects out of here.
    const c = throwsOnFailure(
      consumer("loadUser", [
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]),
    );
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("does not report an unhandled failure when failures may either throw or return", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-500", { output: response(500) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = failureMayGoEitherWay(
      consumer("loadUser", [
        transition("ct-default", {
          output: { type: "return", value: null },
          isDefault: true,
        }),
      ]),
    );
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("does not count a catch when the client returns the failing response", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-catch", {
        conditions: [catchEntry()],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("404");
  });

  it("still reports a consumer that reads nothing off the response", () => {
    const p = provider("banLink", [
      transition("t-404", { output: response(404, recordBody("error")) }),
      transition("t-200", {
        output: response(200, recordBody("link")),
        isDefault: true,
      }),
    ]);
    const c = consumer("handleBanLink", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("404");
  });

  it("reports a status unhandled by a consumer suss could not read at low confidence", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const crashed = {
      ...consumer("UserPage", []),
      gaps: [unreadOutcomeGap("Reading this unit threw: boom")],
    };
    const findings = checkProviderCoverage(p, crashed);
    expect(findings.map((f) => [f.kind, f.severity, f.confidence?.level])).toEqual(
      [
        ["unhandledProviderCase", "warning", "low"],
        ["unhandledProviderCase", "warning", "low"],
      ],
    );
  });

  describe("a status the framework sends for a request that doesn't fit the route's types", () => {
    const refused = (id: string, ...inputs: string[]): Transition =>
      refusedFor(transition(id, { output: response(422) }), inputs);
    const reads = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    const levelsFor = (...sent: Transition[]) =>
      checkProviderCoverage(provider("getUser", sent), reads).map((f) => [
        f.provider.transitionId,
        f.confidence?.level ?? "high",
      ]);

    it.each([
      [
        "only a value in the path can cause it",
        ["pathParams"],
        "the framework sends this status only when a value in the path has the wrong type, and suss doesn't know which values the client puts there, so the status may never come",
      ],
      [
        "suss couldn't read what else can cause it",
        ["pathParams", "unread"],
        "the framework sends this status when a value in the path has the wrong type, or for an input suss couldn't read. suss doesn't know which values the client puts in the path, so the status may never come",
      ],
      [
        "suss couldn't read what causes it",
        ["unread"],
        "suss couldn't read which part of the request makes the framework send this status, so the client may never cause it",
      ],
    ])("is low confidence when %s, and the reason says so", (_, inputs, reason) => {
      const findings = checkProviderCoverage(
        provider("getUser", [refused("t-422", ...inputs)]),
        reads,
      );
      expect(findings).toMatchObject([
        {
          kind: "unhandledProviderCase",
          severity: "warning",
          confidence: { level: "low", reasons: [reason] },
        },
      ]);
    });

    it("has the one reason suss gave when it doubted the outcome itself", () => {
      const doubted: Transition = {
        ...refused("t-422", "unread"),
        confidence: { source: "inferred_static", level: "low", reason: "why" },
      };
      const [finding] = checkProviderCoverage(
        provider("getUser", [doubted]),
        reads,
      );
      expect(finding?.confidence).toEqual({ level: "low", reasons: ["why"] });
    });

    it("stays high for a body or a query, and for the same status sent by the handler", () => {
      expect(
        levelsFor(
          refused("t-body", "requestBody"),
          refused("t-both", "pathParams", "queryParams"),
          refused("t-query", "queryParams", "unread"),
          refused("t-path", "pathParams"),
          transition("t-own", { output: response(422) }),
        ),
      ).toEqual([
        ["t-body", "high"],
        ["t-both", "high"],
        ["t-query", "high"],
        ["t-path", "low"],
        ["t-own", "high"],
      ]);
    });
  });

  it("reports a status unhandled by a consumer suss read in part at its own severity, marked low", () => {
    const p = provider("getUser", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const partly = {
      ...consumer("UserPage", [
        transition("ct-200", { output: response(200), isDefault: true }),
      ]),
      gaps: [unreadOutcomeGap("No terminal matched a return in UserPage")],
    };
    expect(checkProviderCoverage(p, partly)).toEqual([
      expect.objectContaining({
        kind: "unhandledProviderCase",
        severity: "warning",
        description: "Provider produces status 404 but no consumer branch handles it",
        confidence: {
          level: "low",
          reasons: [
            "part of the consumer could not be read, so it may handle this status there",
          ],
        },
      }),
    ]);
  });

  it("emits a lowConfidence finding for opaque provider statuses", () => {
    const p = provider("getUser", [
      transition("t-dyn", { output: opaqueResponse() }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe("lowConfidence");
    expect(findings[0].severity).toBe("info");
  });

  it("counts throw-converted-to-response as a produced status code", () => {
    // When the extractor converts a throw-with-status to a response output
    // (e.g., `throw new HttpError(404)` → response 404), the checker
    // treats it like any other response.
    const p = provider("getUser", [
      transition("t-404", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: {
              type: "dependency",
              name: "db.findById",
              accessChain: [],
            },
            negated: true,
          },
        ],
        // Extractor already converted throw-with-status to response
        output: response(404),
      }),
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

    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("uses the provider's boundary binding on findings", () => {
    const p = provider(
      "getUser",
      [transition("t-418", { output: response(418) })],
      { framework: "ts-rest" },
    );
    const c = consumer("UserPage", [
      transition("ct", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings[0].boundary.recognition).toBe("ts-rest");
  });
});

// ---------------------------------------------------------------------------
// Sub-case analysis: multiple provider transitions for same status
// ---------------------------------------------------------------------------

describe("checkProviderCoverage — sub-case analysis", () => {
  // Predicates that are NOT status checks (server-side conditions)
  const userNull: Predicate = {
    type: "truthinessCheck",
    subject: { type: "dependency", name: "db.findById", accessChain: [] },
    negated: true,
  };
  const userDeleted: Predicate = {
    type: "truthinessCheck",
    subject: {
      type: "derived",
      from: { type: "dependency", name: "db.findById", accessChain: [] },
      derivation: { type: "propertyAccess", property: "deletedAt" },
    },
    negated: false,
  };

  const deletedBody: TypeShape = {
    type: "record",
    properties: { status: { type: "literal", value: "deleted" } },
  };
  const activeBody: TypeShape = {
    type: "record",
    properties: { status: { type: "literal", value: "active" } },
  };

  it("notes a provider with two 200s whose bodies differ when the consumer has one branch", () => {
    const p = provider("getUser", [
      transition("t-200-deleted", {
        conditions: [userDeleted],
        output: response(200, deletedBody),
      }),
      transition("t-200-default", {
        output: response(200, activeBody),
        isDefault: true,
      }),
    ]);
    // Consumer: handles 200 with no sub-case distinction
    const c = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);

    const findings = checkProviderCoverage(p, c);
    const subcaseFindings = findings.filter(
      (f) => f.kind === "unhandledProviderCase" && f.severity === "info",
    );
    expect(subcaseFindings).toHaveLength(1);
    expect(subcaseFindings[0].provider.transitionId).toBe("t-200-deleted");
    expect(subcaseFindings[0].description).toContain("2 different situations");
  });

  describe("situations the client has nothing to tell apart by", () => {
    const oneBranch = consumer("UserPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    const situations = (deleted: TypeShape | null, active: TypeShape | null) =>
      checkProviderCoverage(
        provider("getUser", [
          transition("t-200-deleted", {
            conditions: [userDeleted],
            output: response(200, deleted),
          }),
          transition("t-200-default", {
            output: response(200, active),
            isDefault: true,
          }),
        ]),
        oneBranch,
      );

    it("stays quiet when one of the bodies was not read", () => {
      expect(situations(deletedBody, null)).toEqual([]);
      expect(situations(deletedBody, { type: "ref", name: "User" })).toEqual(
        [],
      );
    });

    it("stays quiet when the bodies are the same", () => {
      expect(situations(activeBody, activeBody)).toEqual([]);
    });

    it("stays quiet when a body differs only where the other was not read", () => {
      expect(
        situations(deletedBody, {
          type: "record",
          properties: {},
          spreads: [{ sourceText: "...user" }],
        }),
      ).toEqual([]);
    });

    it("notes bodies that differ in which fields they have", () => {
      expect(
        situations(
          { type: "record", properties: { deletedAt: { type: "text" } } },
          { type: "record", properties: {} },
        ).map((f) => [f.provider.transitionId, f.severity]),
      ).toEqual([["t-200-deleted", "info"]]);
    });

    it("stays quiet when the consumer compares a response field outside a branch condition", () => {
      const testedConsumer: BehavioralSummary = {
        ...oneBranch,
        metadata: withHttpMetadata(oneBranch.metadata, {
          ...readHttpMetadata(oneBranch),
          valueTests: [{ path: ["status"], op: "eq", value: "deleted" }],
        }),
      };
      expect(
        checkProviderCoverage(
          provider("getUser", [
            transition("t-200-deleted", {
              conditions: [userDeleted],
              output: response(200, deletedBody),
            }),
            transition("t-200-default", {
              output: response(200, activeBody),
              isDefault: true,
            }),
          ]),
          testedConsumer,
        ),
      ).toEqual([]);
    });
  });

  describe("a consumer whose branches for the status test something else", () => {
    const fourOhFours = provider("getUser", [
      transition("t-404-deleted", {
        conditions: [userDeleted],
        output: response(404, deletedBody),
      }),
      transition("t-404-missing", {
        conditions: [userNull],
        output: response(404, activeBody),
      }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const splitOn = (guard: Predicate) =>
      consumer("UserPage", [
        transition("ct-404-a", {
          conditions: [statusEq(404), guard],
          output: { type: "return", value: null },
        }),
        transition("ct-404-b", {
          conditions: [statusEq(404), { type: "negation", operand: guard }],
          output: { type: "return", value: null },
        }),
        transition("ct-200", {
          conditions: [statusEq(200)],
          output: { type: "return", value: null },
        }),
      ]);
    const situations = (guard: Predicate) =>
      checkProviderCoverage(fourOhFours, splitOn(guard))
        .filter((f) => f.kind === "unhandledProviderCase")
        .map((f) => [f.provider.transitionId, f.confidence]);
    const truthy = (subject: ValueRef): Predicate => ({
      type: "truthinessCheck",
      subject,
      negated: false,
    });

    it("treats them the same when the other test is of a prop", () => {
      expect(
        situations(truthy({ type: "input", inputRef: "props", path: ["admin"] })),
      ).toEqual([
        ["t-404-deleted", undefined],
        ["t-404-missing", undefined],
      ]);
    });

    it("treats them the same at low confidence when the other test is of another call's result", () => {
      const reason =
        "The consumer's branches for status 404 also test the result of `useRef`, and suss couldn't tell whether that comes from the response";
      const current: ValueRef = {
        type: "derived",
        from: { type: "dependency", name: "useRef", accessChain: [] },
        derivation: { type: "propertyAccess", property: "current" },
      };

      expect(situations(truthy(current))).toEqual([
        ["t-404-deleted", { level: "low", reasons: [reason] }],
        ["t-404-missing", { level: "low", reasons: [reason] }],
      ]);
    });

    it("leaves the consumer alone when the other test reads the body", () => {
      const error: ValueRef = {
        type: "derived",
        from: { type: "dependency", name: "fetch", accessChain: ["body"] },
        derivation: { type: "propertyAccess", property: "error" },
      };

      expect(situations(truthy(error))).toEqual([]);
    });
  });

  describe("a shared middleware that branches on state other code set", () => {
    const readOf = (input: string, ...path: string[]): ValueRef =>
      path.reduce<ValueRef>(
        (from, property) => ({
          type: "derived",
          from,
          derivation: { type: "propertyAccess", property },
        }),
        { type: "input", inputRef: input, path: [] },
      );
    const truthy = (subject: ValueRef): Predicate => ({
      type: "truthinessCheck",
      subject,
      negated: false,
    });
    /** `respond(req, res)`, which every route ends in. */
    const respond = (transitions: Transition[]): BehavioralSummary => ({
      ...provider("respond", transitions),
      inputs: [
        { type: "parameter", name: "req", position: 0, role: "request", shape: null },
        { type: "parameter", name: "res", position: 1, role: "response", shape: null },
      ],
      metadata: {
        requestSpelling: {
          query: { path: ["request", "query"], saysWhichField: true },
        },
      },
    });
    const page = consumer("ItemPage", [
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
      transition("ct-204", {
        conditions: [statusEq(204)],
        output: { type: "return", value: null },
      }),
    ]);

    it("does not count paths gated on a field middleware set as situations", () => {
      const p = respond([
        // `if (req.sanitizedQuery.export) return res.status(200).send(file)`
        transition("t-200-export", {
          conditions: [truthy(readOf("req", "sanitizedQuery", "export"))],
          output: response(200),
        }),
        // `if (!res.locals.payload) return res.status(204).end()`
        transition("t-204-empty", {
          conditions: [truthy(readOf("res", "locals", "payload"))],
          output: response(204),
        }),
        transition("t-200", { output: response(200), isDefault: true }),
      ]);
      expect(checkProviderCoverage(p, page)).toEqual([]);
    });

    it("still reports situations a request field decides", () => {
      const p = respond([
        transition("t-200-csv", {
          conditions: [truthy(readOf("req", "query", "csv"))],
          output: response(200, {
            type: "record",
            properties: { csv: { type: "text" } },
          }),
        }),
        transition("t-200", {
          output: response(200, activeBody),
          isDefault: true,
        }),
      ]);
      expect(
        checkProviderCoverage(p, page).map((f) => f.provider.transitionId),
      ).toEqual(["t-200-csv"]);
    });
  });

  it("does not emit sub-case warnings when provider has only one transition per status", () => {
    const p = provider("getUser", [
      transition("t-404", { conditions: [userNull], output: response(404) }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);

    const findings = checkProviderCoverage(p, c);
    expect(
      findings.filter((f) => f.description.includes("distinct cases")),
    ).toHaveLength(0);
  });

  it("does not emit sub-case warnings when the provider default is the only 200", () => {
    const p = provider("simple", [
      transition("t-200", {
        output: response(200),
        isDefault: true,
      }),
    ]);
    const c = consumer("Client", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);

    expect(
      checkProviderCoverage(p, c).filter((f) =>
        f.description.includes("distinct cases"),
      ),
    ).toHaveLength(0);
  });

  it("notes each conditional sub-case beyond the default", () => {
    const reason = (value: string): TypeShape => ({
      type: "record",
      properties: { reason: { type: "literal", value } },
    });
    const p = provider("getUser", [
      transition("t-404-no-id", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: { type: "input", inputRef: "params", path: ["id"] },
            negated: true,
          },
        ],
        output: response(404, reason("no id")),
      }),
      transition("t-404-not-found", {
        conditions: [userNull],
        output: response(404, reason("not found")),
      }),
      transition("t-404-deleted", {
        conditions: [userDeleted],
        output: response(404, reason("deleted")),
      }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);

    const findings = checkProviderCoverage(p, c);
    const subcaseFindings = findings.filter(
      (f) => f.kind === "unhandledProviderCase" && f.severity === "info",
    );
    // All three 404 transitions have conditions, consumer doesn't distinguish
    expect(subcaseFindings).toHaveLength(3);
    expect(subcaseFindings[0].description).toContain("3 different situations");
    expect(subcaseFindings[0].description).toContain("status 404");
  });
  it("treats a negated 2xx range as handling every non-2xx status", () => {
    const p = provider("renewDomain", [
      transition("t-400", { output: response(400) }),
      transition("t-404", { output: response(404) }),
      transition("t-409", { output: response(409) }),
      transition("t-200", { output: response(200) }),
    ]);
    // `if (!res.ok) { toast.error(...); return }`, then the success path.
    const c = consumer("RenewDomain", [
      transition("ct-failed", {
        conditions: [negated(statusInRange(200, 299))],
        output: { type: "return", value: null },
      }),
      transition("ct-ok", {
        conditions: [negated(negated(statusInRange(200, 299)))],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("reads `res.ok` left as a truthiness check the same way", () => {
    const p = provider("renewDomain", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200) }),
    ]);
    const c = consumer("RenewDomain", [
      transition("ct-failed", {
        conditions: [successFlag(true)],
        output: { type: "return", value: null },
      }),
      transition("ct-ok", {
        conditions: [successFlag(false)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("leaves a status outside every branch's range reported", () => {
    const p = provider("renewDomain", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200) }),
    ]);
    // Only the failure path exists: nothing admits a 200.
    const c = consumer("RenewDomain", [
      transition("ct-failed", {
        conditions: [negated(statusInRange(200, 299))],
        output: { type: "return", value: null },
      }),
    ]);
    const findings = checkProviderCoverage(p, c);
    expect(findings).toHaveLength(1);
    expect(findings[0].description).toContain("200");
  });

  it("does not let a branch with no status guard cover every status", () => {
    const p = provider("banLink", [
      transition("t-404", { output: response(404) }),
      transition("t-200", { output: response(200) }),
    ]);
    // `.then((r) => r.json())`, then a branch on a body field.
    const c = consumer("BanLink", [
      transition("ct-error", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: { type: "input", inputRef: "res", path: ["error"] },
            negated: false,
          },
        ],
        output: { type: "return", value: null },
      }),
    ]);
    // The branch never tests the status, so a 200 can reach it.
    const findings = checkProviderCoverage(p, c);
    expect(findings.map((f) => f.description)).toEqual([
      "Provider produces status 404 but no consumer branch handles it",
    ]);
  });

  it("lets branches that never test the status take a success", () => {
    const p = provider("saveMarkers", [
      transition("t-200", { output: response(200) }),
      transition("t-401", { output: response(401) }),
    ]);
    // Each branch tests something before the call, none tests the response.
    const c = consumer("SubmitMarkers", [
      transition("ct-no-token", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: { type: "dependency", name: "getToken", accessChain: [] },
            negated: true,
          },
        ],
        output: { type: "return", value: null },
      }),
      transition("ct-sent", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: { type: "dependency", name: "getToken", accessChain: [] },
            negated: false,
          },
        ],
        output: { type: "return", value: null },
      }),
    ]);
    expect(
      checkProviderCoverage(p, c).map((f) => f.description),
    ).toEqual(["Provider produces status 401 but no consumer branch handles it"]);
  });

  it("leaves the status to the caller when the consumer returns the response", () => {
    const p = provider("setup", [
      transition("t-200", { output: response(200) }),
      transition("t-401", { output: response(401) }),
      transition("t-500", { output: response(500) }),
    ]);
    const c = consumer("TwoFactorApi.setup", [
      transition("ct-return", {
        output: {
          type: "return",
          value: { type: "ref", name: "Promise<Response>" },
        },
        isDefault: true,
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("leaves the status to the caller when the adapter read that the consumer returns its response, whatever the type is called", () => {
    const p = provider("listBerths", [
      transition("t-200", { output: response(200) }),
      transition("t-404", { output: response(404) }),
      transition("t-422", { output: response(422) }),
    ]);
    const returning = (http: Record<string, unknown>) =>
      consumer(
        "listBerths",
        [
          transition("ct-return", {
            output: {
              type: "return",
              value: { type: "ref", name: "RequestResult<Berths>" },
            },
            isDefault: true,
          }),
        ],
        { http },
      );
    expect(
      checkProviderCoverage(p, returning({ handsResponseToCaller: true })),
    ).toEqual([]);
    expect(checkProviderCoverage(p, returning({}))).toHaveLength(2);
  });

  it("finds the response inside a record or a union the consumer returns", () => {
    const p = provider("lookup", [
      transition("t-200", { output: response(200) }),
      transition("t-404", { output: response(404) }),
    ]);
    const returning = (value: TypeShape) =>
      consumer("lookup", [
        transition("ct-return", {
          output: { type: "return", value },
          isDefault: true,
        }),
      ]);
    const inRecord: TypeShape = {
      type: "record",
      properties: { response: { type: "ref", name: "Response" } },
    };
    const inUnion: TypeShape = {
      type: "union",
      variants: [{ type: "null" }, { type: "ref", name: "AxiosResponse<User>" }],
    };
    expect(checkProviderCoverage(p, returning(inRecord))).toEqual([]);
    expect(checkProviderCoverage(p, returning(inUnion))).toEqual([]);
    expect(
      checkProviderCoverage(p, returning({ type: "text" })),
    ).toHaveLength(1);
  });

  it("still judges a consumer that returns a body type named like a response", () => {
    const p = provider("getUser", [
      transition("t-200", { output: response(200) }),
      transition("t-404", { output: response(404) }),
    ]);
    const c = consumer("getUser", [
      transition("ct-return", {
        output: {
          type: "return",
          value: { type: "ref", name: "Promise<UserResponse>" },
        },
        isDefault: true,
      }),
    ]);
    expect(
      checkProviderCoverage(p, c).map((f) => f.description),
    ).toEqual(["Provider produces status 404 but no consumer branch handles it"]);
  });

  it("does not ask a consumer that never looks at the response to tell sub-cases apart", () => {
    const p = provider("getHome", [
      transition("t-200-signed-in", {
        conditions: [
          {
            type: "truthinessCheck",
            subject: { type: "dependency", name: "currentUser", accessChain: [] },
            negated: false,
          },
        ],
        output: response(200),
      }),
      transition("t-200", { output: response(200), isDefault: true }),
    ]);
    // `cache.put("/", await fetch("/"))`: the response is stored unread.
    const c = consumer("cacheRoot", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });

  it("reads a one-sided comparison as the range it describes", () => {
    const p = provider("getUser", [
      transition("t-500", { output: response(500) }),
      transition("t-200", { output: response(200) }),
    ]);
    const c = consumer("UserPage", [
      transition("ct-server-error", {
        conditions: [
          {
            type: "comparison",
            left: {
              type: "derived",
              from: { type: "dependency", name: "fetch", accessChain: [] },
              derivation: { type: "propertyAccess", property: "status" },
            },
            op: "gte",
            right: { type: "literal", value: 500 },
          },
        ],
        output: { type: "return", value: null },
      }),
      transition("ct-200", {
        conditions: [statusEq(200)],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });
});

describe("checkProviderCoverage — provider ranges", () => {
  const rangeProvider = () =>
    provider("getPet", [
      transition("t-2xx", {
        output: rangeResponse(),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
      transition("t-4xx", {
        output: rangeResponse(),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);

  it("counts a branch on one member as covering the range", () => {
    const c = consumer("PetPage", [
      transition("ct-404", {
        conditions: [statusEq(404)],
        output: { type: "return", value: null },
      }),
      transition("ct-else", {
        conditions: [negated(statusEq(404))],
        output: { type: "return", value: null },
      }),
    ]);
    expect(checkProviderCoverage(rangeProvider(), c)).toEqual([]);
  });

  it("counts a `!res.ok` guard as covering a failure range", () => {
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
    expect(checkProviderCoverage(rangeProvider(), c)).toEqual([]);
  });

  it("counts a catch on a throwing client as covering a failure range", () => {
    const c = throwsOnFailure(
      consumer("PetPage", [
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
    expect(checkProviderCoverage(rangeProvider(), c)).toEqual([]);
  });

  it("reports an uncovered range once, not per member", () => {
    const c = consumer("PetPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    const findings = checkProviderCoverage(rangeProvider(), c);
    expect(findings.map((f) => f.description)).toEqual([
      "Provider produces statuses in the 4XX range but no consumer branch handles any of them",
    ]);
    expect(findings[0].kind).toBe("unhandledProviderCase");
    expect(findings[0].severity).toBe("warning");
    expect(findings[0].provider.transitionId).toBe("t-4xx");
  });

  it("keeps the finding when the consumer reads a 2XX-only field on a path that admits 4XX", () => {
    const p = provider("getPet", [
      transition("t-2xx", {
        output: rangeResponse(recordBody("name")),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
      transition("t-4xx", {
        output: rangeResponse(),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("PetPage", [
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    c.transitions[0] = {
      ...c.transitions[0],
      expectedInput: {
        type: "record",
        properties: {
          body: {
            type: "record",
            properties: { name: { type: "unknown" } },
          },
        },
      },
    };
    const findings = checkProviderCoverage(p, c);
    expect(findings.map((f) => f.description)).toEqual([
      "Provider produces statuses in the 4XX range but no consumer branch handles any of them",
    ]);
  });

  it("counts a guard on a field only the failure range's body returns", () => {
    const p = provider("getPet", [
      transition("t-2xx", {
        output: rangeResponse(recordBody("name")),
        range: { min: 200, max: 299, spec: "2XX" },
      }),
      transition("t-4xx", {
        output: rangeResponse(recordBody("error")),
        range: { min: 400, max: 499, spec: "4XX" },
      }),
    ]);
    const c = consumer("PetPage", [
      transition("ct-error", {
        conditions: [bodyFieldTruthy("error")],
        output: { type: "return", value: null },
      }),
      transition("ct-default", {
        output: { type: "return", value: null },
        isDefault: true,
      }),
    ]);
    expect(checkProviderCoverage(p, c)).toEqual([]);
  });
});
