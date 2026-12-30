import { describe, expect, it } from "vitest";

import {
  type BranchEnding,
  effectsFiringOn,
  firesOn,
  guardsAsReached,
  guardsHoldOn,
  inLoopAround,
  readsOn,
  runsBefore,
  unstatedGuards,
} from "./effectGuards.js";
import { rawConditionOf, testedAt } from "./sameTest.js";

import type { RawCondition } from "./index.js";

function condition(
  sourceText: string,
  polarity: RawCondition["polarity"],
): RawCondition {
  return { sourceText, structured: null, polarity, source: "explicit" };
}

/** A file that writes the names again on line 10. Its one `switch` is in a loop on lines 2 to 6. */
const FILE = {
  readSame: ([one]: readonly Lines[], [other]: readonly Lines[]) =>
    isBeforeTheWrite(one) === isBeforeTheWrite(other),
  linesOfOneArm: ([one]: readonly Lines[], [other]: readonly Lines[]) =>
    one?.start === other?.start ? null : { start: 2, end: 6 },
};

type Lines = { readonly start: number; readonly end: number };

const isBeforeTheWrite = (lines: Lines | undefined): boolean =>
  lines !== undefined && lines.start < 10;

/** The same test on a line of that file. */
const onLine = (
  start: number,
  sourceText: string,
  polarity: RawCondition["polarity"],
  file = FILE,
): RawCondition =>
  testedAt(condition(sourceText, polarity), {
    places: [{ start, end: start }],
    isArm: sourceText.startsWith("kind"),
    file,
  });

function endingAt(
  line: number,
  conditions: RawCondition[] = [],
  loopAround?: { start: number; end: number },
): BranchEnding {
  return {
    conditions,
    terminal: {
      kind: "response",
      statusCode: null,
      body: null,
      exceptionType: null,
      message: null,
      component: null,
      renderTree: null,
      delegateTarget: null,
      emitEvent: null,
      location: { start: line, end: line },
    },
    ...(loopAround === undefined ? {} : { loopAround }),
  };
}

describe("firesOn", () => {
  it("keeps a write after an early raise off the raise's branch", () => {
    expect(firesOn({ line: 9 }, endingAt(5))).toBe(false);
    expect(firesOn({ line: 3 }, endingAt(5))).toBe(true);
  });

  it("keeps a call off a branch that recorded its guard the other way around", () => {
    const site = { line: 3, preconditions: [condition("found", "negative")] };

    expect(firesOn(site, endingAt(8, [condition("found", "positive")]))).toBe(
      false,
    );
  });

  it("keeps a call later in the loop around the terminal, since an earlier pass may have run it", () => {
    const site = { line: 7, preconditions: [condition("ok", "positive")] };
    const branch = endingAt(6, [condition("ok", "negative")], {
      start: 5,
      end: 8,
    });

    expect(firesOn(site, branch)).toBe(true);
    expect(firesOn({ line: 9 }, branch)).toBe(false);
  });

  it("keeps cleanup on a branch that ended inside its try, and off one that ended before it", () => {
    const cleanup = { line: 12, cleansUpFrom: 6 };

    expect(firesOn(cleanup, endingAt(8))).toBe(true);
    expect(firesOn(cleanup, endingAt(4))).toBe(false);
  });

  it("keeps a call in one clause of a try off a branch that ends in another", () => {
    const inFirst = { line: 5, otherClauses: [{ start: 8, end: 10 }] };

    expect(firesOn(inFirst, endingAt(6))).toBe(true);
    expect(firesOn(inFirst, endingAt(9))).toBe(false);
    expect(firesOn(inFirst, endingAt(12))).toBe(true);
    expect(firesOn(inFirst, endingAt(9, [], { start: 2, end: 11 }))).toBe(true);
  });

  it("keeps a call a throw jumped over off the handler's branch, unless a loop around the terminal may have run it", () => {
    const handled = { ...endingAt(9), skipped: [{ start: 4, end: 6 }] };

    expect(firesOn({ line: 5 }, handled)).toBe(false);
    expect(firesOn({ line: 3 }, handled)).toBe(true);
    expect(
      firesOn({ line: 5 }, { ...handled, loopAround: { start: 2, end: 10 } }),
    ).toBe(true);
  });

  it("keeps a call in one arm of a switch off a branch that went through another", () => {
    const inFirst = {
      line: 4,
      preconditions: [onLine(3, "kind === 'a'", "positive")],
    };
    const [same, other] = [
      onLine(3, "kind === 'a'", "positive"),
      onLine(5, "kind === 'b'", "positive"),
    ];

    expect(firesOn(inFirst, endingAt(6, [same]))).toBe(true);
    expect(firesOn(inFirst, endingAt(6, [other]))).toBe(false);
    expect(readsOn(inFirst, endingAt(6, [other]), () => false)).toBe(false);
  });

  it("keeps a call in one arm on a branch that ends after the loop, since another round may have run it", () => {
    const inFirst = {
      line: 4,
      preconditions: [onLine(3, "kind === 'a'", "positive")],
    };
    const other = onLine(5, "kind === 'b'", "positive");

    expect(firesOn(inFirst, endingAt(8, [other]))).toBe(true);
    expect(firesOn(inFirst, endingAt(6, [other], { start: 2, end: 6 }))).toBe(
      true,
    );
  });
});

describe("readsOn", () => {
  const onStatus = (guard: RawCondition): boolean =>
    guard.sourceText.startsWith("res.");
  const site = { line: 3, preconditions: [condition("res.ok", "negative")] };

  it("puts a read under a status test on the branch that states the test", () => {
    const branch = endingAt(5, [condition("res.ok", "negative")]);
    expect(readsOn(site, branch, onStatus)).toBe(true);
  });

  it("keeps a read under a status test off a branch that says nothing about it", () => {
    expect(firesOn(site, endingAt(5))).toBe(true);
    expect(readsOn(site, endingAt(5), onStatus)).toBe(false);
  });

  it("puts a read under any other guard on a branch that does not contradict it", () => {
    const guarded = {
      line: 3,
      preconditions: [condition("data.exists", "positive")],
    };
    expect(readsOn(guarded, endingAt(5), onStatus)).toBe(true);
    expect(
      readsOn(
        guarded,
        endingAt(5, [condition("data.exists", "negative")]),
        onStatus,
      ),
    ).toBe(false);
  });

  it("keeps a read in one clause of a try off a branch that ends in another", () => {
    const read = { line: 3, otherClauses: [{ start: 5, end: 6 }] };
    expect(readsOn(read, endingAt(5), onStatus)).toBe(false);
    expect(readsOn(read, endingAt(8), onStatus)).toBe(true);
  });

  it("keeps a read written after the terminal off it", () => {
    expect(readsOn({ line: 9 }, endingAt(5), onStatus)).toBe(false);
    expect(readsOn({ line: 4 }, endingAt(5), onStatus)).toBe(true);
  });

  it("keeps a read a throw jumped over off the handler's branch", () => {
    const handled = { ...endingAt(9), skipped: [{ start: 4, end: 6 }] };
    expect(readsOn({ line: 5 }, handled, onStatus)).toBe(false);
  });

  it("keeps a read in a try off the branch an unknown error took to a handler", () => {
    const [tried, other] = [
      { start: 2, end: 6 },
      { start: 7, end: 9 },
    ];
    const caught = rawConditionOf(
      {
        sourceText: "catch",
        polarity: "positive",
        source: "catchBlock",
        expression: null,
        handlerOf: tried,
      },
      null,
      null,
    );
    const handled = endingAt(12, [caught]);
    expect(readsOn({ line: 3, triedIn: [tried] }, handled, onStatus)).toBe(
      false,
    );
    expect(readsOn({ line: 3, triedIn: [other] }, handled, onStatus)).toBe(
      true,
    );
    expect(readsOn({ line: 3 }, handled, onStatus)).toBe(true);
    expect(readsOn({ line: 3, triedIn: [tried] }, endingAt(6), onStatus)).toBe(
      true,
    );
  });
});

describe("effectsFiringOn", () => {
  it("keeps the effects that fire, in the order given", () => {
    const placed = [
      { effect: "read", site: { line: 2 } },
      { effect: "write", site: { line: 9 } },
      { effect: "log", site: { line: 4 } },
    ];

    expect(effectsFiringOn(placed, endingAt(5))).toEqual(["read", "log"]);
  });

  describe("with calls put off until the unit leaves", () => {
    const placed = [
      { effect: "open", site: { line: 1 } },
      { effect: "close", site: { line: 2, deferredOrder: 0 } },
      { effect: "flush", site: { line: 3, deferredOrder: 1 } },
      { effect: "sync", site: { line: 4, deferredOrder: 1 } },
      { effect: "work", site: { line: 5 } },
      { effect: "never", site: { line: 9, deferredOrder: 2 } },
    ];

    it("runs those last, the last one put off first", () => {
      expect(effectsFiringOn(placed, endingAt(6))).toEqual([
        "open",
        "work",
        "flush",
        "sync",
        "close",
      ]);
    });

    it("runs none of them on a branch that ends the process", () => {
      const ending = endingAt(6);
      expect(
        effectsFiringOn(placed, {
          ...ending,
          terminal: { ...ending.terminal, kind: "exit" },
        }),
      ).toEqual(["open", "work"]);
    });
  });
});

describe("guardsHoldOn", () => {
  it("lets an effect nobody gated onto every branch", () => {
    expect(guardsHoldOn(undefined, [condition("flag", "positive")])).toBe(true);
    expect(guardsHoldOn([], [condition("flag", "positive")])).toBe(true);
  });

  it("lets a guarded effect onto the branch that agrees with it", () => {
    expect(
      guardsHoldOn(
        [condition("flag", "positive")],
        [condition("flag", "positive")],
      ),
    ).toBe(true);
  });

  it("keeps a guarded effect off the branch that recorded the other way", () => {
    expect(
      guardsHoldOn(
        [condition("flag", "positive")],
        [condition("flag", "negative")],
      ),
    ).toBe(false);
  });

  it("keeps a guarded effect where the branch says nothing about the guard", () => {
    expect(
      guardsHoldOn(
        [condition("item.ok", "positive")],
        [condition("items.length > 0", "positive")],
      ),
    ).toBe(true);
  });

  it("needs every guard to survive, not just one", () => {
    expect(
      guardsHoldOn(
        [condition("a", "positive"), condition("b", "positive")],
        [condition("a", "positive"), condition("b", "negative")],
      ),
    ).toBe(false);
  });

  it("lets an effect under a test of a new value onto the branch where the old one failed", () => {
    const left = [onLine(3, "conn", "negative")];

    expect(guardsHoldOn([onLine(12, "conn", "positive")], left)).toBe(true);
    expect(guardsHoldOn([onLine(5, "conn", "positive")], left)).toBe(false);
  });

  it("tells a test in another file from one with its text and its line", () => {
    const elsewhere = onLine(3, "conn", "positive", { ...FILE });

    expect(guardsHoldOn([elsewhere], [onLine(3, "conn", "negative")])).toBe(
      true,
    );
  });

  it("goes by the text when only one of the two says where it was read", () => {
    expect(
      guardsHoldOn(
        [onLine(12, "conn", "positive")],
        [condition("conn", "negative")],
      ),
    ).toBe(false);
  });
});

describe("unstatedGuards", () => {
  it("lists a guard when the branch only tests the value the name had before", () => {
    const guard = onLine(12, "conn", "positive");

    expect(unstatedGuards([guard], [onLine(3, "conn", "negative")])).toEqual([
      guard,
    ]);
    expect(unstatedGuards([guard], [onLine(11, "conn", "negative")])).toEqual(
      [],
    );
  });

  it("lists the guards the branch writes neither way, in the call's order", () => {
    expect(
      unstatedGuards(
        [
          condition("a", "positive"),
          condition("b", "negative"),
          condition("c", "positive"),
        ],
        [condition("a", "positive"), condition("c", "negative")],
      ),
    ).toEqual([condition("b", "negative")]);
  });

  it("lists nothing for a call with no guards", () => {
    expect(unstatedGuards(undefined, [condition("a", "positive")])).toEqual([]);
  });
});

describe("guardsAsReached", () => {
  it("takes each guard from a path that reaches the call, and keeps one no path states", () => {
    const read: RawCondition = {
      ...condition("a", "positive"),
      structured: {
        type: "opaque",
        sourceText: "a",
        reason: "externalFunction",
      },
    };

    expect(
      guardsAsReached(
        [condition("a", "positive"), condition("b", "negative")],
        [{ conditions: [read] }, { conditions: [condition("a", "positive")] }],
      ),
    ).toEqual([read, condition("b", "negative")]);
    expect(
      guardsAsReached(undefined, [{ conditions: [read] }]),
    ).toBeUndefined();
  });
});

describe("inLoopAround", () => {
  it("says whether the call is written inside the loop around the terminal", () => {
    const inLoop = endingAt(12, [], { start: 10, end: 13 });

    expect(inLoopAround({ line: 11 }, inLoop)).toBe(true);
    expect(inLoopAround({ line: 9 }, inLoop)).toBe(false);
    expect(inLoopAround({ line: 11 }, endingAt(12))).toBe(false);
  });
});

describe("runsBefore", () => {
  it("counts a call written on the terminal's own line", () => {
    expect(runsBefore(12, 12)).toBe(true);
  });

  it("counts a call written inside the terminal's own expression", () => {
    expect(runsBefore(13, 14)).toBe(true);
  });

  it("keeps a call written after the terminal off it", () => {
    expect(runsBefore(15, 14)).toBe(false);
  });
});
