import { describe, expect, it } from "vitest";

import {
  formatConditions,
  optionalShape,
  readWrapperMetadata,
} from "@suss/behavioral-ir";

import {
  type HandOffSite,
  handOffAt,
  handOffEnding,
  helperPathsOnVariables,
  onHelperNamesAsText,
  reachingEnd,
  splitAtHandOffs,
} from "./helperHandOff.js";
import { assembleSummary } from "./index.js";
import { mergeReadShapes } from "./mergedReads.js";
import { writtenReading } from "./reading.js";

import type { TypeShape, ValueRef } from "@suss/behavioral-ir";
import type {
  RawBranch,
  RawCondition,
  RawEffect,
  RawTerminal,
} from "./index.js";

function condition(
  sourceText: string,
  polarity: RawCondition["polarity"],
  source: RawCondition["source"] = "explicit",
): RawCondition {
  return { sourceText, structured: null, polarity, source };
}

function terminal(
  kind: RawTerminal["kind"],
  location: { start: number; end: number },
): RawTerminal {
  return {
    kind,
    statusCode: null,
    body: null,
    exceptionType: kind === "throw" ? "Error" : null,
    message: null,
    component: null,
    location,
  } as RawTerminal;
}

function branch(
  kind: RawTerminal["kind"],
  location: { start: number; end: number },
  conditions: RawCondition[],
  isDefault: boolean,
): RawBranch {
  return {
    conditions,
    terminal: terminal(kind, location),
    effects: [],
    location,
    isDefault,
  };
}

const lines = (line: number) => ({ start: line, end: line });

const CHECK = { file: "src/check.ts", name: "check" };

function handOff(
  line: number,
  helper: RawBranch[],
  preconditions?: RawCondition[],
): HandOffSite {
  return {
    helper,
    line,
    at: lines(line),
    ending: handOffEnding(lines(line)),
    ...(preconditions === undefined ? {} : { preconditions }),
  };
}

/** A path the engine found reaching the call at `site`. */
function reaching(
  site: HandOffSite,
  conditions: RawCondition[],
  more: Partial<RawBranch> = {},
): RawBranch {
  return {
    conditions,
    terminal: site.ending,
    effects: [],
    location: site.at,
    isDefault: conditions.length === 0,
    ...more,
  };
}

function call(callee: string, line: number): RawEffect {
  return {
    type: "invocation",
    callee,
    args: [],
    async: false,
    location: lines(line),
  };
}

function outline(paths: readonly RawBranch[]): string[] {
  return paths.map((path) => {
    const conditions = path.conditions.map(
      (c) => `${c.polarity === "negative" ? "!" : ""}${c.sourceText}`,
    );
    return `${path.terminal.kind}@${path.location.start} [${conditions.join(", ")}]`;
  });
}

const failed = condition("bad", "positive");
const check = [
  branch("throw", lines(3), [failed], false),
  branch("return", lines(4), [condition("bad", "negative")], true),
];

describe("splitAtHandOffs", () => {
  const caller = branch("return", lines(12), [], true);

  it("ends the caller at the call where the helper throws, and goes on where it returns", () => {
    const site = handOff(11, check);

    const split = splitAtHandOffs([caller, reaching(site, [])], [site]);

    expect(outline(split)).toEqual(["throw@11 [bad]", "return@12 [!bad]"]);
    const [thrown, returned] = split;
    expect(returned?.terminal).toBe(caller.terminal);
    expect(returned?.isDefault).toBe(true);
    expect(thrown?.terminal.exceptionType).toBe("Error");
    expect(thrown?.terminal.location).toEqual(lines(11));
    expect(thrown?.isDefault).toBe(false);
  });

  it("builds a helper's ending from what the caller did before the call, once, whatever the caller tests after it", () => {
    const site = handOff(11, check);
    const later = condition("body.ready", "positive");
    const own = (line: number, test: RawCondition): RawBranch => ({
      ...branch("return", lines(line), [test], false),
      effects: [call("fetch", 10), call("audit", 13)],
    });

    const split = splitAtHandOffs(
      [
        own(14, later),
        own(15, { ...later, polarity: "negative" }),
        reaching(site, [], { effects: [call("fetch", 10)] }),
      ],
      [site],
    );

    expect(outline(split)).toEqual([
      "throw@11 [bad]",
      "return@14 [body.ready, !bad]",
      "return@15 [!body.ready, !bad]",
    ]);
    expect(split[0]?.effects).toEqual([call("fetch", 10)]);
  });

  it("keeps the guard around the call on the helper's ending, and the branch where the guard was false", () => {
    const retry = condition("retry", "positive");
    const site = handOff(11, check, [retry]);

    const split = splitAtHandOffs([caller, reaching(site, [retry])], [site]);

    expect(outline(split)).toEqual([
      "throw@11 [retry, bad]",
      "return@12 [retry, !bad]",
      "return@12 [!retry]",
    ]);
    expect(split.map((path) => path.isDefault)).toEqual([false, false, true]);
  });

  it("lists once an arm the engine listed beside the path that rejoins after the guard", () => {
    const retry = condition("retry", "positive");
    const notRetried = condition("retry", "negative");
    const site = handOff(11, check, [retry]);
    const skipped = {
      ...branch("return", lines(12), [notRetried], false),
      effects: [call("skip", 11)],
    };

    const split = splitAtHandOffs(
      [
        caller,
        branch("return", lines(12), [retry], false),
        skipped,
        reaching(site, [retry]),
      ],
      [site],
    );

    expect(outline(split)).toEqual([
      "throw@11 [retry, bad]",
      "return@12 [retry, !bad]",
      "return@12 [!retry]",
    ]);
    expect(split.map((path) => path.isDefault)).toEqual([false, false, true]);
    expect(split[2]?.effects).toEqual(skipped.effects);
  });

  it("lists once two helper paths that read the same at the call", () => {
    const caught = condition("catch", "positive", "catchBlock");
    const site = handOff(11, [
      branch("throw", lines(3), [caught], false),
      branch("throw", lines(6), [caught], false),
      branch("return", lines(8), [caught], false),
      branch("return", lines(9), [caught], false),
      branch("return", lines(10), [], true),
    ]);

    const split = splitAtHandOffs([caller, reaching(site, [])], [site]);

    expect(outline(split)).toEqual([
      "throw@11 [catch]",
      "return@12 [catch]",
      "return@12 []",
    ]);
  });

  it("runs a call in a catch on a branch that ends in that catch, though a throw in the try sent it there", () => {
    const caught = condition("catch", "positive", "catchBlock");
    const missing = condition("missing", "positive");
    const site = {
      ...handOff(11, check, [caught]),
      catchLines: { start: 10, end: 13 },
    };

    const split = splitAtHandOffs(
      [
        branch("return", lines(12), [missing], false),
        reaching(site, [missing]),
      ],
      [site],
    );

    expect(outline(split)).toEqual([
      "throw@11 [missing, bad]",
      "return@12 [missing, !bad]",
    ]);
  });

  it("runs a call in one catch on no path through another, though both print as catch", () => {
    const caught = (start: number): RawCondition => ({
      ...condition("catch", "positive", "catchBlock"),
      handlerOf: { file: "/app.ts", start, end: start + 4 },
    });
    const site: HandOffSite = {
      ...handOff(11, [branch("response", lines(3), [], false)], [caught(9)]),
      writesResponse: true,
    };
    const sent = (conditions: RawCondition[]) =>
      branch("response", lines(14), conditions, false);

    const split = splitAtHandOffs(
      [
        sent([]),
        sent([caught(2)]),
        sent([caught(2), caught(9)]),
        reaching(site, [caught(9)]),
      ],
      [site],
    );

    expect(outline(split)).toEqual([
      "response@11 [catch]",
      "response@14 [!catch]",
      "response@14 [catch, !catch]",
    ]);
  });

  it("reads the paths an adapter files under a hand-off's ending as the paths that reach its call", () => {
    const { call, site } = handOffAt(
      "check(resp)",
      { line: 11 },
      check,
      lines(11),
    );
    const reached: RawBranch = {
      conditions: [],
      effects: [],
      isDefault: true,
      ...reachingEnd(site),
    };

    expect(call).toBe("check(resp)");
    expect(outline(splitAtHandOffs([caller, reached], [site]))).toEqual([
      "throw@11 [bad]",
      "return@12 [!bad]",
    ]);
  });

  it("writes a guard the way the paths reaching the call read it, on every path", () => {
    const site = handOff(11, check, [condition("retry", "positive")]);
    const read: RawCondition = {
      ...condition("retry", "positive"),
      structured: {
        type: "truthinessCheck",
        subject: { type: "input", inputRef: "retry", path: [] },
        negated: false,
      },
    };

    const split = splitAtHandOffs([caller, reaching(site, [read])], [site]);

    expect(
      split.map((path) =>
        path.conditions
          .filter((one) => one.sourceText === "retry")
          .map((one) => one.structured?.type ?? null),
      ),
    ).toEqual([["truthinessCheck"], ["truthinessCheck"], ["truthinessCheck"]]);
  });

  it("splits the branch once for each guard it says nothing about", () => {
    const site = handOff(11, check, [
      condition("a", "positive"),
      condition("b", "negative"),
    ]);

    const split = splitAtHandOffs([caller], [site]);

    expect(outline(split)).toEqual([
      "return@12 [a, !b, !bad]",
      "return@12 [!a]",
      "return@12 [a, b]",
    ]);
  });

  it("leaves a branch alone where it states the call's guard the other way", () => {
    const site = handOff(11, check, [condition("retry", "positive")]);
    const notRetried = branch(
      "return",
      lines(12),
      [condition("retry", "negative")],
      false,
    );

    expect(splitAtHandOffs([notRetried], [site])).toEqual([notRetried]);
  });

  it("keeps a branch in the loop around a call both where the call ran on an earlier pass and where it didn't", () => {
    const site = handOff(11, check, [condition("item.ok", "positive")]);
    const inLoop = { ...caller, loopAround: { start: 10, end: 13 } };

    expect(outline(splitAtHandOffs([inLoop], [site]))).toEqual([
      "return@12 [!bad]",
      "return@12 []",
    ]);
  });

  it("goes on only past the call in the loop around a branch that states the call ran on the last pass", () => {
    const ok = condition("item.ok", "positive");
    const site = handOff(11, check, [ok]);
    const ranLast = {
      ...branch("return", lines(12), [ok], false),
      loopAround: { start: 10, end: 13 },
    };

    expect(outline(splitAtHandOffs([ranLast], [site]))).toEqual([
      "return@12 [item.ok, !bad]",
    ]);
  });

  it("keeps a branch that ends in the loop around a call to a helper that always sends, as the copy where the call didn't run", () => {
    const sends = branch("response", lines(3), [], false);
    const site: HandOffSite = {
      ...handOff(12, [sends], [condition("valid(item)", "negative")]),
      writesResponse: true,
    };
    const missingId = {
      ...branch(
        "response",
        lines(10),
        [condition("item.id", "negative")],
        false,
      ),
      loopAround: { start: 9, end: 14 },
    };

    expect(outline(splitAtHandOffs([missingId], [site]))).toEqual([
      "response@10 [!item.id]",
    ]);
  });

  it("keeps the loop the engine placed around the call on the helper's ending", () => {
    const site = handOff(11, check);
    const loopAround = { start: 10, end: 13 };

    const split = splitAtHandOffs([reaching(site, [], { loopAround })], [site]);

    expect(split[0]?.loopAround).toEqual(loopAround);
  });

  it("goes on to the next hand-off only on a path the first helper returned on", () => {
    const first = handOff(10, check);
    const second = handOff(11, check);

    const split = splitAtHandOffs(
      [caller, reaching(first, []), reaching(second, [])],
      [first, second],
    );

    expect(outline(split)).toEqual([
      "throw@10 [bad]",
      "throw@11 [!bad, bad]",
      "return@12 [!bad, !bad]",
    ]);
  });

  it("goes on once past each call to a helper that returns two ways differing in one test, however many calls there are", () => {
    const missing = condition("value === undefined", "positive");
    const present = condition("value === undefined", "negative");
    const text = (polarity: RawCondition["polarity"]) =>
      condition('typeof value !== "string"', polarity);
    const helper = [
      branch("response", lines(3), [missing], false),
      branch("return", lines(6), [present, text("positive")], false),
      branch("return", lines(8), [present, text("negative")], true),
    ];
    const sites = Array.from(
      { length: 20 },
      (_, at): HandOffSite => ({
        ...handOff(10 + at, helper),
        writesResponse: true,
      }),
    );
    const sent = branch("response", lines(40), [], true);

    const split = splitAtHandOffs(
      [sent, ...sites.map((site) => reaching(site, []))],
      sites,
    );

    expect(split).toHaveLength(21);
    expect(outline(split.slice(0, 2))).toEqual([
      "response@10 [value === undefined]",
      "response@11 [!value === undefined, value === undefined]",
    ]);
  });

  it("goes on once past each call to a helper that sends, along every path it returns on, however many calls there are", () => {
    const missing = condition("raw === undefined", "positive");
    const given = condition("raw === undefined", "negative");
    const nan = (polarity: RawCondition["polarity"]) =>
      condition("Number.isNaN(n)", polarity);
    const parseNumber = [
      branch("return", lines(3), [missing], false),
      branch("response", lines(6), [given, nan("positive")], false),
      branch("return", lines(8), [given, nan("negative")], true),
    ];
    const sites = Array.from(
      { length: 20 },
      (_, at): HandOffSite => ({
        ...handOff(10 + at, parseNumber),
        writesResponse: true,
      }),
    );
    const sent = branch("response", lines(40), [], true);

    const split = splitAtHandOffs(
      [sent, ...sites.map((site) => reaching(site, []))],
      sites,
    );

    expect(split).toHaveLength(21);
    expect(outline(split.slice(0, 2))).toEqual([
      "response@10 [!raw === undefined, Number.isNaN(n)]",
      "response@11 [!raw === undefined, Number.isNaN(n)]",
    ]);
    expect(outline(split.slice(-1))).toEqual(["response@40 []"]);
  });

  it("goes on past a helper that sends under only the tests every path it returns on takes", () => {
    const kept = condition("value !== null", "positive");
    const shape = (polarity: RawCondition["polarity"]) =>
      condition("Array.isArray(value)", polarity);
    const helper = [
      branch("return", lines(4), [kept, shape("positive")], false),
      branch(
        "return",
        lines(6),
        [kept, condition("strict", "positive"), shape("negative")],
        true,
      ),
    ];
    const site: HandOffSite = { ...handOff(11, helper), writesResponse: true };

    expect(outline(splitAtHandOffs([caller], [site]))).toEqual([
      "return@12 [value !== null]",
    ]);
  });

  it("goes on once past the calls on a branch with more ways through them than the split lists, and says so once", () => {
    const sends = [
      branch("response", lines(3), [failed], false),
      branch("return", lines(4), [condition("bad", "negative")], true),
    ];
    const sites = Array.from(
      { length: 10 },
      (_, at): HandOffSite => ({
        ...handOff(10 + at, sends, [condition(`item.f${at}`, "positive")]),
        writesResponse: true,
      }),
    );
    const inLoop = {
      ...branch("return", lines(30), [], true),
      loopAround: { start: 9, end: 31 },
    };

    expect(outline(splitAtHandOffs([inLoop], sites))).toEqual([
      "return@30 [unmodeled control flow (more than 16 ways past the calls that hand off the response)]",
    ]);
  });

  it("drops a branch past a call that always sends, after more ways than the split lists", () => {
    const sends = [
      branch("response", lines(3), [failed], false),
      branch("return", lines(4), [condition("bad", "negative")], true),
    ];
    const guarded = Array.from(
      { length: 6 },
      (_, at): HandOffSite => ({
        ...handOff(10 + at, sends, [condition(`query.f${at}`, "positive")]),
        writesResponse: true,
      }),
    );
    const always: HandOffSite = {
      ...handOff(17, [branch("response", lines(6), [], true)]),
      writesResponse: true,
    };
    const past = branch("response", lines(20), [], true);

    expect(splitAtHandOffs([past], [...guarded, always])).toEqual([]);
  });

  it("lists every way past calls to helpers that read a response, however many", () => {
    const reads = (name: string) =>
      Array.from({ length: 5 }, (_, at) =>
        branch(
          "return",
          lines(3 + at),
          [condition(`${name} ${at}`, "positive")],
          at === 4,
        ),
      );
    const sites = [handOff(10, reads("first")), handOff(11, reads("second"))];

    const split = splitAtHandOffs([caller], sites);

    expect(split).toHaveLength(25);
    expect(outline(split).filter((line) => line.includes("unmodeled"))).toEqual(
      [],
    );
  });

  it("leaves the branches as they are where nothing hands off", () => {
    expect(splitAtHandOffs([caller], [])).toEqual([caller]);
  });

  it("drops the branch past a call whose helper always throws, except where the call did not run", () => {
    const always = [branch("throw", lines(3), [], false)];
    const plain = handOff(11, always);
    const guarded = handOff(11, always, [condition("strict", "positive")]);

    expect(
      outline(splitAtHandOffs([caller, reaching(plain, [])], [plain])),
    ).toEqual(["throw@11 []"]);
    expect(outline(splitAtHandOffs([caller], [guarded]))).toEqual([
      "return@12 [!strict]",
    ]);
  });

  it("ends the caller on a helper path that exits the process", () => {
    const site = handOff(11, [branch("exit", lines(3), [failed], false)]);

    const [exited] = splitAtHandOffs([reaching(site, [])], [site]);

    expect(exited?.terminal.kind).toBe("exit");
    expect(exited?.location).toEqual(lines(11));
  });
});

describe("mergeReadShapes", () => {
  const unknown = { type: "unknown" } as const;
  const record = (properties: Record<string, TypeShape>): TypeShape => ({
    type: "record",
    properties,
  });

  it("joins the fields two readers read, nested ones included", () => {
    expect(
      mergeReadShapes(
        record({ json: record({ data: unknown }) }),
        record({ json: record({ error: unknown }), status: unknown }),
      ),
    ).toEqual(
      record({
        json: record({ data: unknown, error: unknown }),
        status: unknown,
      }),
    );
  });

  it.each(["constructor", "toString", "__proto__"])(
    "keeps a field called %s, which every object inherits, as the one reader reads it",
    (name) => {
      const theirs = Object.fromEntries([[name, optionalShape(unknown)]]);
      const merged = mergeReadShapes(record({ id: unknown }), record(theirs));
      expect(
        merged?.type === "record" && Object.entries(merged.properties),
      ).toEqual([
        ["id", unknown],
        [name, optionalShape(unknown)],
      ]);
    },
  );

  it("keeps whichever side read anything", () => {
    expect(mergeReadShapes(null, record({ a: unknown }))).toEqual(
      record({ a: unknown }),
    );
    expect(mergeReadShapes(record({ a: unknown }), null)).toEqual(
      record({ a: unknown }),
    );
    expect(mergeReadShapes(unknown, record({ a: unknown }))).toEqual(
      record({ a: unknown }),
    );
    expect(mergeReadShapes(null, null)).toBeNull();
  });

  it("keeps a record null-safe only when both readers read it that way", () => {
    const nullSafe = (properties: Record<string, TypeShape>): TypeShape => ({
      type: "record",
      properties,
      nullSafe: true,
    });
    expect(
      mergeReadShapes(nullSafe({ a: unknown }), nullSafe({ b: unknown })),
    ).toEqual(nullSafe({ a: unknown, b: unknown }));
    expect(
      mergeReadShapes(nullSafe({ a: unknown }), record({ b: unknown })),
    ).toEqual(record({ a: unknown, b: unknown }));
    expect(
      mergeReadShapes(record({ a: unknown }), nullSafe({ b: unknown })),
    ).toEqual(record({ a: unknown, b: unknown }));
  });

  it("keeps a field optional only when both readers can do without it", () => {
    const optional: TypeShape = {
      type: "union",
      variants: [unknown, { type: "undefined" }],
    };
    const oneOf = (...keys: string[]): TypeShape => ({
      type: "record",
      properties: Object.fromEntries(keys.map((key) => [key, optional])),
      requiredAnyOf: [{ keys }],
    });

    expect(
      mergeReadShapes(oneOf("a", "b"), record({ c: optional, a: optional })),
    ).toEqual({
      type: "record",
      properties: { a: optional, b: optional, c: optional },
      requiredAnyOf: [{ keys: ["a", "b"] }],
    });
    expect(mergeReadShapes(oneOf("a", "b"), record({ a: unknown }))).toEqual(
      record({ a: unknown, b: optional }),
    );
    expect(mergeReadShapes(record({ a: unknown }), oneOf("a", "b"))).toEqual(
      record({ a: unknown, b: optional }),
    );
  });

  it("joins the fields of an object that one reader can do without", () => {
    const error = (field: string) => record({ [field]: unknown });
    const both = record({ code: unknown, text: unknown });

    expect(
      mergeReadShapes(
        record({ error: optionalShape(error("code")) }),
        record({ error: error("text") }),
      ),
    ).toEqual(record({ error: both }));
    expect(
      mergeReadShapes(
        record({ error: optionalShape(error("code")) }),
        record({ error: optionalShape(error("text")) }),
      ),
    ).toEqual(record({ error: optionalShape(both) }));
  });

  it("gives a split branch the fields its helper read, and the fields the caller read", () => {
    const site = handOff(11, [
      {
        ...branch("return", lines(4), [], true),
        expectedInput: record({ json: record({ data: unknown }) }),
      },
    ]);
    const caller = {
      ...branch("return", lines(12), [], true),
      expectedInput: record({ status: unknown }),
    };

    const [split] = splitAtHandOffs([caller], [site]);

    expect(split?.expectedInput).toEqual(
      record({ json: record({ data: unknown }), status: unknown }),
    );
  });
});

describe("splitAtHandOffs, where the call is written", () => {
  const caller = branch("return", lines(12), [], true);

  it("skips a call written after the branch ends", () => {
    const site = handOff(13, check);

    expect(splitAtHandOffs([caller], [site])).toEqual([caller]);
  });

  it("counts a call in a finally block on a branch that ended inside its try", () => {
    const site = { ...handOff(14, check), cleansUpFrom: 9 };

    expect(outline(splitAtHandOffs([caller], [site]))).toEqual([
      "return@12 [!bad]",
    ]);
  });

  it("leaves a finally call off a branch that ended before its try", () => {
    const site = { ...handOff(14, check), cleansUpFrom: 13 };

    expect(splitAtHandOffs([caller], [site])).toEqual([caller]);
  });

  describe("a helper that writes the response itself", () => {
    const status = writtenReading(403, { start: 30, end: 33 });
    const forbidden: RawBranch = {
      ...branch(
        "response",
        { start: 3, end: 3 },
        [condition("owner?", "negative")],
        false,
      ),
      statusCodeReading: { reading: status },
    };
    const goesOn = branch(
      "delegate",
      { start: 4, end: 4 },
      [condition("owner?", "positive")],
      true,
    );
    const responding: HandOffSite = {
      ...handOff(10, [forbidden, goesOn]),
      writesResponse: true,
    };
    const later = branch(
      "response",
      { start: 12, end: 12 },
      [condition("gone?", "positive")],
      false,
    );

    it("ends the caller at the call on a path where the helper responds, with the helper's status", () => {
      const [ended, onward] = splitAtHandOffs(
        [later, reaching(responding, [])],
        [responding],
      );

      expect(ended?.location).toEqual({ start: 10, end: 10 });
      expect(ended?.statusCodeReading?.reading).toEqual(status);
      expect(outline([ended as RawBranch])).toEqual(["response@10 [!owner?]"]);
      expect(onward?.location).toEqual({ start: 12, end: 12 });
    });

    it("goes on to a second such helper on a path the first returned on", () => {
      const admin = (polarity: RawCondition["polarity"]) => [
        condition("admin?", polarity),
      ];
      const second: HandOffSite = {
        ...handOff(11, [
          { ...forbidden, conditions: admin("negative") },
          { ...goesOn, conditions: admin("positive") },
        ]),
        writesResponse: true,
      };
      const split = splitAtHandOffs(
        [later, reaching(responding, []), reaching(second, [])],
        [responding, second],
      );

      expect(outline(split)).toEqual([
        "response@10 [!owner?]",
        "response@11 [owner?, !admin?]",
        "response@12 [gone?, owner?, admin?]",
      ]);
    });

    it("leaves a helper that only reads a response going on to the caller's ending", () => {
      const reads = handOff(10, [forbidden, goesOn]);
      const split = splitAtHandOffs([later, reaching(reads, [])], [reads]);

      expect(split.map((path) => path.location.start)).toEqual([12, 12]);
    });
  });
});

describe("onHelperNamesAsText", () => {
  const onName = (ref: ValueRef): RawCondition => ({
    ...condition("x", "positive"),
    structured: { type: "truthinessCheck", subject: ref, negated: false },
  });

  it("keeps only the text of a test on the helper's parameter or local", () => {
    const names = new Set(["user", "result"]);

    expect(
      onHelperNamesAsText(
        onName({ type: "input", inputRef: "user", path: [] }),
        names,
      ).structured,
    ).toBeNull();
    expect(
      onHelperNamesAsText(
        onName({ type: "dependency", name: "result", accessChain: ["ok?"] }),
        names,
      ).structured,
    ).toBeNull();
  });

  it("keeps a test on the request, which the caller reads too", () => {
    const onParams = onName({
      type: "input",
      inputRef: "params",
      path: ["id"],
    });

    expect(onHelperNamesAsText(onParams, new Set(["user"]))).toBe(onParams);
  });
});

describe("helperPathsOnVariables", () => {
  const onParameter = (path: string[]): RawCondition => ({
    ...condition("resp.status >= 400", "positive"),
    structured: {
      type: "comparison",
      left: { type: "input", inputRef: "resp", path },
      op: "gte",
      right: { type: "literal", value: 400 },
    },
  });

  it("writes the helper's test on its parameter as a test on the caller's variable", () => {
    const paths = helperPathsOnVariables(
      [branch("throw", { start: 3, end: 3 }, [onParameter(["status"])], false)],
      new Map([["resp", "response"]]),
      CHECK,
    );

    expect(paths?.[0]?.conditions[0]?.structured).toEqual({
      type: "comparison",
      left: { type: "dependency", name: "response", accessChain: ["status"] },
      op: "gte",
      right: { type: "literal", value: 400 },
    });
    expect(paths?.[0]?.conditions[0]?.from).toEqual(CHECK);
  });

  it("renames a parameter the helper reads as a dependency, through a derived read", () => {
    const derived: RawCondition = {
      ...condition("resp.ok", "positive"),
      structured: {
        type: "truthinessCheck",
        subject: {
          type: "derived",
          from: { type: "dependency", name: "resp", accessChain: [] },
          derivation: { type: "propertyAccess", property: "ok" },
        },
        negated: false,
      },
    };

    const paths = helperPathsOnVariables(
      [branch("throw", { start: 3, end: 3 }, [derived], false)],
      new Map([["resp", "response"]]),
      CHECK,
    );

    expect(JSON.stringify(paths?.[0]?.conditions)).toContain(
      '"name":"response"',
    );
  });

  it("follows no helper that never tests what it was handed", () => {
    const other: RawCondition = {
      ...condition("label", "positive"),
      structured: {
        type: "truthinessCheck",
        subject: { type: "input", inputRef: "label", path: [] },
        negated: false,
      },
    };

    expect(
      helperPathsOnVariables(
        [
          branch("throw", { start: 3, end: 3 }, [other], false),
          branch(
            "return",
            { start: 4, end: 4 },
            [condition("x", "negative")],
            true,
          ),
        ],
        new Map([["resp", "response"]]),
        CHECK,
      ),
    ).toBeNull();
  });

  it("makes one path of a helper's when they are more than a caller can take on", () => {
    const many = Array.from({ length: 17 }, (_, line) =>
      branch(
        "throw",
        { start: line, end: line },
        [onParameter(["status"])],
        false,
      ),
    );

    const joined = helperPathsOnVariables(
      many,
      new Map([["resp", "response"]]),
      CHECK,
    );

    expect(joined).toHaveLength(1);
    expect(joined?.[0]?.conditions).toMatchObject([
      {
        from: CHECK,
        structured: { left: { name: "response", accessChain: ["status"] } },
      },
    ]);
  });
});

describe("the tests a helper makes, on the caller's summary", () => {
  const status = (
    value: number,
    polarity: RawCondition["polarity"],
    from?: RawCondition["from"],
  ): RawCondition => ({
    ...condition(`status === ${value}`, polarity),
    structured: {
      type: "comparison",
      left: { type: "dependency", name: "fetch", accessChain: ["status"] },
      op: "eq",
      right: { type: "literal", value },
    },
    ...(from === undefined ? {} : { from }),
  });

  /** Each path's conditions as text, and the ones it says a helper tests. */
  function testsOn(branches: RawBranch[]): string[] {
    const summary = assembleSummary({
      identity: {
        name: "loadLines",
        kind: "client",
        file: "src/client.ts",
        range: { start: 1, end: 20 },
        exportName: "loadLines",
        exportPath: ["loadLines"],
      },
      boundaryBinding: null,
      parameters: [],
      branches,
      dependencyCalls: [],
      declaredContract: null,
    });
    return summary.transitions.map((transition) => {
      const tested = readWrapperMetadata(transition)?.tested ?? [];
      const helpers = tested.map(
        ({ from, conditions }) =>
          `${from.name}: ${formatConditions(conditions)}`,
      );
      return `${formatConditions(transition.conditions)} [${helpers.join("; ")}]`;
    });
  }

  const helper = [
    branch("return", lines(3), [status(422, "positive", CHECK)], false),
    branch("return", lines(5), [status(422, "negative", CHECK)], true),
  ];

  it("marks the helper's test on both of its paths, and never the caller's own", () => {
    const caller = branch(
      "return",
      lines(12),
      [status(409, "positive")],
      false,
    );

    expect(testsOn(splitAtHandOffs([caller], [handOff(11, helper)]))).toEqual([
      "fetch().status === 409 && fetch().status === 422 [check: fetch().status === 422]",
      "fetch().status === 409 && !(fetch().status === 422) [check: !(fetch().status === 422)]",
    ]);
  });

  it("leaves out a test that the caller makes as well", () => {
    const caller = branch("return", lines(12), [status(422, "negative")], true);

    expect(testsOn(splitAtHandOffs([caller], [handOff(11, helper)]))).toEqual([
      "!(fetch().status === 422) && fetch().status === 422 [check: fetch().status === 422]",
      "!(fetch().status === 422) && !(fetch().status === 422) []",
    ]);
  });

  it("marks only the tests that are left where a helper's paths are joined into one", () => {
    const site: HandOffSite = {
      ...handOff(11, [
        branch(
          "return",
          lines(3),
          [status(422, "negative", CHECK), status(404, "positive", CHECK)],
          false,
        ),
        branch(
          "return",
          lines(5),
          [status(422, "negative", CHECK), status(404, "negative", CHECK)],
          true,
        ),
      ]),
      writesResponse: true,
    };
    const caller = branch(
      "return",
      lines(12),
      [status(409, "positive")],
      false,
    );

    expect(testsOn(splitAtHandOffs([caller], [site]))).toEqual([
      "fetch().status === 409 && !(fetch().status === 422) [check: !(fetch().status === 422)]",
    ]);
  });

  it("lists each helper's tests apart", () => {
    const other = { file: "src/other.ts", name: "other" };
    const caller = branch("return", lines(20), [], true);
    const second = [
      branch("return", lines(9), [status(410, "negative", other)], true),
    ];

    expect(
      testsOn(
        splitAtHandOffs(
          [caller],
          [handOff(11, [helper[1] as RawBranch]), handOff(12, second)],
        ),
      ),
    ).toEqual([
      "!(fetch().status === 422) && !(fetch().status === 410) [check: !(fetch().status === 422); other: !(fetch().status === 410)]",
    ]);
  });
});
