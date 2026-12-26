import { describe, expect, it } from "vitest";

import {
  parseSummary,
  readWrapperMetadata,
  withHttpMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { composeUnits } from "./composeUnits.js";
import { contractStatusGaps } from "./contractStatusGaps.js";
import {
  doubtedOutcomes,
  libraryOutcomes,
  referenceWithoutFunction,
  refusalRaised,
} from "./libraryWrappers.js";

import type {
  BehavioralSummary,
  LibraryOutcomes,
  Transition,
  UnreadWrapper,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ArgumentPlace } from "./framework.js";
import type {
  LibraryRefusal,
  LibraryRefusals,
  LibraryWrapper,
  PassedValue,
} from "./libraryWrappers.js";

const BASIC_AUTH: LibraryWrapper = {
  module: "hono/basic-auth",
  name: "basicAuth",
  versions: { library: "hono", versions: ">=4.0.0 <5.0.0" },
  refuses: [
    {
      when: "the request has no valid credentials",
      status: 401,
      raises: ["hono.HTTPException", "globalThis.Error"],
      statusFields: ["status"],
    },
  ],
};

const RATE_LIMIT: LibraryWrapper = {
  module: "express-rate-limit",
  name: "rateLimit",
  versions: { library: "express-rate-limit", versions: ">=6.0.0 <9.0.0" },
  refuses: [
    {
      when: "the client has sent too many requests",
      status: 429,
      statusFrom: { at: 0, property: ["statusCode"] },
      replacedBy: [{ at: 0, property: ["handler"] }],
      offWith: { argument: { at: 0, property: ["disabled"] }, is: true },
    },
  ],
};

const HTTP_EXCEPTION = ["@nestjs/common.HttpException", "globalThis.Error"];
const PARSE_INT: LibraryWrapper = {
  module: "@nestjs/common",
  name: "ParseIntPipe",
  versions: { library: "@nestjs/common", versions: ">=10.0.0 <12.0.0" },
  refuses: [
    {
      when: "the value isn't a whole number",
      status: 400,
      statusFrom: { at: 0, property: ["errorHttpStatusCode"] },
      replacedBy: [{ at: 0, property: ["exceptionFactory"] }],
      raises: {
        400: ["@nestjs/common.BadRequestException", ...HTTP_EXCEPTION],
        422: ["@nestjs/common.UnprocessableEntityException", ...HTTP_EXCEPTION],
      },
      statusFields: ["status"],
    },
  ],
};

const BEARER_WHEN = "the request has no bearer token";
const BEARER: LibraryRefusals[] = [
  {
    versions: { library: "fastapi", versions: "<0.122.0" },
    refuses: [{ when: BEARER_WHEN, status: 403 }],
  },
  {
    versions: { library: "fastapi", versions: ">=0.122.0" },
    refuses: [{ when: BEARER_WHEN, status: 401 }],
  },
];

/** What the code passes, by the property of the first argument it's read at. */
type Passed = Record<string, PassedValue>;

const constant = (value: string | number | boolean | null): PassedValue => ({
  is: "constant",
  value,
});

/** The outcomes for these arguments, on the version `runs` says. */
function outcomes(
  entries: readonly LibraryRefusals[],
  passed: Passed = {},
  runs: Record<string, "yes" | "no"> = {},
): LibraryOutcomes | null {
  return libraryOutcomes(entries, {
    runs: ({ versions }) => runs[versions] ?? "unknown",
    argument: ({ property = [] }: ArgumentPlace) =>
      passed[property.join(".")] ?? { is: "absent" },
  });
}

/** An entry with one refusal, for what a single field does. */
function refusing(refusal: Partial<LibraryRefusal>): LibraryRefusals[] {
  return [
    {
      versions: { library: "some-library", versions: ">=1.0.0" },
      refuses: [{ when: "it's turned away", status: 401, ...refusal }],
    },
  ];
}

const OPTION: ArgumentPlace = { at: 0, property: ["option"] };
const UNREAD: PassedValue = { is: "unread", text: "options" };

describe("libraryOutcomes", () => {
  it("gives the status the pack lists, with the class it throws", () => {
    expect(outcomes([BASIC_AUTH])).toEqual({
      refuses: [
        {
          when: "the request has no valid credentials",
          status: 401,
          raised: {
            exceptionType: "hono.HTTPException",
            exceptionAncestors: ["globalThis.Error"],
            statusFields: { status: 401 },
          },
        },
      ],
    });
  });

  it("gives no outcomes and no gap for one that never responds", () => {
    expect(outcomes([{ ...BASIC_AUTH, refuses: [] }])).toEqual({ refuses: [] });
  });

  it("keeps why the pack's list isn't all of it", () => {
    const mayAlso = { because: "a passport strategy can send another status" };
    expect(outcomes([{ ...BASIC_AUTH, mayAlso }])).toMatchObject({
      refuses: [{ status: 401 }],
      mayAlso,
    });
  });

  it("keeps the statuses beside the reason, when the pack lists them", () => {
    const mayAlso = {
      because: "a strategy may redirect the browser",
      statuses: [302],
    };
    expect(outcomes([{ ...BASIC_AUTH, mayAlso }])?.mayAlso).toEqual(mayAlso);
  });

  it("leaves the statuses out once an argument it can't read may change one", () => {
    const [entry] = refusing({ replacedBy: [OPTION] });
    const mayAlso = { because: "a strategy may redirect", statuses: [302] };
    const read = outcomes([{ ...entry, mayAlso } as LibraryRefusals], {
      option: UNREAD,
    });
    expect(read?.mayAlso).toEqual({
      because:
        "a strategy may redirect, and suss couldn't read `options`, which may change this response",
    });
  });

  describe("statusFrom", () => {
    it("takes the status the code passes, and the class for it", () => {
      expect(
        outcomes([PARSE_INT], { errorHttpStatusCode: constant(422) }),
      ).toEqual({
        refuses: [
          {
            when: "the value isn't a whole number",
            status: 422,
            raised: {
              exceptionType: "@nestjs/common.UnprocessableEntityException",
              exceptionAncestors: HTTP_EXCEPTION,
              statusFields: { status: 422 },
            },
          },
        ],
      });
    });

    it("leaves the class open for a status the pack has none for", () => {
      expect(
        outcomes([PARSE_INT], { errorHttpStatusCode: constant(460) })
          ?.refuses[0],
      ).toMatchObject({
        status: 460,
        raised: { ancestryIncomplete: true, statusFields: { status: 460 } },
      });
    });

    it("leaves the status unread when the code passes one that isn't a constant", () => {
      expect(
        outcomes([PARSE_INT], {
          errorHttpStatusCode: { is: "passed", text: "statusFor(kind)" },
        }),
      ).toEqual({
        refuses: [
          {
            when: "the value isn't a whole number",
            status: { unread: "statusFor(kind)" },
            raised: {
              exceptionType: "Error",
              ancestryIncomplete: true,
              statusUnread: ["status"],
            },
          },
        ],
      });
    });

    it.each([
      ["null", constant(null), 400],
      ["a string", constant("422"), { unread: '"422"' }],
    ])("reads %s", (_name, value, status) => {
      expect(
        outcomes([PARSE_INT], { errorHttpStatusCode: value })?.refuses[0]
          ?.status,
      ).toEqual(status);
    });

    it("keeps the listed status at low confidence when the argument can't be read", () => {
      const reason =
        "suss couldn't read `options`, which may change this response";
      expect(
        outcomes(refusing({ statusFrom: OPTION }), { option: UNREAD }),
      ).toEqual({
        refuses: [{ when: "it's turned away", status: 401, doubt: reason }],
        mayAlso: { because: reason },
      });
    });
  });

  describe("replacedBy", () => {
    it("leaves the status and the class unread when the code passes one", () => {
      expect(
        outcomes([PARSE_INT], {
          exceptionFactory: { is: "passed", text: "exceptionFactory" },
          errorHttpStatusCode: constant(422),
        })?.refuses,
      ).toEqual([
        {
          when: "the value isn't a whole number",
          status: { unread: "exceptionFactory" },
          raised: {
            exceptionType: "Error",
            ancestryIncomplete: true,
            statusUnread: ["status"],
          },
        },
      ]);
    });

    it("takes null for an option nobody passed", () => {
      expect(
        outcomes([RATE_LIMIT], { handler: constant(null) })?.refuses[0]?.status,
      ).toBe(429);
    });

    it("keeps the listed status at low confidence when the argument can't be read", () => {
      const reason =
        "suss couldn't read `options`, which may change this response";
      expect(
        outcomes(refusing({ replacedBy: [OPTION] }), { option: UNREAD }),
      ).toEqual({
        refuses: [{ when: "it's turned away", status: 401, doubt: reason }],
        mayAlso: { because: reason },
      });
    });
  });

  describe("onlyWith", () => {
    const onlyWith = { argument: OPTION };
    const strict = { argument: OPTION, is: "strict" };

    it.each([
      ["nothing is passed", { is: "absent" }, onlyWith, []],
      ["any value is passed", constant("lax"), onlyWith, [401]],
      ["false is passed", constant(false), onlyWith, []],
      [
        "a function is passed",
        { is: "passed", text: "check" },
        onlyWith,
        [401],
      ],
      ["the value that counts is passed", constant("strict"), strict, [401]],
      ["another value is passed", constant("lax"), strict, []],
    ] as const)("when %s", (_name, option, passed, statuses) => {
      expect(
        outcomes(refusing({ onlyWith: passed }), {
          option,
        })?.refuses.map(({ status }) => status),
      ).toEqual(statuses);
    });

    it.each([
      ["an argument that can't be read", UNREAD, onlyWith],
      [
        "a value that may be the one that counts",
        { is: "passed", text: "options" },
        strict,
      ],
    ] as const)(
      "keeps the listed status at low confidence for %s",
      (_name, option, passed) => {
        expect(outcomes(refusing({ onlyWith: passed }), { option })).toEqual({
          refuses: [
            {
              when: "it's turned away",
              status: 401,
              doubt:
                "suss couldn't read `options`, which may turn this response off",
            },
          ],
        });
      },
    );
  });

  describe("offWith", () => {
    const offWith = { argument: OPTION, is: false };

    it.each([
      ["nothing is passed", { is: "absent" }, [401]],
      ["the value that turns it off is passed", constant(false), []],
      ["another value is passed", constant(true), [401]],
    ] as const)("when %s", (_name, option, statuses) => {
      expect(
        outcomes(refusing({ offWith }), { option })?.refuses.map(
          ({ status }) => status,
        ),
      ).toEqual(statuses);
    });

    it.each([
      ["an argument that can't be read", UNREAD],
      [
        "a value that may be the one that turns it off",
        { is: "passed", text: "options" },
      ],
    ] as const)(
      "keeps the listed status at low confidence for %s",
      (_name, option) => {
        expect(outcomes(refusing({ offWith }), { option })).toEqual({
          refuses: [
            {
              when: "it's turned away",
              status: 401,
              doubt:
                "suss couldn't read `options`, which may turn this response off",
            },
          ],
        });
      },
    );
  });

  it("gives one reason when one unread argument decides all of it", () => {
    const passed = { statusCode: UNREAD, handler: UNREAD, disabled: UNREAD };
    expect(outcomes([RATE_LIMIT], passed)).toEqual({
      refuses: [
        {
          when: "the client has sent too many requests",
          status: 429,
          doubt:
            "suss couldn't read `options`, which may change this response or turn it off",
        },
      ],
      mayAlso: {
        because: "suss couldn't read `options`, which may change this response",
      },
    });
  });

  describe("an export whose status changed between versions", () => {
    it("uses the entry for the version the project runs", () => {
      expect(outcomes(BEARER, {}, { ">=0.122.0": "yes" })).toEqual({
        refuses: [{ when: BEARER_WHEN, status: 401 }],
      });
    });

    it("leaves out an entry for a version the project can't run", () => {
      expect(outcomes(BEARER, {}, { ">=0.122.0": "no" })).toEqual({
        refuses: [{ when: BEARER_WHEN, status: 403 }],
      });
    });

    it("gives both at low confidence when the version isn't known, and says which sends which", () => {
      const doubt =
        "fastapi <0.122.0 sends 403 here and fastapi >=0.122.0 sends 401 here, and suss doesn't know which version the project runs";
      expect(outcomes(BEARER)).toEqual({
        refuses: [
          { when: BEARER_WHEN, status: 403, doubt },
          { when: BEARER_WHEN, status: 401, doubt },
        ],
      });
    });

    it("stays certain about what both versions send", () => {
      const large = { when: "the body is too large", status: 413 };
      const each = BEARER.map((entry) => ({
        ...entry,
        refuses: [...entry.refuses, large],
      }));
      expect(
        outcomes(each)?.refuses.filter(({ doubt }) => doubt === undefined),
      ).toEqual([large]);
    });

    it("says a version sends nothing when only the other one refuses", () => {
      const [before, after] = BEARER as [LibraryRefusals, LibraryRefusals];
      expect(outcomes([{ ...before, refuses: [] }, after])?.refuses).toEqual([
        {
          when: BEARER_WHEN,
          status: 401,
          doubt:
            "fastapi <0.122.0 sends nothing here and fastapi >=0.122.0 sends 401 here, and suss doesn't know which version the project runs",
        },
      ]);
    });

    it("leaves the export unread on a version outside every range", () => {
      expect(outcomes([BASIC_AUTH], {}, { ">=4.0.0 <5.0.0": "no" })).toBeNull();
    });
  });
});

describe("doubtedOutcomes", () => {
  it("adds the adapter's reason to every refusal, beside one it has already", () => {
    const sent: LibraryOutcomes = {
      refuses: [
        { when: "a field is wrong", status: 400 },
        { when: "a field is missing", status: 422, doubt: "it may be off" },
      ],
      mayAlso: { because: "a plugin can send another status" },
    };
    expect(doubtedOutcomes(sent, "the class may have no rules")).toEqual({
      refuses: [
        {
          when: "a field is wrong",
          status: 400,
          doubt: "the class may have no rules",
        },
        {
          when: "a field is missing",
          status: 422,
          doubt: "it may be off, and the class may have no rules",
        },
      ],
      mayAlso: { because: "a plugin can send another status" },
    });
  });
});

describe("refusalRaised", () => {
  const raises = { 403: ["@acme/web.Forbidden", "globalThis.Error"] };

  it("is the exception of the refusal's status, with the status in its fields", () => {
    expect(
      refusalRaised({ status: 403, raises, statusFields: ["status"] }),
    ).toEqual({
      exceptionType: "@acme/web.Forbidden",
      exceptionAncestors: ["globalThis.Error"],
      statusFields: { status: 403 },
    });
  });

  it("may be any error for a status without a class", () => {
    expect(refusalRaised({ status: 401, raises })).toEqual({
      exceptionType: "Error",
      ancestryIncomplete: true,
    });
  });

  it("is nothing when the framework writes the response itself", () => {
    expect(refusalRaised({ status: 403 })).toBeUndefined();
  });
});

describe("a route behind a library's wrapper", () => {
  const SENDS_200: Transition = {
    id: "route:response:200",
    conditions: [],
    output: {
      type: "response",
      statusCode: { type: "literal", value: 200 },
      body: null,
      headers: {},
    },
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: true,
  };

  function applied(
    { module, name }: LibraryWrapper,
    library: LibraryOutcomes | null,
    more: Partial<WrapperReference> = {},
  ): WrapperReference {
    return {
      file: module,
      name,
      ...(library === null ? {} : { library }),
      ...more,
    };
  }

  function route(
    wrappers: WrapperReference[],
    { path = "/admin/users", declares = [] as number[] } = {},
  ): BehavioralSummary {
    const declaredContract = {
      framework: "hono",
      provenance: "derived" as const,
      responses: declares.map((statusCode) => ({ statusCode })),
    };
    const around = withWrapperMetadata(undefined, { applied: wrappers });
    return {
      kind: "handler",
      location: {
        file: "src/app.ts",
        range: { start: 1, end: 9 },
        exportName: null,
      },
      identity: {
        name: "route",
        exportPath: null,
        boundaryBinding: {
          transport: "http",
          semantics: { name: "rest", method: "GET", path },
          recognition: "hono",
        },
      },
      inputs: [],
      transitions: [SENDS_200],
      gaps:
        declares.length === 0
          ? []
          : contractStatusGaps(declaredContract, [SENDS_200]),
      confidence: { source: "inferred_static", level: "high" },
      metadata:
        declares.length === 0
          ? around
          : withHttpMetadata(around, { declaredContract }),
    };
  }

  /** An error handler that sends `status` for one of these classes. */
  function errorHandler(
    status: number,
    catches?: string[],
  ): { summary: BehavioralSummary; reference: WrapperReference } {
    const summary = {
      ...route([]),
      kind: "middleware" as const,
      transitions: [
        {
          ...SENDS_200,
          id: `onError:${status}`,
          output: {
            ...SENDS_200.output,
            statusCode: { type: "literal" as const, value: status },
          },
        } as Transition,
      ],
      metadata: undefined,
      identity: {
        name: "onError",
        exportPath: ["onError"],
        boundaryBinding: null,
      },
      location: {
        file: "src/onError.ts",
        range: { start: 1, end: 9 },
        exportName: "onError",
      },
    };
    return {
      summary,
      reference: {
        file: "src/onError.ts",
        name: "onError",
        onThrow: true,
        ...(catches === undefined ? {} : { catches }),
      },
    };
  }

  function composed(
    summary: BehavioralSummary,
    ...others: BehavioralSummary[]
  ): BehavioralSummary {
    const [first] = composeUnits([summary, ...others]);
    return parseSummary(first);
  }

  /** Each outcome as `401 when <condition>`, with "low" at low confidence. */
  const sent = ({ transitions }: BehavioralSummary): string[] =>
    transitions.map(({ output, conditions, confidence }) => {
      const what =
        output.type === "response" && output.statusCode?.type === "literal"
          ? String(output.statusCode.value)
          : output.type;
      const [condition] = conditions;
      return [
        what,
        ...(condition?.type === "opaque"
          ? [`when ${condition.sourceText}`]
          : []),
        ...(confidence?.level === "low" ? ["low"] : []),
      ].join(" ");
    });

  const REFUSED = "when the request has no valid credentials";
  const basicAuth = applied(BASIC_AUTH, outcomes([BASIC_AUTH]));

  it("gets the status under the condition the pack gives, and no gap", () => {
    const composedRoute = composed(route([basicAuth]));

    expect(sent(composedRoute)).toEqual([`401 ${REFUSED}`, "200"]);
    expect(composedRoute.gaps).toEqual([]);
    expect(composedRoute.transitions[0]).not.toHaveProperty("raised");
  });

  it("says which wrapper sends it, without a second copy of the list", () => {
    const [refused] = composed(route([basicAuth])).transitions;

    expect(readWrapperMetadata(refused as Transition)?.from).toEqual({
      file: "hono/basic-auth",
      name: "basicAuth",
    });
  });

  it("gets nothing on a path the wrapper isn't registered for", () => {
    const scoped = { ...basicAuth, scope: "/admin/*" };

    expect(sent(composed(route([scoped])))).toEqual([`401 ${REFUSED}`, "200"]);
    expect(sent(composed(route([scoped], { path: "/health" })))).toEqual([
      "200",
    ]);
  });

  it("no longer says a status the route declares is never sent", () => {
    const declared = route([basicAuth], { declares: [200, 401] });

    expect(declared.gaps).toHaveLength(1);
    expect(composed(declared).gaps).toEqual([]);
  });

  it("gets the error handler's status when the handler catches what the library throws", () => {
    const { summary, reference } = errorHandler(418, ["hono.HTTPException"]);

    expect(sent(composed(route([basicAuth, reference]), summary))).toEqual([
      `throw ${REFUSED}`,
      "200",
      "418",
    ]);
  });

  it("gets the library's status from an error handler that sends the error's own", () => {
    const { summary, reference } = errorHandler(500);
    const [path] = summary.transitions as [Transition];
    const passesOn = {
      ...summary,
      transitions: [
        {
          ...path,
          handedError: {
            tests: [],
            statusFrom: ["status"],
            fallbackStatus: 500,
          },
        },
      ],
    };

    expect(sent(composed(route([basicAuth, reference]), passesOn))).toEqual([
      `throw ${REFUSED}`,
      "200",
      "401",
    ]);
  });

  it("keeps the library's status when the error handler is for another class", () => {
    const { summary, reference } = errorHandler(418, ["NotFoundError"]);

    expect(sent(composed(route([basicAuth, reference]), summary))).toEqual([
      `401 ${REFUSED}`,
      "200",
    ]);
  });

  it("keeps the library's status past an error handler when the library writes the response itself", () => {
    const { summary, reference } = errorHandler(418);
    const limited = applied(RATE_LIMIT, outcomes([RATE_LIMIT]));

    expect(sent(composed(route([limited, reference]), summary))).toEqual([
      "429 when the client has sent too many requests",
      "200",
    ]);
  });

  it("doubts what an error handler sends for a refusal that may be off", () => {
    const { summary, reference } = errorHandler(418);
    const maybe = refusing({
      raises: ["Refused"],
      offWith: { argument: OPTION },
    });
    const wrapper = applied(BASIC_AUTH, outcomes(maybe, { option: UNREAD }));

    expect(sent(composed(route([wrapper, reference]), summary))).toEqual([
      "throw when it's turned away low",
      "200",
      "418 low",
    ]);
  });

  it("gives both versions' statuses at low confidence with the reason", () => {
    const bearer = applied(BASIC_AUTH, outcomes(BEARER));
    const composedRoute = composed(route([bearer]));

    expect(sent(composedRoute)).toEqual([
      `403 when ${BEARER_WHEN} low`,
      `401 when ${BEARER_WHEN} low`,
      "200",
    ]);
    expect(composedRoute.transitions[0]?.confidence?.reason).toContain(
      "suss doesn't know which version the project runs",
    );
  });

  it("keeps a gap that says why the wrapper may send something else", () => {
    const because = "a passport strategy can send another status";
    const mayAlso = { because };
    const guard = applied(BASIC_AUTH, outcomes([{ ...BASIC_AUTH, mayAlso }]));
    const composedRoute = composed(route([guard, guard]));

    expect(composedRoute.gaps).toEqual([
      {
        type: "unfollowedCall",
        callee: "basicAuth",
        conditions: [],
        consequence: "unknown",
        description: `The library's basicAuth runs before this route's handler, and ${because}. Any other response it sends is missing from this summary`,
      },
    ]);
  });

  it("keeps no gap where the pack lists every status the wrapper may send", () => {
    const mayAlso = { because: "a strategy may redirect", statuses: [302] };
    const guard = applied(BASIC_AUTH, outcomes([{ ...BASIC_AUTH, mayAlso }]));
    const composedRoute = composed(route([guard]));

    expect(composedRoute.gaps).toEqual([]);
    expect(sent(composedRoute)).toEqual([`401 ${REFUSED}`, "200"]);
  });

  const requireKey = (
    more: Partial<WrapperReference> = {},
    runs: UnreadWrapper["runs"] = "before",
  ): WrapperReference => ({
    file: "src/app.ts",
    name: "guard requireKey",
    unread: { callee: "requireKey", kind: "guard", runs },
    ...more,
  });

  it.each([
    [
      "before",
      "The guard requireKey runs before this route's handler and may respond first.",
    ],
    ["around", "The guard requireKey runs around this route's handler"],
    ["onThrow", "The guard requireKey runs when this route throws"],
    [
      "inside",
      "This route's handler hands the request to the guard requireKey",
    ],
  ] as const)("has one gap for one nobody read that runs %s", (runs, text) => {
    const unread = requireKey({}, runs);
    const composedRoute = composed(route([unread, unread]));

    expect(sent(composedRoute)).toEqual(["200"]);
    expect(composedRoute.gaps.map(({ description }) => description)).toEqual([
      expect.stringContaining(text),
    ]);
  });

  it("says one nobody read may run when nothing says it does", () => {
    const maybe = requireKey({ mayNotRun: "the order wasn't read" });

    expect(composed(route([maybe])).gaps[0]?.description).toContain(
      "The guard requireKey may run before this route's handler",
    );
  });

  it("has no gap for one nobody read on another path", () => {
    const elsewhere = requireKey({ scope: "/users/*" });

    expect(composed(route([elsewhere])).gaps).toEqual([]);
  });
});

describe("referenceWithoutFunction", () => {
  const FOUND = {
    reference: { file: "express-rate-limit", name: "middleware rateLimit" },
    callee: "rateLimit",
    kind: "middleware",
    runs: "before",
  } as const;

  it("has what the library sends, for one the pack lists", () => {
    const sends = { refuses: [{ when: "too many", status: 429 }] };
    expect(referenceWithoutFunction({ ...FOUND, outcomes: sends })).toEqual({
      ...FOUND.reference,
      library: sends,
    });
  });

  it("keeps one that only may respond", () => {
    const sends = {
      refuses: [],
      mayAlso: { because: "a body may be too large", statuses: [413] },
    };
    expect(
      referenceWithoutFunction({ ...FOUND, outcomes: sends })?.library,
    ).toEqual(sends);
  });

  it("is nothing for one that never responds", () => {
    expect(
      referenceWithoutFunction({ ...FOUND, outcomes: { refuses: [] } }),
    ).toBeNull();
  });

  it("is unread for one no pack lists", () => {
    expect(referenceWithoutFunction({ ...FOUND, outcomes: null })).toEqual({
      ...FOUND.reference,
      unread: { callee: "rateLimit", kind: "middleware", runs: "before" },
    });
  });
});
