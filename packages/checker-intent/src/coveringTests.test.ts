import { describe, expect, it } from "vitest";

import { functionCallBinding } from "@suss/behavioral-ir";
import { functionOf, readCallFacts } from "@suss/checker";
import { toCoveringTest } from "@suss/intent-ir";

import { applyIntentSuppressions, checkIntentAgreement } from "./index.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";
import type {
  IntentSource,
  IntentSummary,
  PrdScenarioSummary,
} from "@suss/intent-ir";
import type { CoveringTestLookup } from "./index.js";

const ORDERS_FILE = "src/orders.ts";
const CANCEL_KEY = "fn:@acme/orders::cancelOrder";

function fn(
  name: string,
  file: string,
  line: number,
  effects: Effect[] = [],
): BehavioralSummary {
  return {
    kind: "library",
    location: { file, range: { start: line, end: line + 5 }, exportName: name },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: null,
      id: `@acme/orders::${file}::${name}`,
    },
    inputs: [],
    transitions: [
      {
        id: `${name}:1`,
        conditions: [],
        output: { type: "return", value: null },
        effects,
        location: { start: line, end: line + 5 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function calls(callee: string, target?: BehavioralSummary): Effect {
  return {
    type: "invocation",
    callee,
    args: [],
    async: false,
    ...(target === undefined ? {} : { summary: target.identity.id }),
  };
}

const cancelOrder: BehavioralSummary = {
  ...fn("cancelOrder", ORDERS_FILE, 1),
  identity: {
    ...fn("cancelOrder", ORDERS_FILE, 1).identity,
    boundaryBinding: functionCallBinding({
      transport: "in-process",
      recognition: "package-exports",
      package: "@acme/orders",
      exportPath: ["cancelOrder"],
    }),
  },
};
const refund = fn("refundOrder", "src/refunds.ts", 1);

function testUnit(
  name: string,
  effects: Effect[],
  test: Record<string, unknown> = {},
  line = 10,
): BehavioralSummary {
  return {
    ...fn(name, "src/orders.test.ts", line, effects),
    kind: "test",
    metadata: { test },
  };
}

/** Finds a test by its title path, and a subject by its boundary key or function name. */
function lookupOver(code: BehavioralSummary[]): CoveringTestLookup {
  const facts = readCallFacts(code);
  return {
    facts,
    test: (spelled) => {
      const found = code.find(
        (one) =>
          one.kind === "test" &&
          one.identity.name === spelled.titles.join(" > "),
      );
      return found === undefined
        ? { found: false, message: "and no test here has that title" }
        : { found: true, unit: found };
    },
    subject: (spelledAs) => {
      const ofClass = code.filter(
        (one) =>
          one.kind !== "test" &&
          (one.identity.exportPath?.length ?? 0) > 1 &&
          one.identity.exportPath?.[0] === spelledAs,
      );
      const units =
        ofClass.length > 0
          ? ofClass
          : code.filter(
              (one) =>
                one.identity.name === spelledAs ||
                (spelledAs === CANCEL_KEY && one === cancelOrder),
            );
      return units.length === 0
        ? { found: false, message: `nothing here is ${spelledAs}` }
        : {
            found: true,
            target: {
              functions: units.map((one) => functionOf(one)),
              keys: spelledAs === CANCEL_KEY ? [CANCEL_KEY] : [],
            },
            label: spelledAs,
            classes: ofClass.map((one) => ({
              file: one.location.file,
              name: spelledAs,
            })),
          };
    },
  };
}

function covered(
  title: string,
  test: string,
  about: string[] = ["cancelOrder"],
): PrdScenarioSummary {
  return {
    title,
    when: "an order is cancelled",
    expect: "it is cancelled once",
    link: [],
    coveredBy: [toCoveringTest(`src/orders.test.ts > ${test}`)],
    about,
  };
}

function prd(
  scenarios: PrdScenarioSummary[],
  source: IntentSource = "author",
): IntentSummary {
  return {
    kind: "prd",
    title: "Cancel an order",
    purpose: "A customer cancels an order.",
    audience: "customers",
    source,
    scenarios,
  };
}

function check(
  scenarios: PrdScenarioSummary[],
  code: BehavioralSummary[],
  source: IntentSource = "author",
) {
  return checkIntentAgreement([prd(scenarios, source)], code, lookupOver(code));
}

describe("a scenario covered by a test", () => {
  it("counts the scenario covered when the test reaches its subject", () => {
    const code = [
      cancelOrder,
      testUnit("cancels", [calls("cancelOrder", cancelOrder)]),
    ];
    const result = check([covered("cancel", "cancels")], code);

    expect(result.findings).toEqual([]);
    expect(result.checked).toContainEqual(
      expect.objectContaining({ covered: 1, unlinked: 0 }),
    );
  });

  it("reports a test no summary here is, with what the lookup said", () => {
    const result = check([covered("cancel", "cancels twice")], [cancelOrder]);

    expect(result.findings).toEqual([
      {
        kind: "missingCoveringTest",
        severity: "warning",
        boundary: "prd:Cancel an order",
        intent: { name: "Cancel an order" },
        scenario: {
          title: "cancel",
          coveredBy: "src/orders.test.ts > cancels twice",
        },
        message:
          'Scenario "cancel" in PRD "Cancel an order" lists the test "src/orders.test.ts > cancels twice", and no test here has that title.',
      },
    ]);
    expect(result.checked).toContainEqual(
      expect.objectContaining({ covered: 0 }),
    );
  });

  it("reports a test that never reaches its subject", () => {
    const code = [
      cancelOrder,
      refund,
      testUnit("cancels", [calls("refundOrder", refund)]),
    ];
    const [finding] = check([covered("cancel", "cancels")], code).findings;

    expect(finding.kind).toBe("testMissesSubject");
    expect(finding.message).toContain("which never reaches cancelOrder");
  });

  it("reports a test as unchecked when it reaches the subject only through a call that picks one function of several", () => {
    const dispatch = fn("dispatch", "src/dispatch.ts", 1, [
      {
        ...calls("HANDLERS[kind]"),
        possibleSummaries: [
          cancelOrder.identity.id ?? "",
          refund.identity.id ?? "",
        ],
      } as Effect,
    ]);
    const code = [
      cancelOrder,
      refund,
      dispatch,
      testUnit("cancels", [calls("dispatch", dispatch)]),
    ];
    const result = check([covered("cancel", "cancels")], code);

    expect(result.findings).toEqual([]);
    expect(result.unchecked).toEqual([
      expect.objectContaining({ reason: "possibleCall" }),
    ]);
    expect(result.unchecked[0]?.detail).toContain(
      "it reaches cancelOrder only through HANDLERS[kind], which picks one of several functions at run time",
    );
    expect(result.checked).toContainEqual(
      expect.objectContaining({ covered: 0 }),
    );
  });

  it("reports a test as unchecked when it reaches the subject only through a call that runs in the background", () => {
    const route = fn("closeOrder", "src/close.ts", 1, [
      { ...calls("cancelOrder", cancelOrder), startsTask: true } as Effect,
    ]);
    const code = [
      cancelOrder,
      route,
      testUnit("closes", [calls("closeOrder", route)]),
    ];
    const result = check([covered("close", "closes")], code);

    expect(result.findings).toEqual([]);
    expect(result.unchecked).toEqual([
      expect.objectContaining({ reason: "backgroundCall" }),
    ]);
    expect(result.unchecked[0]?.detail).toContain(
      "it reaches cancelOrder only through cancelOrder, which runs in the background, so the test may end before cancelOrder runs (closeOrder -> cancelOrder)",
    );
    expect(result.checked).toContainEqual(
      expect.objectContaining({ covered: 0 }),
    );
  });

  it("counts a test that also reaches the subject without the background call", () => {
    const route = fn("closeOrder", "src/close.ts", 1, [
      { ...calls("cancelOrder", cancelOrder), startsTask: true } as Effect,
      calls("cancelOrder", cancelOrder),
    ]);
    const code = [
      cancelOrder,
      route,
      testUnit("closes", [calls("closeOrder", route)]),
    ];

    expect(check([covered("close", "closes")], code).unchecked).toEqual([]);
  });

  it("reports a test as unchecked when it calls something with the subject's name that suss could not follow", () => {
    const code = [cancelOrder, testUnit("cancels", [calls("cancelOrder")])];
    const result = check([covered("cancel", "cancels")], code);

    expect(result.findings).toEqual([]);
    expect(result.unchecked).toEqual([
      expect.objectContaining({
        reason: "unfollowedCall",
        scenario: '"cancel"',
        coveredBy: "src/orders.test.ts > cancels",
      }),
    ]);
    expect(result.unchecked[0]?.detail).toContain(
      "it calls cancelOrder, and suss could not follow that call to cancelOrder",
    );
    expect(result.checked).toContainEqual(
      expect.objectContaining({ covered: 0 }),
    );
  });

  it("reports a test as unchecked when a function on its way has a call suss could not follow", () => {
    const helper: BehavioralSummary = {
      ...fn("prepare", "src/prepare.ts", 1),
      gaps: [
        {
          type: "unfollowedCall",
          conditions: [],
          consequence: "unknown",
          description: "The call to handler goes through a value",
          callee: "handler",
        },
      ],
    };
    const code = [
      cancelOrder,
      helper,
      testUnit("cancels", [calls("prepare", helper)]),
    ];
    const result = check([covered("cancel", "cancels")], code);

    expect(result.findings).toEqual([]);
    expect(result.unchecked[0]?.detail).toContain(
      "it never reaches cancelOrder through the calls suss followed, and suss could not follow handler",
    );
  });

  it("still reports a test whose calls all resolved and none reach the subject", () => {
    const code = [
      cancelOrder,
      refund,
      testUnit("cancels", [calls("refundOrder", refund)]),
    ];
    const result = check([covered("cancel", "cancels")], code);

    expect(result.findings[0]?.message).toContain(
      "which never reaches cancelOrder",
    );
    expect(result.unchecked).toEqual([]);
  });

  it("reports a test that reaches its subject only through a module it mocks, and names the mock", () => {
    const service = fn("orderService", "src/service.ts", 1, [
      calls("cancelOrder", cancelOrder),
    ]);
    const code = [
      cancelOrder,
      service,
      testUnit("cancels", [calls("orderService", service)], {
        mocks: [{ module: ORDERS_FILE, written: 'vi.mock("./orders.js")' }],
      }),
    ];
    const [finding] = check([covered("cancel", "cancels")], code).findings;

    expect(finding.kind).toBe("testMissesSubject");
    expect(finding.message).toContain(
      'which reaches cancelOrder only through a call its mocks replace (vi.mock("./orders.js")), by orderService -> cancelOrder',
    );
  });

  describe("a call sent to the subject's class", () => {
    const ACCOUNT_FILE = "app/models/account.rb";
    const inClass = (
      className: string,
      name: string,
      file: string,
    ): BehavioralSummary => {
      const unit = fn(`${className}.${name}`, file, 1);
      return {
        ...unit,
        identity: { ...unit.identity, exportPath: [className, name] },
      };
    };
    const follow = inClass("Account", "follow", ACCOUNT_FILE);
    const reviewed = inClass(
      "Reviewable",
      "reviewed?",
      "app/models/concerns/reviewable.rb",
    );
    const sentToAccount = (effect: Effect): Effect =>
      ({
        ...effect,
        receiverClass: { file: ACCOUNT_FILE, name: "Account" },
      }) as Effect;

    it("counts a method a module the class includes gives it, called on the class", () => {
      const code = [
        follow,
        reviewed,
        testUnit("reviews", [
          sentToAccount(calls("account.reviewed?", reviewed)),
        ]),
      ];
      const result = check([covered("review", "reviews", ["Account"])], code);

      expect(result.findings).toEqual([]);
      expect(result.unchecked).toEqual([]);
    });

    it("counts a finder or an attribute read on the class, which no summary is behind", () => {
      const code = [
        follow,
        testUnit("finds", [
          sentToAccount(calls("Account.find")),
          sentToAccount(calls("account.username")),
        ]),
      ];
      const result = check([covered("find", "finds", ["Account"])], code);

      expect(result.findings).toEqual([]);
      expect(result.unchecked).toEqual([]);
    });

    it("skips a call sent to another class, and a mock of the method by name alone stops the one sent to the subject's class", () => {
      const code = [
        follow,
        reviewed,
        testUnit(
          "reviews",
          [
            {
              ...calls("order.cancel"),
              receiverClass: { file: "app/models/order.rb", name: "Order" },
            } as Effect,
            sentToAccount(calls("account.reviewed?", reviewed)),
          ],
          {
            mocks: [
              {
                name: "reviewed?",
                written: "allow(account).to receive(:reviewed?)",
              },
            ],
          },
        ),
      ];
      const [finding] = check(
        [covered("review", "reviews", ["Account"])],
        code,
      ).findings;

      expect(finding.kind).toBe("testMissesSubject");
      expect(finding.message).toContain(
        "only through a call its mocks replace (allow(account).to receive(:reviewed?)), by account.reviewed?",
      );
    });

    it("counts a test that reaches two of the class's methods", () => {
      const unfollow = inClass("Account", "unfollow", ACCOUNT_FILE);
      const code = [
        follow,
        unfollow,
        testUnit("follows", [
          calls("account.follow", follow),
          calls("account.unfollow", unfollow),
        ]),
      ];
      const result = check([covered("follow", "follows", ["Account"])], code);

      expect(result.findings).toEqual([]);
    });

    it("does not count a call on the class toward a subject that is one of its methods", () => {
      const code = [
        follow,
        reviewed,
        testUnit("reviews", [
          sentToAccount(calls("account.reviewed?", reviewed)),
        ]),
      ];
      const [finding] = check(
        [covered("review", "reviews", ["Account.follow"])],
        code,
      ).findings;

      expect(finding.kind).toBe("testMissesSubject");
    });

    it("does not count the same call when a mock replaces the class", () => {
      const code = [
        follow,
        reviewed,
        testUnit(
          "reviews",
          [sentToAccount(calls("account.reviewed?", reviewed))],
          {
            mocks: [
              { module: ACCOUNT_FILE, written: 'stub_const("Account", ...)' },
            ],
          },
        ),
      ];
      const [finding] = check(
        [covered("review", "reviews", ["Account"])],
        code,
      ).findings;

      expect(finding.kind).toBe("testMissesSubject");
      expect(finding.message).toContain(
        "only through a call its mocks replace",
      );
    });
  });

  it("reports a skipped test without asking what it reaches", () => {
    const code = [
      cancelOrder,
      testUnit("cancels", [calls("cancelOrder", cancelOrder)], {
        skipped: true,
      }),
    ];
    const [finding] = check([covered("cancel", "cancels")], code).findings;

    expect(finding.kind).toBe("coveringTestSkipped");
    expect(finding.message).toContain("marked to be skipped");
  });

  it("falls back on the boundaries the PRD links to when about is empty", () => {
    const linked: IntentSummary = {
      kind: "boundary",
      name: "orders-cancel",
      purpose: "Cancel an order.",
      audience: "customers",
      source: "author",
      boundary: functionCallBinding({
        transport: "in-process",
        recognition: "intent",
        package: "@acme/orders",
        exportPath: ["cancelOrder"],
      }),
      receives: [],
      outcomes: [
        {
          id: "cancelled",
          when: "",
          conditions: [],
          kind: "return",
          status: null,
          body: null,
          errorType: null,
          effects: [],
        },
      ],
      always: [],
    };
    const code = [
      cancelOrder,
      testUnit("cancels", [calls("cancelOrder", cancelOrder)]),
    ];
    const scenarios = [
      { ...covered("linked", "cancels"), link: ["orders-cancel.cancelled"] },
      covered("by test", "cancels", []),
    ];
    const result = checkIntentAgreement(
      [linked, prd(scenarios)],
      code,
      lookupOver(code),
    );

    expect(
      result.findings.filter((one) => one.kind !== "undescribedOutcome"),
    ).toEqual([]);
    expect(result.checked).toContainEqual(
      expect.objectContaining({ kind: "prd", resolved: 1, covered: 2 }),
    );
  });

  it("reports a subject that is nothing in these summaries, with what the lookup said", () => {
    const code = [
      cancelOrder,
      testUnit("cancels", [calls("cancelOrder", cancelOrder)]),
    ];
    const [finding] = check(
      [covered("cancel", "cancels", ["refundOrder"])],
      code,
    ).findings;

    expect(finding.kind).toBe("testMissesSubject");
    expect(finding.message).toContain(
      "what it has to reach, refundOrder, isn't in these summaries: nothing here is refundOrder",
    );
  });

  it("reports a test with nothing to reach when the PRD's only link resolves to nothing", () => {
    const code = [
      cancelOrder,
      testUnit("cancels", [calls("cancelOrder", cancelOrder)]),
    ];
    const findings = check(
      [{ ...covered("linked", "cancels", []), link: ["orders-cancel.gone"] }],
      code,
    ).findings;

    expect(findings.map((one) => one.kind).sort()).toEqual([
      "danglingScenarioLink",
      "testMissesSubject",
    ]);
    expect(
      findings.find((one) => one.kind === "testMissesSubject")?.message,
    ).toContain(
      "the PRD has no link to a boundary a test could be checked against",
    );
  });

  it("counts a test that is itself part of the subject as reaching it", () => {
    // The lookup finds a subject by name, so "cancels" is the test itself.
    const code = [cancelOrder, testUnit("cancels", [])];
    const result = check([covered("cancel", "cancels", ["cancels"])], code);

    expect(result.findings).toEqual([]);
  });

  it("drops a finding against inferred intent one level", () => {
    const [finding] = check(
      [covered("cancel", "cancels twice")],
      [cancelOrder],
      "inferred",
    ).findings;

    expect(finding).toMatchObject({
      kind: "missingCoveringTest",
      severity: "info",
    });
  });

  it("counts a scenario with a covering test as backed when nothing can look tests up", () => {
    const result = checkIntentAgreement(
      [prd([covered("cancel", "cancels")])],
      [],
    );

    expect(result.findings).toEqual([]);
    expect(result.checked).toContainEqual(
      expect.objectContaining({ covered: 0, unlinked: 0 }),
    );
  });
});

describe("a rule for one scenario", () => {
  it("accepts the scenario it gives, and leaves another in the same PRD reported", () => {
    const findings = checkIntentAgreement(
      [
        prd([
          { ...covered("first", "x"), coveredBy: [], about: [] },
          { ...covered("second", "x"), coveredBy: [], about: [] },
        ]),
      ],
      [],
    ).findings;

    const out = applyIntentSuppressions(findings, [
      {
        kind: "unlinkedScenario",
        boundary: "prd:Cancel an order",
        scenario: "first",
        scope: "narrow",
        reason: "no test yet",
        effect: "mark",
      },
    ]);

    expect(
      out.map((one) => [one.scenario?.title, one.suppressed?.reason]),
    ).toEqual([
      ["first", "no test yet"],
      ["second", undefined],
    ]);
  });
});
