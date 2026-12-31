import { describe, expect, it } from "vitest";

import {
  formatConditions,
  ownConditions,
  predicateRefs,
  readWrapperMetadata,
} from "@suss/behavioral-ir";

import { handOffEnding, splitAtHandOffs } from "./helperHandOff.js";
import { MAX_HELPER_PATHS, pathsForCaller } from "./helperPaths.js";
import { assembleSummary } from "./index.js";

import type { BehavioralSummary, Predicate } from "@suss/behavioral-ir";
import type { RawBranch, RawCondition, RawTerminal } from "./index.js";

const HANDLE = { file: "src/handle.ts", name: "handle" };
const MARKER =
  "unmodeled control flow (other tests in a function with more than 16 paths)";

function compared(
  name: string,
  op: "eq" | "gte",
  value: number | boolean,
): RawCondition {
  return {
    sourceText: `${name} ${op} ${value}`,
    structured: {
      type: "comparison",
      left: { type: "dependency", name, accessChain: [] },
      op,
      right: { type: "literal", value },
    },
    polarity: "positive",
    source: "explicit",
  };
}

const status = (value: number) => compared("status", "eq", value);
const flag = (name: string) => compared(name, "eq", true);
const not = (test: RawCondition): RawCondition => ({
  ...test,
  polarity: "negative",
});

function path(
  kind: "throw" | "return",
  conditions: RawCondition[],
  more: Partial<RawBranch> = {},
): RawBranch {
  const location = { start: 3, end: 3 };
  return {
    conditions,
    terminal: {
      kind,
      statusCode: null,
      body: null,
      exceptionType: kind === "throw" ? "Error" : null,
      message: null,
      component: null,
      location,
    } as RawTerminal,
    effects: [],
    location,
    isDefault: false,
    ...more,
  };
}

const readsStatus = (test: Predicate): boolean =>
  predicateRefs(test).some(
    (ref) => ref.type === "dependency" && ref.name === "status",
  );

const forCaller = (paths: RawBranch[]): RawBranch[] =>
  pathsForCaller(paths, HANDLE, readsStatus) ?? [];

function summaryOf(branches: RawBranch[]): BehavioralSummary {
  return assembleSummary({
    identity: {
      name: "loadOrder",
      kind: "client",
      file: "src/client.ts",
      range: { start: 1, end: 20 },
      exportName: "loadOrder",
      exportPath: ["loadOrder"],
    },
    boundaryBinding: null,
    parameters: [],
    branches,
    dependencyCalls: [],
    declaredContract: null,
  });
}

/** Each path as a reader sees it, `return status() === 404`. */
const printed = (paths: RawBranch[]): string[] =>
  summaryOf(paths).transitions.map(
    ({ output, conditions }) =>
      `${output.type} ${formatConditions(conditions)}`,
  );

const upTo = (count: number): number[] =>
  Array.from({ length: count }, (_, at) => at);

const reading = (field: string) => ({
  expectedInput: {
    type: "record" as const,
    properties: { [field]: { type: "unknown" as const } },
  },
});

/** Arms on one flag each, then the path past all of them. */
function flagArms(count: number, under: RawCondition[]): RawBranch[] {
  const flags = upTo(count).map((at) => flag(`f${at}`));
  return [
    ...flags.map((own, at) =>
      path("throw", [...under, ...flags.slice(0, at).map(not), own]),
    ),
    path("return", [...under, ...flags.map(not)]),
  ];
}

describe("a helper with more paths than a caller takes on", () => {
  it("leaves the paths as they are up to the limit", () => {
    const paths = upTo(MAX_HELPER_PATHS).map((at) =>
      path("return", [status(400 + at)]),
    );

    expect(forCaller(paths)).toHaveLength(MAX_HELPER_PATHS);
    expect(forCaller([...paths, path("return", [status(499)])])).toHaveLength(
      1,
    );
  });

  it("gives nothing when no path tests what the helper was handed", () => {
    expect(pathsForCaller(flagArms(20, []), HANDLE, readsStatus)).toBeNull();
  });

  it("makes one path of an if chain that ends the same way, with every status it tests", () => {
    const codes = upTo(18).map((at) => status(400 + at));
    const chain = codes.map((own, at) =>
      path("throw", [...codes.slice(0, at).map(not), own]),
    );
    const last = path("return", codes.map(not), { isDefault: true });

    const [throws, returns] = forCaller([...chain, last]);

    expect(printed([throws as RawBranch])).toEqual([
      `throw ${upTo(18)
        .map((at) => `status() === ${400 + at}`)
        .join(" || ")}`,
    ]);
    expect(returns?.isDefault).toBe(true);
    expect(returns?.conditions).toHaveLength(18);
  });

  it("leaves out the tests that don't read the response, and says so", () => {
    const failed = compared("status", "gte", 400);
    const paths = [
      ...flagArms(17, [failed]),
      path("return", [not(failed)], { isDefault: true }),
    ];

    expect(printed(forCaller(paths))).toEqual([
      `throw status() >= 400 && ${MARKER}`,
      `return status() >= 400 && ${MARKER}`,
      "return !(status() >= 400)",
    ]);
  });

  it("makes one path of those that are the same without the left-out tests, with the fields any of them reads", () => {
    const arms = flagArms(17, [status(404)]).map((one, at) => ({
      ...one,
      ...(at < 2 ? reading(`field${at}`) : {}),
    }));

    const [throws, returns, ...others] = forCaller(arms);

    expect(others).toEqual([]);
    expect(throws?.expectedInput).toMatchObject({
      properties: { field0: {}, field1: {} },
    });
    expect(returns?.expectedInput).toBeNull();
  });

  it("counts a left-out test against the caller's confidence only when suss couldn't read it", () => {
    const failed = compared("status", "gte", 400);
    const read = flagArms(17, [failed]);
    const [first, ...others] = read as [RawBranch, ...RawBranch[]];
    const unread = { ...flag("f"), structured: null };

    expect(summaryOf(forCaller(read)).confidence.level).toBe("high");
    expect(
      summaryOf(
        forCaller([
          { ...first, conditions: [...first.conditions, unread] },
          ...others,
        ]),
      ).confidence,
    ).toMatchObject({
      level: "medium",
      reason: expect.stringContaining(MARKER.slice(0, 40)),
    });
  });

  it("keeps a path that tests nothing about the response apart from the others", () => {
    const early = path("return", [flag("cached")]);
    const paths = [
      early,
      ...upTo(17).map((at) => path("return", [status(400 + at)])),
    ];

    expect(printed(forCaller(paths))[0]).toBe(`return ${MARKER}`);
    expect(forCaller(paths)).toHaveLength(2);
  });

  it("keeps paths that read other fields of the body apart while they fit", () => {
    const chain = upTo(17).map((at) => path("return", [status(400 + at)]));
    const missing = path("return", [status(417)], reading("reason"));
    const tooMany = chain.map((one, at) => ({
      ...one,
      ...reading(`field${at}`),
    }));
    const readsOf = (paths: RawBranch[]) =>
      forCaller(paths).map((one) => one.expectedInput);

    expect(readsOf([...chain, missing])).toEqual([null, missing.expectedInput]);
    expect(readsOf(tooMany)).toEqual([null]);
  });

  it("names the error only when every joined path throws the same one", () => {
    const throwing = (exceptionType: string, code: number) => {
      const one = path("throw", [status(code)]);
      const exceptionAncestry = {
        ancestors: [`${exceptionType}Base`],
        incomplete: false,
      };
      const terminal = { ...one.terminal, exceptionType, exceptionAncestry };
      return { ...one, terminal };
    };
    const same = upTo(17).map((at) => throwing("NotFound", 400 + at));
    const [joined] = forCaller(same);
    const [ofTwo] = forCaller([...same, throwing("Conflict", 417)]);

    expect(joined?.terminal).toMatchObject({
      exceptionType: "NotFound",
      exceptionAncestry: { ancestors: ["NotFoundBase"] },
    });
    expect(ofTwo?.terminal.exceptionType).toBeNull();
    expect(ofTwo?.terminal).not.toHaveProperty("exceptionAncestry");
  });

  it("marks each test that is left as the helper's, and never the caller's own", () => {
    const failed = compared("status", "gte", 400);
    const at = { start: 11, end: 11 };
    const site = {
      helper: forCaller([
        ...flagArms(17, [failed]),
        path("return", [not(failed)]),
      ]),
      line: 11,
      at,
      ending: handOffEnding(at),
    };
    const caller = path("return", [status(409)], {
      location: { start: 12, end: 12 },
    });
    const { transitions } = summaryOf(
      splitAtHandOffs(
        [
          {
            ...caller,
            terminal: { ...caller.terminal, location: { start: 12, end: 12 } },
          },
        ],
        [site],
      ),
    );

    expect(transitions.length).toBeGreaterThan(0);
    for (const transition of transitions) {
      const [own, ...fromHelper] = transition.conditions;
      expect(ownConditions(transition)).toEqual([own]);
      expect(readWrapperMetadata(transition)?.tested).toEqual([
        { from: HANDLE, conditions: fromHelper },
      ]);
    }
  });
});

describe("the ways past several helpers that read the response", () => {
  const called = (paths: RawBranch[], line: number) => ({
    helper: paths,
    line,
    at: { start: line, end: line },
    ending: handOffEnding({ start: line, end: line }),
    readsHanded: readsStatus,
  });
  /** A helper that returns early on two statuses and goes on otherwise. */
  const returnsOn = (code: number) => [
    path("return", [status(code)]),
    path("return", [not(status(code)), status(code + 1)]),
    path("return", [not(status(code)), not(status(code + 1))], {
      isDefault: true,
    }),
  ];
  const caller = (more: Partial<RawBranch>): RawBranch => {
    const location = { start: 90, end: 90 };
    const ended = path("return", [flag("ready")], { location, ...more });
    return { ...ended, terminal: { ...ended.terminal, location } };
  };
  const pastCalls = (count: number, more: Partial<RawBranch> = {}) =>
    splitAtHandOffs(
      [caller(more)],
      upTo(count).map((at) => called(returnsOn(400 + at * 2), 10 + at)),
    );

  it("lists each way while there are few enough", () => {
    expect(pastCalls(2)).toHaveLength(9);
    expect(pastCalls(5)).toHaveLength(243);
  });

  it("joins them past the limit, however many calls there are", () => {
    for (const count of [6, 10, 20]) {
      const past = pastCalls(count);
      expect(past.length).toBeGreaterThan(0);
      expect(past.length).toBeLessThan(243);
    }
  });

  it("goes on where two helpers saw one test come out both ways, since the variable may have a second response", () => {
    const onlyMissing = [
      path("return", [status(404)]),
      path("throw", [not(status(404))]),
    ];
    const neverMissing = [
      path("throw", [status(404)]),
      path("return", [not(status(404))]),
    ];

    const past = splitAtHandOffs(
      [caller({})],
      [called(onlyMissing, 10), called(neverMissing, 11)],
    );

    expect(printed(past)).toHaveLength(1);
    expect(past[0]?.terminal.kind).toBe("return");
  });

  it("keeps what the caller tested and read before the calls", () => {
    const read = reading("title");

    for (const past of pastCalls(6, read)) {
      expect(past.conditions[0]).toEqual(flag("ready"));
      expect(past.expectedInput).toEqual(read.expectedInput);
    }
  });
});

describe("a joined test of helpers further down", () => {
  const STATUSES = 80;
  const throwing = (from?: RawCondition["from"]) =>
    upTo(STATUSES).map((at) =>
      path("throw", [
        { ...status(400 + at), ...(from === undefined ? {} : { from }) },
      ]),
    );
  const conditionsOf = (paths: RawBranch[]) =>
    forCaller(paths).flatMap(({ conditions }) => conditions);

  it("is left unread once it is made of too many comparisons", () => {
    const [joined, ...more] = conditionsOf(throwing(HANDLE));

    expect(more).toEqual([]);
    expect(joined?.structured).toBeNull();
    expect(joined?.sourceText).toContain("more than 64 tests");
  });

  it("is read in full where the helper wrote every comparison itself", () => {
    const [joined] = conditionsOf(throwing());

    expect(JSON.stringify(joined?.structured)).toContain(
      String(400 + STATUSES - 1),
    );
  });
});

describe("a joined path next to the paths it replaces", () => {
  const CODES = [200, 204, 400, 401, 404, 409, 422, 500];

  /** Whether the tests on the status let this one through, whatever the flags are. */
  function lets(test: Predicate, code: number): boolean {
    if (test.type === "negation") {
      return !readsStatus(test.operand) || !lets(test.operand, code);
    }
    if (test.type === "compound") {
      return test.op === "or"
        ? test.operands.some((one) => lets(one, code))
        : test.operands.every((one) => lets(one, code));
    }
    if (test.type !== "comparison" || !readsStatus(test)) {
      return true;
    }
    const value = (test.right as { value: number }).value;
    return test.op === "eq" ? code === value : code >= value;
  }

  /** For each status, the ways a caller can go on with it. */
  const endings = (paths: RawBranch[]): string[] =>
    CODES.map((code) => {
      const taken = summaryOf(paths).transitions.filter(({ conditions }) =>
        conditions.every((test) => lets(test, code)),
      );
      const kinds = new Set(taken.map(({ output }) => output.type));
      return `${code}: ${[...kinds].sort().join(", ")}`;
    });

  interface Mix {
    /** How many of ten tests are on a flag. The others are on the status. */
    flagsInTen: number;
    /** How many fields the paths choose from, with none of them as one choice. */
    fields: number;
  }

  /** A helper with five tests on each path and an ending and a read for each, from a seed. */
  function helperFrom(seed: number, { flagsInTen, fields }: Mix): RawBranch[] {
    let state = (seed + 1) * 7919;
    const upTill = (limit: number): number => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return (state >>> 0) % limit;
    };
    const pathsUnder = (under: RawCondition[], depth: number): RawBranch[] => {
      if (depth === 0) {
        const kind = upTill(2) === 0 ? "throw" : "return";
        const field = upTill(fields);
        return [path(kind, under, field === 0 ? {} : reading(`f${field}`))];
      }
      const code = CODES[upTill(CODES.length)] as number;
      const onStatus = [status(code), compared("status", "gte", code)];
      const test =
        upTill(10) < flagsInTen
          ? flag(`f${upTill(9)}`)
          : (onStatus[upTill(2)] as RawCondition);
      return [
        ...pathsUnder([...under, test], depth - 1),
        ...pathsUnder([...under, not(test)], depth - 1),
      ];
    };
    return pathsUnder([], 5);
  }

  it.each([
    ["with most tests on other things", { flagsInTen: 8, fields: 4 }],
    ["with most tests on the status", { flagsInTen: 1, fields: 3 }],
    ["that read a field on each path", { flagsInTen: 1, fields: 1000 }],
  ])(
    "takes each status to the same endings, for random helpers %s",
    (_mix, mix) => {
      for (const seed of upTo(100)) {
        const paths = helperFrom(seed, mix);
        const joined = forCaller(paths);
        if (joined.length === 0) {
          continue;
        }

        const ids = summaryOf(joined).transitions.map(({ id }) => id);
        expect(paths).toHaveLength(32);
        expect(joined.length).toBeLessThanOrEqual(MAX_HELPER_PATHS);
        expect([seed, new Set(ids).size]).toEqual([seed, joined.length]);
        expect([seed, endings(joined)]).toEqual([seed, endings(paths)]);
      }
    },
  );
});
