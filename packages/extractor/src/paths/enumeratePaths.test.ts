/**
 * Direct coverage of the generic path engine against StructuredStatement
 * trees built by hand. No language adapter is involved, so these tests pin
 * down what a lowering can rely on, whatever ts-morph or some later
 * language's lowering happens to produce. The TypeScript adapter's own
 * pathConditions tests cover the same behaviour end to end.
 */

import { describe, expect, it } from "vitest";

import {
  enumerateOrDegrade,
  enumerateStructuredPaths,
  leavesOnEveryPath,
  PathBudgetExceeded,
  pathsThatRespond,
  placeTerminals,
  throwsOnEveryPath,
  UnmodeledFlow,
} from "./enumeratePaths.js";

import type { CaughtThrow } from "./enumeratePaths.js";
import type {
  CaseGroup,
  ConditionHandle,
  ConditionInfo,
  ExitKind,
  StructuredStatement,
} from "./structuredStatement.js";

type S = StructuredStatement<string>;

// ---------------------------------------------------------------------------
// Fixture builders. Cond is `string`, a condition's display text, which the
// engine never looks inside. Terminal is `string` too, an id this test picks.
// The exitKind on an if, switch, loop, or try comes from the children the same
// way a lowering's own deep scan would work it out, so the fixtures stay
// consistent without anyone tracking it by hand at every call site.
// ---------------------------------------------------------------------------

const cond = (sourceText: string): ConditionHandle<string> => ({
  sourceText,
  expression: null,
});

const ret = (): S => ({ kind: "exit", exit: "return", exitKind: "return" });
const thr = (): S => ({ kind: "exit", exit: "throw", exitKind: "throw" });
const brk = (): S => ({ kind: "exit", exit: "break", exitKind: null });
const opq = (): S => ({ kind: "opaque", exitKind: null });

function combineExit(a: ExitKind, b: ExitKind): ExitKind {
  if (a === "throw" || b === "throw") {
    return "throw";
  }
  if (a === "return" || b === "return") {
    return "return";
  }
  return null;
}

function exitOfList(stmts: readonly S[]): ExitKind {
  return stmts.reduce<ExitKind>((acc, s) => combineExit(acc, s.exitKind), null);
}

function mkIf(
  condition: ConditionHandle<string>,
  thenBody: S[],
  elseBody: S[] | null,
): S {
  return {
    kind: "if",
    condition,
    thenBody,
    elseBody,
    exitKind: combineExit(
      exitOfList(thenBody),
      elseBody === null ? null : exitOfList(elseBody),
    ),
  };
}

function mkLoop(headerText: string, body: S[]): S {
  return {
    kind: "loop",
    condition: cond(headerText),
    body,
    exitKind: exitOfList(body),
  };
}

function mkTry(
  tryBody: S[],
  handlers: S[][],
  finallyBody: S[] | null,
  elseBody: S[] | null = null,
): Extract<S, { kind: "try" }> {
  return {
    kind: "try",
    tryBody,
    handlers,
    elseBody,
    finallyBody,
    exitKind: exitOfList([...tryBody, ...(elseBody ?? []), ...handlers.flat()]),
  };
}

function mkSwitch(groups: CaseGroup<string>[]): S {
  return {
    kind: "switch",
    groups,
    exitKind: groups.reduce<ExitKind>(
      (acc, g) => combineExit(acc, exitOfList(g.body)),
      null,
    ),
  };
}

function group(
  sourceText: string | null,
  hasTrailingBreak: boolean,
  body: S[],
): CaseGroup<string> {
  return {
    condition: sourceText === null ? null : { sourceText, expression: null },
    hasTrailingBreak,
    body,
  };
}

/** Three arms that run on and a default that throws, so the arms never fold. */
const threeWaySwitch = (): S =>
  mkSwitch([
    group("a", true, [opq()]),
    group("b", true, [opq()]),
    group("c", true, [opq()]),
    group(null, false, [thr()]),
  ]);

const sig = (infos: ConditionInfo<string>[]): string =>
  infos.map((c) => `${c.polarity}:${c.source}:${c.sourceText}`).join(" ∧ ") ||
  "<unconditional>";

const pathSigs = (paths: ConditionInfo<string>[][] | undefined): string[] =>
  (paths ?? []).map(sig).sort();

// ---------------------------------------------------------------------------

describe("enumerateStructuredPaths, if/else", () => {
  it("guard chain: guards accumulate as negated early returns", () => {
    const t0 = ret();
    const t1 = ret();
    const t2 = ret();
    const statements = [
      mkIf(cond("!a"), [t0], null),
      mkIf(cond("!b"), [t1], null),
      t2,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
      [t2, ["T2"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:explicit:!a",
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      "negative:earlyReturn:!a ∧ positive:explicit:!b",
    ]);
    expect(pathSigs(result.byTerminal.get("T2"))).toEqual([
      "negative:earlyReturn:!a ∧ negative:earlyReturn:!b",
    ]);
  });

  it("non-exit non-terminal ifs collapse: no path split", () => {
    const log = opq();
    const t0 = ret();
    const statements = [mkIf(cond("a"), [log], null), t0];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });

  it("rejoins every arm of a long else-if chain whose arms all run on", () => {
    const chain = ["a", "b", "c", "d", "e"].reduceRight<S[]>(
      (elseBody, test) => [mkIf(cond(test), [opq()], elseBody)],
      [opq()],
    );
    const t0 = ret();

    const result = enumerateStructuredPaths({
      statements: [...chain, t0],
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });

  it("keeps each arm of a test the caller names after the arms rejoin", () => {
    const status = { sourceText: "status == 200", expression: "status" };
    const statements = [
      mkIf(status, [opq()], [opq()]),
      mkIf({ sourceText: "a", expression: "a" }, [opq()], null),
      opq(),
    ];
    const t0 = ret();
    const keepsArms = (condition: string): boolean => condition === "status";

    const result = enumerateStructuredPaths({
      statements: [...statements, t0],
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
      keepsArms,
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "negative:explicit:status == 200",
      "positive:explicit:status == 200",
    ]);
  });

  it("gives the fallthrough the rejoined path and each kept arm, with or without an else", () => {
    const statements = [
      mkIf(
        { sourceText: "status == 404", expression: "status" },
        [opq()],
        null,
      ),
      opq(),
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map(),
      keepsArms: (condition: string) => condition === "status",
    });

    expect(pathSigs(result.fallthrough)).toEqual([
      "<unconditional>",
      "negative:explicit:status == 404",
      "positive:explicit:status == 404",
    ]);
  });

  it("nested guard: the fallthrough gets one branch per real path", () => {
    const t0 = ret(); // if (a) { if (b) { return } }
    const t1 = ret(); // return (after the outer if)
    const inner = mkIf(cond("b"), [t0], null);
    const outer = mkIf(cond("a"), [inner], null);
    const statements = [outer, t1];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:explicit:a ∧ positive:explicit:b",
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      "negative:earlyReturn:a",
      "positive:explicit:a ∧ negative:earlyReturn:b",
    ]);
  });

  it("else-exit: statements after the if are gated on the then branch", () => {
    const log = opq();
    const t0 = ret(); // else { return }
    const t1 = ret(); // return (after the if)
    const statements = [mkIf(cond("a"), [log], [t0]), t1];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      "positive:explicit:a",
    ]);
  });

  it("a negative condition enclosing the terminal (an else arm) stays explicit, not earlyReturn", () => {
    const log = opq(); // then arm holds something, so the if doesn't collapse
    const t0 = ret(); // else { return } - the terminal sits inside this if
    const statements = [mkIf(cond("a"), [log], [t0])];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "negative:explicit:a",
    ]);
  });

  it("dead code after an unconditional exit gets no entry", () => {
    const t0 = ret();
    const t1 = ret(); // unreachable
    const statements = [t0, t1];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
    expect(result.byTerminal.has("T1")).toBe(false);
  });

  it("fallthrough paths carry the guards they passed", () => {
    const t0 = ret();
    const log = opq();
    const statements = [mkIf(cond("!a"), [t0], null), log];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(result.fallthrough.map(sig)).toEqual(["negative:earlyReturn:!a"]);
  });

  it("a throw further down a multi-statement arm still wins the arm's exit kind", () => {
    // The then-arm's own exit kind comes from scanning every statement
    // in it, not only the first one: a throw anywhere in the arm wins
    // over a return anywhere else in it, which is what tells the
    // terminal after a passed guard that it arrived by an earlyThrow.
    const log = opq();
    const t0 = ret(); // after the if
    const statements = [mkIf(cond("a"), [log, thr()], null), t0];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "negative:earlyThrow:a",
    ]);
  });
});

describe("enumerateStructuredPaths, loops", () => {
  it("loop exits: in-loop terminals and the fallthrough both opacify", () => {
    const t0 = ret(); // for (...) { if (!q) { return } }
    const t1 = ret(); // return (after the loop)
    const guarded = mkIf(cond("!q"), [t0], null);
    const statements = [mkLoop("for (const key of keys)", [guarded]), t1];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    const inLoop = pathSigs(result.byTerminal.get("T0"));
    expect(inLoop).toHaveLength(1);
    expect(inLoop[0]).toContain("some iteration of:");
    expect(inLoop[0]).toContain("positive:explicit:!q");

    const afterLoop = pathSigs(result.byTerminal.get("T1"));
    expect(afterLoop).toHaveLength(1);
    expect(afterLoop[0]).toContain(
      "negative:earlyReturn:loop exited via return:",
    );
  });

  it("loops without exits add no conditions to the fallthrough", () => {
    const log = opq();
    const t0 = ret();
    const statements = [mkLoop("for (const key of keys)", [log]), t0];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });

  it("a loop break leaves the after-loop terminal clean", () => {
    const guarded = mkIf(cond('item === "stop"'), [brk()], null);
    const t0 = ret();
    const statements = [mkLoop("for (const item of items)", [guarded]), t0];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });
});

describe("enumerateStructuredPaths, try/catch/finally", () => {
  it("catch terminals carry the catch condition; rethrows too", () => {
    const t0 = thr(); // catch (err) { throw err }
    const statements = [mkTry([ret()], [[t0]], null)];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:catchBlock:catch",
    ]);
  });

  it("gives a catch the lines of its try, which tell two catches apart", () => {
    const first = thr();
    const second = thr();
    const statements = [
      { ...mkTry([opq()], [[first]], null), lines: { start: 2, end: 6 } },
      { ...mkTry([opq()], [[second]], null), lines: { start: 7, end: 11 } },
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [first, ["first"]],
      [second, ["second"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    const handlers = (terminal: string) =>
      (result.byTerminal.get(terminal) ?? []).map((path) =>
        path.map((condition) => condition.handlerOf),
      );
    expect(handlers("first")).toEqual([[{ start: 2, end: 6 }]]);
    expect(handlers("second")).toEqual([[{ start: 7, end: 11 }]]);
  });

  it("a catch that falls through splits the after-try terminal per route", () => {
    const log1 = opq();
    const log2 = opq();
    const t0 = ret();
    const statements = [mkTry([log1], [[log2]], null), t0];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "<unconditional>",
      "positive:catchBlock:catch",
    ]);
  });

  it("guards inside a catch compose with the catch condition", () => {
    const t0 = ret(); // if (isFatal(err)) { return 500 }
    const t1 = ret(); // return 502, a sibling after the if, no else
    const t2 = ret(); // return 200 (after the try)
    const guarded = mkIf(cond("isFatal(err)"), [t0], null);
    const statements = [mkTry([opq()], [[guarded, t1]], null), t2];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
      [t2, ["T2"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:catchBlock:catch ∧ positive:explicit:isFatal(err)",
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      "positive:catchBlock:catch ∧ negative:earlyReturn:isFatal(err)",
    ]);
    expect(pathSigs(result.byTerminal.get("T2"))).toEqual(["<unconditional>"]);
  });

  it("allows a pure-cleanup finally as a pass-through", () => {
    const t0 = ret();
    const statements = [mkTry([t0], [], [opq()])];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });

  it("degrades on a finally that exits", () => {
    const statements = [mkTry([ret()], [], [ret()])];
    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt: new Map() }),
    ).toThrow(UnmodeledFlow);
  });

  it("degrades on a finally holding a caller-given terminal", () => {
    const t0 = opq(); // not an exit, but the caller cares about it
    const statements = [mkTry([ret()], [], [t0])];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt }),
    ).toThrow(UnmodeledFlow);
  });

  it("reads a finally that ends every path as the statements after the try, when nothing before it ends", () => {
    const t0 = opq(); // ensure; redirect_to ...; end
    const guarded = mkIf(cond("follow?"), [opq()], null);
    const statements = [mkTry([opq()], [[opq()], [guarded]], [t0])];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "<unconditional>",
      "positive:catchBlock:catch",
      "positive:catchBlock:catch ∧ negative:explicit:follow?",
      "positive:catchBlock:catch ∧ positive:explicit:follow?",
    ]);
  });

  it("still degrades on a finally that ends every path after a handler that can leave", () => {
    const t0 = opq();
    const leaves = mkIf(cond("fatal?"), [thr()], null);
    const statements = [mkTry([opq()], [[leaves]], [t0])];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt }),
    ).toThrow(UnmodeledFlow);
  });

  it("still degrades on a finally that ends every path after a break out of the try", () => {
    const t0 = opq();
    const statements = [
      mkLoop("loop", [mkTry([mkIf(cond("done?"), [brk()], null)], [], [t0])]),
    ];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt }),
    ).toThrow(UnmodeledFlow);
  });

  it("follows a finally that jumps out of a block, when nothing before it ends", () => {
    const site = "loop";
    const jump: S = { kind: "exit", exit: "leave", exitKind: null, site };
    const rounds: S = {
      ...mkLoop("true", [mkTry([opq()], [[opq()]], [jump])]),
      isEndless: true,
    } as S;
    const statements: S[] = [
      { kind: "block", site, body: [rounds], exitKind: null },
    ];

    const { fallthrough } = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map(),
    });

    expect(pathSigs(fallthrough)).toEqual(["<unconditional>"]);
  });

  it("walks every handler, whether or not the one before it leaves", () => {
    const first = ret();
    const second = thr();
    const after = ret();
    const statements = [
      mkTry([opq()], [[first], [opq()], [second]], null),
      after,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [first, ["first"]],
      [second, ["second"]],
      [after, ["after"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("first"))).toEqual([
      "positive:catchBlock:catch",
    ]);
    expect(pathSigs(result.byTerminal.get("second"))).toEqual([
      "positive:catchBlock:catch",
    ]);
    expect(pathSigs(result.byTerminal.get("after"))).toEqual([
      "<unconditional>",
      "positive:catchBlock:catch",
    ]);
  });

  it("does not test in one handler what another one tests", () => {
    const first = ret();
    const second = ret();
    const statements = [
      mkTry([opq()], [[mkIf(cond("a"), [first], null)], [second]], null),
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [first, ["first"]],
      [second, ["second"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("first"))).toEqual([
      "positive:catchBlock:catch ∧ positive:explicit:a",
    ]);
    expect(pathSigs(result.byTerminal.get("second"))).toEqual([
      "positive:catchBlock:catch",
    ]);
  });

  it("leaves one path after a try whose handlers all run to their end", () => {
    const after = ret();
    const branching = (text: string) => [mkIf(cond(text), [opq()], null)];
    const tries = ["a", "b", "c", "d"].map((text) =>
      mkTry(
        [opq()],
        [[opq()], branching(`${text} first`), branching(`${text} second`)],
        null,
      ),
    );
    const statements = [...tries, opq(), after];
    const terminalsByStmt = new Map<S, string[]>([[after, ["after"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    // One path through each try's body and one through its handlers.
    expect(result.byTerminal.get("after")).toHaveLength(2 ** tries.length);
  });

  it("runs an else body after the try body, and not after a handler", () => {
    const tried = ret();
    const otherwise = ret();
    const after = ret();
    const statements = [
      mkTry([mkIf(cond("a"), [tried], null)], [[opq()]], null, [otherwise]),
      after,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [tried, ["tried"]],
      [otherwise, ["otherwise"]],
      [after, ["after"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("otherwise"))).toEqual([
      "negative:earlyReturn:a",
    ]);
    expect(pathSigs(result.byTerminal.get("after"))).toEqual([
      "positive:catchBlock:catch",
    ]);
  });

  it("passes what a try with only an else and a finally runs on to the next statement", () => {
    const after = ret();
    const statements = [mkTry([opq()], [], [opq()], [opq()]), after];
    const terminalsByStmt = new Map<S, string[]>([[after, ["after"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("after"))).toEqual([
      "<unconditional>",
    ]);
  });
});

describe("enumerateStructuredPaths, a throw into its handler", () => {
  /** A throw that the handlers at `handlers` of the try at `site` may catch. */
  const thrownInto = (site: string, handlers: number[], surely = true): S => ({
    kind: "exit",
    exit: "throw",
    exitKind: "throw",
    caughtIn: [{ site, handlers, surely }],
  });

  const tryAt = (site: string, tryBody: S[], handlers: S[][]): S => ({
    ...mkTry(tryBody, handlers, null),
    site,
  });

  /** Each path's signature, with the throws a handler caught on it and whether each was surely caught. */
  const caughtSigs = (
    paths: ConditionInfo<string>[][] | undefined,
    caughtThrows: readonly (readonly CaughtThrow<string>[])[] | undefined,
  ): string[] =>
    (paths ?? [])
      .map((path, at) => {
        const caught = (caughtThrows?.[at] ?? []).map(
          (one) =>
            `${one.thrown.join(",")}@${one.site}${one.surely ? "" : "?"}`,
        );
        return [sig(path), ...caught].join(" | ");
      })
      .sort();

  it("walks the handler from the throw, with the conditions the throw was under", () => {
    const thrown = thrownInto("s", [0]);
    const handled = ret();
    const statements = [
      tryAt("s", [mkIf(cond("!ok"), [thrown], null), ret()], [[handled]]),
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [thrown, ["thrown"]],
      [handled, ["handled"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(
      caughtSigs(
        result.byTerminal.get("handled"),
        result.caughtThrows.get("handled"),
      ),
    ).toEqual([
      "positive:catchBlock:catch",
      "positive:explicit:!ok | thrown@s",
    ]);
    // The throw keeps its own path, for the adapter to drop once it reads the handler.
    expect(pathSigs(result.byTerminal.get("thrown"))).toEqual([
      "positive:explicit:!ok",
    ]);
  });

  it("walks the handler once for each path that reaches the throw", () => {
    const thrown = thrownInto("s", [0]);
    const handled = ret();
    const statements = [
      tryAt(
        "s",
        [mkIf(cond("a"), [mkIf(cond("b"), [ret()], null)], null), thrown],
        [[handled]],
      ),
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [thrown, ["thrown"]],
      [handled, ["handled"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(
      caughtSigs(
        result.byTerminal.get("handled"),
        result.caughtThrows.get("handled"),
      ),
    ).toEqual([
      "negative:earlyReturn:a | thrown@s",
      "positive:catchBlock:catch",
      "positive:explicit:a ∧ negative:earlyReturn:b | thrown@s",
    ]);
  });

  it("walks both handlers for a throw one try may not catch and the try around it surely does", () => {
    const thrown: S = {
      kind: "exit",
      exit: "throw",
      exitKind: "throw",
      caughtIn: [
        { site: "inner", handlers: [0], surely: false },
        { site: "outer", handlers: [0], surely: true },
      ],
    };
    const innerHandled = ret();
    const outerHandled = ret();
    const statements = [
      tryAt(
        "outer",
        [tryAt("inner", [mkIf(cond("a"), [thrown], null)], [[innerHandled]])],
        [[outerHandled]],
      ),
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [thrown, ["thrown"]],
      [innerHandled, ["inner"]],
      [outerHandled, ["outer"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(
      caughtSigs(
        result.byTerminal.get("inner"),
        result.caughtThrows.get("inner"),
      ),
    ).toEqual([
      "positive:catchBlock:catch",
      "positive:explicit:a | thrown@inner?",
    ]);
    expect(
      caughtSigs(
        result.byTerminal.get("outer"),
        result.caughtThrows.get("outer"),
      ),
    ).toEqual([
      "positive:catchBlock:catch",
      "positive:explicit:a | thrown@outer",
    ]);
  });

  it("walks the handler from a throw in a loop that ends no path of its own", () => {
    const thrown = thrownInto("s", [0]);
    const handled = ret();
    const statements = [
      tryAt(
        "s",
        [mkLoop("a in as", [mkIf(cond("bad"), [thrown], null)]), ret()],
        [[handled]],
      ),
    ];
    const terminalsByStmt = new Map<S, string[]>([[handled, ["handled"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(
      caughtSigs(
        result.byTerminal.get("handled"),
        result.caughtThrows.get("handled"),
      ),
    ).toEqual([
      "positive:catchBlock:catch",
      "positive:explicit:some iteration of: a in as ∧ positive:explicit:bad | @s",
    ]);
  });

  it("keeps the caught throw on a path that runs on past the handler unmerged", () => {
    const thrown = thrownInto("s", [0]);
    const after = ret();
    const statements = [
      tryAt(
        "s",
        [mkIf(cond("a"), [thrown], null)],
        [[mkIf(cond("c"), [ret()], null)]],
      ),
      after,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [thrown, ["thrown"]],
      [after, ["after"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(
      caughtSigs(
        result.byTerminal.get("after"),
        result.caughtThrows.get("after"),
      ),
    ).toEqual([
      "negative:earlyThrow:a",
      "positive:catchBlock:catch ∧ negative:earlyReturn:c",
      "positive:explicit:a ∧ negative:earlyReturn:c | thrown@s",
    ]);
  });

  it("drops the caught throw from a path merged with one the throw skipped, and repeats no path", () => {
    const thrown = thrownInto("s", [0]);
    const statements = [
      tryAt("s", [mkIf(cond("a"), [thrown], null)], [[opq()]]),
    ];
    const terminalsByStmt = new Map<S, string[]>([[thrown, ["thrown"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(
      caughtSigs(result.fallthrough, result.fallthroughCaughtThrows),
    ).toEqual([
      "<unconditional>",
      "negative:earlyThrow:a",
      "positive:catchBlock:catch",
      "positive:explicit:a | thrown@s",
    ]);
  });
});

describe("leavesOnEveryPath", () => {
  it("is true only when every path ends before the statements do", () => {
    expect(leavesOnEveryPath([opq(), ret()])).toBe(true);
    expect(leavesOnEveryPath([mkIf(cond("a"), [ret()], [thr()])])).toBe(true);
    expect(leavesOnEveryPath([mkIf(cond("a"), [ret()], null)])).toBe(false);
    expect(leavesOnEveryPath([mkTry([ret()], [[opq()]], null)])).toBe(false);
    expect(leavesOnEveryPath([mkTry([ret()], [], [ret()])])).toBe(true);
    expect(leavesOnEveryPath([])).toBe(false);
  });

  it("is false for a body with too many paths", () => {
    const switches = Array.from({ length: 6 }, threeWaySwitch);
    expect(leavesOnEveryPath([...switches, ret()])).toBe(false);
  });

  it("passes on an error that is not a reason to degrade, as enumerateOrDegrade does", () => {
    const broken = { kind: "unknown", exitKind: null } as unknown as S;
    expect(() => leavesOnEveryPath([broken])).toThrow(TypeError);
    expect(() =>
      enumerateOrDegrade(
        { statements: [broken], terminalsByStmt: new Map() },
        [],
      ),
    ).toThrow(TypeError);
  });
});

describe("throwsOnEveryPath", () => {
  const quit = (): S => ({ kind: "exit", exit: "quit", exitKind: "return" });

  it.each<[string, S[]]>([
    ["a throw at the end", [opq(), thr()]],
    ["a throw on both sides of a test", [mkIf(cond("a"), [thr()], [thr()])]],
    [
      "a throw in each arm and the default",
      [mkSwitch([group("a", false, [thr()]), group(null, false, [thr()])])],
    ],
    ["a handler that throws again", [mkTry([opq(), thr()], [[thr()]], null)]],
    ["a cleanup that throws", [mkTry([ret()], [], [thr()])]],
  ])("is true for %s", (_what, statements) => {
    expect(throwsOnEveryPath(statements)).toBe(true);
  });

  it.each<[string, S[]]>([
    ["no statements", []],
    ["a return before the throw", [mkIf(cond("a"), [ret()], null), thr()]],
    ["a throw on one side", [mkIf(cond("a"), [thr()], null)]],
    ["a throw in a loop, which may not run", [mkLoop("rows", [thr()])]],
    ["arms without a default", [mkSwitch([group("a", false, [thr()])])]],
    ["a handler that goes on", [mkTry([thr()], [[opq()]], null)]],
    ["a cleanup that returns", [mkTry([thr()], [], [ret()])]],
    ["the end of the process", [quit()]],
    [
      "too many paths to follow",
      [...Array.from({ length: 6 }, threeWaySwitch), thr()],
    ],
  ])("is false for %s", (_what, statements) => {
    expect(throwsOnEveryPath(statements)).toBe(false);
  });
});

describe("enumerateStructuredPaths, switch", () => {
  it("case groups carry the group's own condition; negations accumulate after", () => {
    const t0 = ret();
    const t1 = ret();
    const t2 = ret();
    const statements = [
      mkSwitch([
        group('kind === "a"', false, [t0]),
        group('kind === "b" || kind === "c"', false, [t1]),
      ]),
      t2,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
      [t2, ["T2"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      'positive:explicit:kind === "a"',
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      'positive:explicit:kind === "b" || kind === "c"',
    ]);
    expect(pathSigs(result.byTerminal.get("T2"))).toEqual([
      'negative:earlyReturn:kind === "a" ∧ negative:earlyReturn:kind === "b" || kind === "c"',
    ]);
  });

  it("trailing-break bodies join after the switch", () => {
    const log = opq();
    const t0 = ret(); // default: return 400
    const t1 = ret(); // return 200 (after the switch)
    const statements = [
      mkSwitch([group('kind === "a"', true, [log]), group(null, false, [t0])]),
      t1,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [t0, ["T0"]],
      [t1, ["T1"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      'negative:explicit:kind === "a"',
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      'positive:explicit:kind === "a"',
    ]);
  });

  it("folds the arms back together when every arm runs on, as an else-if chain does", () => {
    const t0 = ret();
    const withDefault = mkSwitch([
      group('kind === "a"', true, [opq()]),
      group('kind === "b"', true, [opq()]),
      group(null, false, [opq()]),
    ]);
    const withoutDefault = mkSwitch([
      group('mode === "x"', true, [opq()]),
      group('mode === "y"', true, [opq()]),
    ]);

    const result = enumerateStructuredPaths({
      statements: [withDefault, withoutDefault, t0],
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });

  it("folds the arms after one that returns into the negation of the arms before them", () => {
    const t0 = ret();
    const statements = [
      mkSwitch([
        group('kind === "a"', true, [opq()]),
        group('kind === "b"', false, [ret()]),
        group('kind === "c"', true, [opq()]),
        group(null, false, [opq()]),
      ]),
      t0,
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      'negative:explicit:kind === "a" ∧ negative:earlyReturn:kind === "b"',
      'positive:explicit:kind === "a"',
    ]);
  });

  it("keeps the arms apart when no unmatched value reaches the next statement", () => {
    const t0 = ret();
    const statements = [
      mkSwitch([
        group('kind === "a"', true, [opq()]),
        group('kind === "b"', true, [opq()]),
        group(null, false, [thr()]),
      ]),
      t0,
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      'positive:explicit:kind === "a"',
      'positive:explicit:kind === "b"',
    ]);
  });

  it("keeps the arms apart when each runs on under a guard of its own", () => {
    const t0 = ret();
    const statements = [
      mkSwitch([
        group('kind === "a"', true, [mkIf(cond("x"), [ret()], null)]),
        group(null, false, [mkIf(cond("y"), [ret()], null)]),
      ]),
      t0,
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      'negative:earlyReturn:kind === "a" ∧ negative:earlyReturn:y',
      'positive:explicit:kind === "a" ∧ negative:earlyReturn:x',
    ]);
  });

  it("folds a switch on each path a test the caller keeps left open", () => {
    const t0 = ret();
    const statements = [
      mkIf(
        { sourceText: "status == 200", expression: "status" },
        [opq()],
        [opq()],
      ),
      mkSwitch([
        group('kind === "a"', true, [opq()]),
        group(null, false, [opq()]),
      ]),
      t0,
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
      keepsArms: (condition: string) => condition === "status",
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "negative:explicit:status == 200",
      "positive:explicit:status == 200",
    ]);
  });

  it("keeps the arms of a switch on a test the caller names", () => {
    const t0 = ret();
    const statements = [
      mkSwitch([
        {
          condition: { sourceText: "status === 200", expression: "status" },
          hasTrailingBreak: true,
          body: [opq()],
        },
        group(null, false, [opq()]),
      ]),
      t0,
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
      keepsArms: (condition: string) => condition === "status",
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "negative:explicit:status === 200",
      "positive:explicit:status === 200",
    ]);
  });

  it("gives a switch that ends the body the rejoined path beside each arm, as an if gets", () => {
    const statements = [
      mkSwitch([
        group('kind === "a"', true, [opq()]),
        group(null, false, [opq()]),
      ]),
    ];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map(),
    });

    expect(pathSigs(result.fallthrough)).toEqual([
      "<unconditional>",
      'negative:explicit:kind === "a"',
      'positive:explicit:kind === "a"',
    ]);
  });

  it("degrades on fallthrough into a non-empty clause", () => {
    const log = opq();
    const t0 = ret();
    const statements = [
      mkSwitch([
        group('kind === "a"', false, [log]),
        group('kind === "b"', false, [t0]),
      ]),
    ];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt }),
    ).toThrow(UnmodeledFlow);
  });

  it("degrades on a non-trailing break", () => {
    const guarded = mkIf(cond("x"), [brk()], null);
    const t0 = ret();
    const statements = [
      mkSwitch([group('kind === "a"', false, [guarded, t0])]),
    ];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt }),
    ).toThrow(UnmodeledFlow);
  });

  it("a break inside a nested loop belongs to that loop, not the switch clause", () => {
    // The nested loop's own break does not have to be the last thing in the
    // switch clause containing it. It never reaches the switch at all.
    const t0 = ret();
    const nestedLoop = mkLoop("for (const x of xs)", [brk()]);
    const statements = [
      mkSwitch([group('kind === "a"', false, [nestedLoop, t0])]),
    ];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      'positive:explicit:kind === "a"',
    ]);
  });

  it("degrades on a break sitting in a group's own body, even when hasTrailingBreak says false", () => {
    // A lowering that reports hasTrailingBreak: false must still put a
    // break it finds into the group's own body for the engine to see,
    // not drop it (a block-wrapped `case "a": { const tag = f(); break; }`
    // unwraps this way: the break was never the clause's own top-level
    // last statement, so hasTrailingBreak is false, but it still ends up
    // as the last node of `body`). The engine's own stray-break scan is
    // what has to catch this, whatever a lowering hands it.
    const statements = [
      mkSwitch([group('kind === "a"', false, [opq(), brk()])]),
    ];

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt: new Map() }),
    ).toThrow(UnmodeledFlow);
  });

  it("degrades the same way whether the group is last or has a group after it", () => {
    const withFollowingGroup = [
      mkSwitch([
        group('kind === "a"', false, [opq(), brk()]),
        group(null, false, [ret()]),
      ]),
    ];
    const withoutFollowingGroup = [
      mkSwitch([group('kind === "a"', false, [opq(), brk()])]),
    ];

    let lastReason: string | null = null;
    let onlyReason: string | null = null;
    try {
      enumerateStructuredPaths({
        statements: withFollowingGroup,
        terminalsByStmt: new Map(),
      });
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    }
    try {
      enumerateStructuredPaths({
        statements: withoutFollowingGroup,
        terminalsByStmt: new Map(),
      });
    } catch (err) {
      onlyReason = err instanceof Error ? err.message : String(err);
    }

    expect(lastReason).toBe("non-trailing break in switch clause");
    expect(onlyReason).toBe("non-trailing break in switch clause");
  });
});

describe("enumerateStructuredPaths, path budget", () => {
  it("stays at one path across a run of branches that all rejoin", () => {
    // Nine ifs in a row, both arms of each containing a terminal that does
    // not exit. Reaching what follows did not depend on any of them, so the
    // nine merge away instead of doubling the frontier to 2^9.
    const last = opq();
    let statements: S[] = [last];
    for (let i = 0; i < 9; i++) {
      statements = [mkIf(cond(`a${i}`), [opq()], [opq()]), ...statements];
    }
    const terminalsByStmt = new Map<S, string[]>();
    let id = 0;
    const registerLeaves = (nodes: readonly S[]): void => {
      for (const node of nodes) {
        if (node.kind === "if") {
          registerLeaves(node.thenBody);
          if (node.elseBody !== null) {
            registerLeaves(node.elseBody);
          }
        } else if (node.kind === "opaque") {
          terminalsByStmt.set(node, [`T${id++}`]);
        }
      }
    };
    registerLeaves(statements);
    terminalsByStmt.set(last, ["LAST"]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    // Each arm's own terminal still records the condition that reached it.
    // The loop above prepends, so the outermost branch is a8.
    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:explicit:a8",
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      "negative:explicit:a8",
    ]);
    expect(pathSigs(result.byTerminal.get("LAST"))).toEqual([
      "<unconditional>",
    ]);
  });

  it("keeps both ways to a terminal when they do not cancel out", () => {
    // `if a: return` then `if b: return`, so the second return is reached
    // one way only and the tail keeps both guards.
    const first = ret();
    const second = ret();
    const tail = opq();
    const statements = [
      mkIf(cond("a"), [first], null),
      mkIf(cond("b"), [second], null),
      tail,
    ];
    const terminalsByStmt = new Map<S, string[]>([
      [first, ["T0"]],
      [second, ["T1"]],
      [tail, ["T2"]],
    ]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T1"))).toEqual([
      "negative:earlyReturn:a ∧ positive:explicit:b",
    ]);
    expect(pathSigs(result.byTerminal.get("T2"))).toEqual([
      "negative:earlyReturn:a ∧ negative:earlyReturn:b",
    ]);
  });

  it("degrades when branching alone crosses the cap, with no terminal in sight", () => {
    // Six switches of three arms each reach 3^6 = 729 paths, so the budget
    // check inside `enumerate` catches it, not the one in recordTerminal.
    const statements: S[] = Array.from({ length: 6 }, threeWaySwitch);

    expect(() =>
      enumerateStructuredPaths({ statements, terminalsByStmt: new Map() }),
    ).toThrow(PathBudgetExceeded);
  });

  it("degrades a returned chain of callbacks before it multiplies past the cap", () => {
    // `return rows.attr(...).attr(...)` with forty callbacks, each choosing
    // between two returns. The return ends every path, so no frontier ever
    // grows, and the chain alone would open 2^40 paths.
    const chooser = (i: number): S[] => [
      mkIf(cond(`d.kind${i}`), [ret()], null),
      ret(),
    ];
    const chain: S = {
      ...ret(),
      callbacks: Array.from({ length: 40 }, (_, i) => chooser(i)),
    };

    expect(() =>
      enumerateStructuredPaths({
        statements: [chain],
        terminalsByStmt: new Map(),
      }),
    ).toThrow(PathBudgetExceeded);
  });
});

describe("enumerateStructuredPaths, opaque pass-through", () => {
  it("records a terminal that sits directly at the top level", () => {
    const marker = opq();
    const statements = [marker];
    const terminalsByStmt = new Map<S, string[]>([[marker, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
    expect(result.fallthrough.map(sig)).toEqual(["<unconditional>"]);
  });

  it("threads the condition's expression handle through unchanged", () => {
    const withExpr: ConditionHandle<string> = {
      sourceText: "a",
      expression: "expr-handle",
    };
    const t0 = ret();
    const statements = [mkIf(withExpr, [t0], null)];
    const terminalsByStmt = new Map<S, string[]>([[t0, ["T0"]]]);

    const result = enumerateStructuredPaths({ statements, terminalsByStmt });

    const [[info]] = result.byTerminal.get("T0") ?? [];
    expect(info?.expression).toBe("expr-handle");
  });
});

describe("enumerateOrDegrade", () => {
  it("gives every terminal one unreadable condition when the budget runs out", () => {
    const statements: S[] = Array.from({ length: 6 }, threeWaySwitch);
    const terminalsByStmt = new Map<S, string[]>();

    const result = enumerateOrDegrade({ statements, terminalsByStmt }, [
      "T0",
      "T1",
    ]);

    expect(result.degraded).toBe("path budget exceeded, more than 256 paths");
    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:explicit:unmodeled control flow (path budget exceeded, more than 256 paths)",
    ]);
    expect(pathSigs(result.byTerminal.get("T1"))).toHaveLength(1);
  });

  it("says what the lowering declined when it declined one", () => {
    const statements: S[] = [
      mkSwitch([
        group("a", false, [opq(), brk()]),
        group(null, false, [opq()]),
      ]),
    ];

    const result = enumerateOrDegrade(
      { statements, terminalsByStmt: new Map<S, string[]>() },
      ["T0"],
    );

    expect(result.degraded).toContain("break");
    expect(pathSigs(result.byTerminal.get("T0"))[0]).toContain(
      "unmodeled control flow",
    );
  });

  it("says nothing was degraded when the whole body was read", () => {
    const only = opq();
    const result = enumerateOrDegrade(
      { statements: [only], terminalsByStmt: new Map([[only, ["T0"]]]) },
      ["T0"],
    );

    expect(result.degraded).toBeNull();
    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
  });
});

describe("enumerateStructuredPaths, callbacks a statement runs", () => {
  const withCallbacks = (stmt: S, ...bodies: S[][]): S => ({
    ...stmt,
    callbacks: bodies,
  });

  it("walks a callback body on the path its statement is on", () => {
    const statements: S[] = [
      withCallbacks(opq(), [mkIf(cond("res.ok"), [opq()], [opq()])]),
    ];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>(),
    });
    expect(pathSigs(result.fallthrough)).toEqual([
      "<unconditional>",
      "negative:explicit:res.ok",
      "positive:explicit:res.ok",
    ]);
  });

  it("records a terminal inside a callback with the conditions on it", () => {
    const inner = ret();
    const statements: S[] = [
      withCallbacks(opq(), [mkIf(cond("res.ok"), [inner], null)]),
    ];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map([[inner, ["T0"]]]),
    });
    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "positive:explicit:res.ok",
    ]);
  });

  it("gives the statement's own terminal one entry per path the callback took", () => {
    const stmt = withCallbacks(ret(), [mkIf(cond("res.ok"), [opq()], [opq()])]);
    const result = enumerateStructuredPaths({
      statements: [stmt],
      terminalsByStmt: new Map([[stmt, ["T0"]]]),
    });
    expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
      "<unconditional>",
      "negative:explicit:res.ok",
      "positive:explicit:res.ok",
    ]);
  });

  describe("a function that the statement only stores", () => {
    const [inA, notInA] = [opq(), opq()];
    const statements: S[] = [
      { ...opq(), stored: [[mkIf(cond("a"), [inA], [notInA])]] },
    ];

    it("says nothing about the function around it", () => {
      const result = enumerateStructuredPaths({
        statements,
        terminalsByStmt: new Map([[inA, ["T0"]]]),
      });
      expect(result.fallthrough).toEqual([[]]);
      expect(pathSigs(result.byTerminal.get("T0"))).toEqual([
        "positive:explicit:a",
      ]);
    });

    it("splits the paths when one of its arms passes a mark", () => {
      const result = enumerateStructuredPaths({
        statements,
        terminalsByStmt: new Map(),
        marksByStmt: new Map([[inA, ["M"]]]),
      });
      expect(result.fallthrough.map((path) => sig(path))).toEqual([
        "positive:explicit:a",
        "negative:explicit:a",
      ]);
      expect(result.fallthroughMarks).toEqual([["M"], []]);
    });
  });

  it("doesn't split the statement's own terminal on a function it gives back", () => {
    const [outer, first, second, last] = [ret(), ret(), ret(), ret()];
    const later = [
      mkIf(cond("a"), [first], null),
      mkIf(cond("b"), [second], null),
      last,
    ];
    const result = enumerateStructuredPaths({
      statements: [{ ...outer, later: [later] }],
      terminalsByStmt: new Map([[last, ["inner"]]]),
    });
    expect(pathSigs(result.byTerminal.get("inner"))).toEqual([
      "negative:earlyReturn:a ∧ negative:earlyReturn:b",
    ]);
    expect(result.fallthrough).toEqual([]);
  });

  it("reads a function around one that it gives back and that has too many paths", () => {
    const inner = ret();
    const later = [...Array.from({ length: 6 }, threeWaySwitch), inner];
    const outer: S = { ...ret(), later: [later] };
    const result = enumerateStructuredPaths({
      statements: [mkIf(cond("a"), [ret()], null), outer],
      terminalsByStmt: new Map([
        [inner, ["inner"]],
        [outer, ["outer"]],
      ]),
    });
    expect(pathSigs(result.byTerminal.get("outer"))).toEqual([
      "negative:earlyReturn:a",
    ]);
    const reason = "path budget exceeded, more than 256 paths";
    expect(result.unread).toEqual(new Map([["inner", reason]]));
    expect(pathSigs(result.byTerminal.get("inner"))).toEqual([
      `positive:explicit:unmodeled control flow (${reason})`,
    ]);
  });

  it("lets the enclosing flow continue past a return written in a callback", () => {
    const statements: S[] = [
      withCallbacks(opq(), [mkIf(cond("res.ok"), [ret()], null), opq()]),
      opq(),
    ];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>(),
    });
    // The statement after the callback is reached whether or not the
    // guard fired, so the two paths through the callback rejoin.
    expect(pathSigs(result.fallthrough)).toEqual(["<unconditional>"]);
  });

  it("keeps a throw inside a callback out of the unit's exits", () => {
    const statements: S[] = [
      withCallbacks(opq(), [mkIf(cond("res.ok"), [thr()], null)]),
    ];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>(),
    });
    // The guarded path survives: the throw rejected the promise rather
    // than ending the unit, so the body still runs off its end there.
    expect(pathSigs(result.fallthrough)).toEqual([
      "<unconditional>",
      "negative:earlyThrow:res.ok",
      "positive:explicit:res.ok",
    ]);
  });

  it("walks each callback on a statement that passes several", () => {
    const statements: S[] = [
      withCallbacks(
        opq(),
        [mkIf(cond("a"), [opq()], [opq()])],
        [mkIf(cond("b"), [opq()], [opq()])],
      ),
    ];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>(),
    });
    expect(pathSigs(result.fallthrough)).toContain(
      "positive:explicit:a ∧ positive:explicit:b",
    );
  });

  it("leaves a lowering that declares no callbacks exactly as it was", () => {
    const statements: S[] = [mkIf(cond("a"), [opq()], [opq()]), opq()];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>(),
    });
    expect(pathSigs(result.fallthrough)).toEqual(["<unconditional>"]);
  });
});

describe("placeTerminals", () => {
  const at = (start: number, end: number) => ({ start, end });

  it("gives a terminal the outermost loop it is written in", () => {
    const raise = thr();
    const inner = { ...mkLoop("b in bs", [raise, opq()]), lines: at(3, 5) };
    const outer = { ...mkLoop("a in as", [opq(), inner]), lines: at(2, 7) };
    const terminalsByStmt = new Map<S, string[]>([[raise, ["T"]]]);

    const placement = placeTerminals({
      statements: [outer, ret()],
      terminalsByStmt,
    });

    expect(placement.get("T")).toEqual({ loopAround: at(2, 7) });
  });

  it("says where the try starts for a terminal in its cleanup body", () => {
    const cleanup = opq();
    const early = ret();
    const tried = { ...mkTry([early], [], [cleanup]), lines: at(4, 9) };
    const terminalsByStmt = new Map<S, string[]>([
      [cleanup, ["cleanup"]],
      [early, ["early"]],
    ]);

    const placement = placeTerminals({ statements: [tried], terminalsByStmt });

    expect(placement.get("cleanup")).toEqual({ cleansUpFrom: 4 });
    expect(placement.get("early")).toEqual({ triedIn: [at(4, 9)] });
  });

  it("lists each try whose body a terminal is in, innermost first", () => {
    const deep = opq();
    const handled = opq();
    const inner = { ...mkTry([deep], [[handled]], null), lines: at(5, 8) };
    const outer = { ...mkTry([inner], [[opq()]], null), lines: at(4, 12) };
    const terminalsByStmt = new Map<S, string[]>([
      [deep, ["deep"]],
      [handled, ["handled"]],
    ]);

    const placement = placeTerminals({ statements: [outer], terminalsByStmt });

    expect(placement.get("deep")).toEqual({ triedIn: [at(5, 8), at(4, 12)] });
    expect(placement.get("handled")).toEqual({ triedIn: [at(4, 12)] });
  });

  it("lists the other clauses of each try a terminal is in", () => {
    const [tried, first, second, otherwise] = [opq(), ret(), ret(), ret()];
    const inner = {
      ...mkTry([opq()], [[first], [opq()]], null),
      clauseLines: [at(6, 7), at(8, 9)],
    };
    const outer = {
      ...mkTry([tried], [[inner], [second]], null, [otherwise]),
      clauseLines: [at(4, 9), at(10, 11), at(12, 13)],
    };
    const terminalsByStmt = new Map<S, string[]>([
      [tried, ["tried"]],
      [first, ["first"]],
      [second, ["second"]],
      [otherwise, ["otherwise"]],
    ]);

    const placement = placeTerminals({ statements: [outer], terminalsByStmt });

    expect(placement.has("tried")).toBe(false);
    expect(placement.get("first")).toEqual({
      otherClauses: [at(8, 9), at(10, 11), at(12, 13)],
    });
    expect(placement.get("second")).toEqual({
      otherClauses: [at(4, 9), at(12, 13)],
    });
    expect(placement.get("otherwise")).toEqual({
      otherClauses: [at(4, 9), at(10, 11)],
    });
  });

  it("comes back with the paths, and still when the engine gives up", () => {
    const raise = thr();
    const loop = { ...mkLoop("a in as", [raise]), lines: at(1, 3) };
    const declined = mkSwitch([
      group("a", false, [opq(), brk()]),
      group(null, false, [opq()]),
    ]);
    const terminalsByStmt = new Map<S, string[]>([[raise, ["T"]]]);

    const read = enumerateStructuredPaths({
      statements: [loop],
      terminalsByStmt,
    });
    const degraded = enumerateOrDegrade(
      { statements: [declined, loop], terminalsByStmt },
      ["T"],
    );

    expect(read.placement.get("T")).toEqual({ loopAround: at(1, 3) });
    expect(degraded.degraded).not.toBeNull();
    expect(degraded.placement.get("T")).toEqual({ loopAround: at(1, 3) });
  });
});

describe("enumerateStructuredPaths, marks a path passes", () => {
  it("keeps the arm that passed a mark apart from the arm that didn't, and says which marks each path passed", () => {
    const write = opq();
    const t0 = ret();
    const statements = [mkIf(cond("x"), [write], null), t0];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
      marksByStmt: new Map<S, string[]>([[write, ["M"]]]),
    });

    const paths = result.byTerminal.get("T0") ?? [];
    const marks = result.marks.get("T0") ?? [];
    expect(
      paths.map((path, at) => `${sig(path)} | ${(marks[at] ?? []).join(",")}`),
    ).toEqual(["positive:explicit:x | M", "negative:explicit:x | "]);
  });

  it("merges paths that passed the same marks", () => {
    const write = opq();
    const t0 = ret();
    const statements = [write, mkIf(cond("x"), [opq()], null), t0];

    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
      marksByStmt: new Map<S, string[]>([[write, ["M"]]]),
    });

    expect(pathSigs(result.byTerminal.get("T0"))).toEqual(["<unconditional>"]);
    expect(result.marks.get("T0")).toEqual([["M"]]);
  });

  it("records the marks on a path off the end, in the order it passed them", () => {
    const first = opq();
    const second = opq();

    const result = enumerateStructuredPaths({
      statements: [first, second],
      terminalsByStmt: new Map<S, string[]>(),
      marksByStmt: new Map<S, string[]>([
        [first, ["M1"]],
        [second, ["M2"]],
      ]),
    });

    expect(result.fallthrough.map(sig)).toEqual(["<unconditional>"]);
    expect(result.fallthroughMarks).toEqual([["M1", "M2"]]);
  });

  it("gives every path no marks when the body degrades", () => {
    const write = opq();
    const t0 = ret();
    const declined = mkSwitch([
      group("a", false, [opq(), brk()]),
      group(null, false, [opq()]),
    ]);

    const degraded = enumerateOrDegrade(
      {
        statements: [declined, write, t0],
        terminalsByStmt: new Map<S, string[]>([[t0, ["T0"]]]),
        marksByStmt: new Map<S, string[]>([[write, ["M"]]]),
      },
      ["T0"],
    );

    expect(degraded.degraded).not.toBeNull();
    expect(degraded.marks.get("T0")).toEqual([[]]);
    expect(degraded.fallthroughMarks).toEqual([[]]);
  });
});

describe("enumerateStructuredPaths, blocks that a path jumps out of", () => {
  const block = (site: string, ...body: S[]): S => ({
    kind: "block",
    site,
    body,
    exitKind: exitOfList(body),
  });
  const leave = (site?: string): S => ({
    kind: "exit",
    exit: "leave",
    ...(site === undefined ? {} : { site }),
    exitKind: null,
  });

  /** The paths to each of these statements, in the order given. */
  const pathsTo = (
    statements: S[],
    ...terminals: S[]
  ): (readonly string[])[] => {
    const { byTerminal } = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map(
        terminals.map((stmt, at) => [stmt, [`T${at}`]] as const),
      ),
    });
    return terminals.map((_, at) => pathSigs(byTerminal.get(`T${at}`)));
  };

  it("goes on after the block, and skips the rest of it", () => {
    const [skipped, after] = [opq(), ret()];
    const body = block("A", mkIf(cond("a"), [leave("A")], null), skipped);
    expect(pathsTo([body, after], skipped, after)).toEqual([
      ["negative:explicit:a"],
      ["<unconditional>"],
    ]);
  });

  it("gets past a block that returns only by jumping out of it", () => {
    const [inside, after] = [ret(), ret()];
    const body = block("A", mkIf(cond("a"), [leave("A")], null), inside);
    expect(pathsTo([body, after], inside, after)).toEqual([
      ["negative:explicit:a"],
      ["positive:explicit:a"],
    ]);
  });

  it("jumps out of the block it refers to, past the ones inside it", () => {
    const [rest, after] = [opq(), ret()];
    const inner = block(
      "B",
      mkIf(cond("a"), [leave("A")], [mkIf(cond("b"), [leave("B")], [ret()])]),
    );
    expect(pathsTo([block("A", inner, rest), after], rest, after)).toEqual([
      ["negative:explicit:a ∧ positive:explicit:b"],
      ["negative:explicit:a ∧ positive:explicit:b", "positive:explicit:a"],
    ]);
  });

  it("skips what runs once a loop is through when the loop breaks out", () => {
    const search = mkLoop("x of xs", [mkIf(cond("found"), [leave("A")], null)]);
    const [missing, after] = [thr(), ret()];
    expect(
      pathsTo([block("A", search, missing), after], missing, after),
    ).toEqual([
      ["negative:explicit:loop exited via break: x of xs"],
      [
        "positive:explicit:some iteration of: x of xs ∧ positive:explicit:found",
      ],
    ]);
  });

  it("goes on as one path when a loop breaks out and nothing ends the unit", () => {
    const search = mkLoop("x of xs", [mkIf(cond("found"), [leave("A")], null)]);
    const [missing, after] = [opq(), ret()];
    expect(
      pathsTo([block("A", search, missing), after], missing, after),
    ).toEqual([
      ["negative:explicit:loop exited via break: x of xs"],
      ["<unconditional>"],
    ]);
  });

  it("keeps the mark that only one way past the loop has", () => {
    const search = mkLoop("x of xs", [mkIf(cond("found"), [leave("A")], null)]);
    const [status, after] = [opq(), ret()];
    const { marks } = enumerateStructuredPaths({
      statements: [block("A", search, status), after],
      terminalsByStmt: new Map([[after, ["T0"]]]),
      marksByStmt: new Map([[status, ["404"]]]),
    });
    expect(marks.get("T0")).toEqual([["404"], []]);
  });

  it("ends the path at a jump that only ends a round", () => {
    const [send, after] = [opq(), ret()];
    const rounds = mkLoop("x of xs", [mkIf(cond("a"), [leave()], null), send]);
    expect(pathsTo([rounds, after], send, after)).toEqual([
      ["positive:explicit:some iteration of: x of xs ∧ negative:explicit:a"],
      ["<unconditional>"],
    ]);
  });

  it("takes a jump out of a callback to the end of the block around the call", () => {
    const [rest, after] = [opq(), ret()];
    const call: S = {
      ...opq(),
      callbacks: [[mkIf(cond("a"), [leave("A")], [ret()])]],
    };
    expect(pathsTo([block("A", call, rest), after], rest, after)).toEqual([
      ["negative:explicit:a"],
      ["<unconditional>"],
    ]);
  });

  it("jumps out of a case in the middle of it", () => {
    const [rest, after] = [opq(), ret()];
    const cases = mkSwitch([
      group("k === 1", true, [mkIf(cond("a"), [leave("A")], null), rest]),
      group(null, false, [opq()]),
    ]);
    expect(pathsTo([block("A", cases), after], rest, after)).toEqual([
      ["positive:explicit:k === 1 ∧ negative:explicit:a"],
      ["<unconditional>"],
    ]);
  });

  it("walks a cleanup that ends the unit after a block that stays in the try", () => {
    const cleanup = ret();
    const guarded = (site: string): S =>
      block(
        "A",
        mkTry(
          [block("B", mkIf(cond("a"), [leave(site)], null), opq())],
          [],
          [cleanup],
        ),
      );
    expect(pathsTo([guarded("B")], cleanup)).toEqual([
      ["negative:explicit:a", "positive:explicit:a"],
    ]);
    expect(() => pathsTo([guarded("A")], cleanup)).toThrow(UnmodeledFlow);
  });

  it("goes on after a block in a loop that something else in the loop ends", () => {
    const [send, after] = [opq(), ret()];
    const rounds = mkLoop("x of xs", [
      block("A", mkIf(cond("a"), [leave("A")], [ret()])),
      send,
    ]);
    expect(pathsTo([rounds, after], send, after)).toEqual([
      ["positive:explicit:some iteration of: x of xs ∧ positive:explicit:a"],
      ["negative:earlyReturn:loop exited via return: x of xs"],
    ]);
  });

  /** A `while True`. */
  const endless = (...body: S[]): S => ({
    kind: "loop",
    condition: cond("forever"),
    body,
    exitKind: exitOfList(body),
    isEndless: true,
  });

  it("gets past an endless loop only by jumping out of it", () => {
    const [early, after] = [ret(), ret()];
    const rounds = endless(
      mkIf(cond("a"), [early], null),
      mkIf(cond("b"), [leave("A")], null),
    );
    expect(pathsTo([rounds, after], after)).toEqual([[]]);
    expect(pathsTo([block("A", rounds), after], after)).toEqual([
      ["negative:earlyReturn:loop exited via return: forever"],
    ]);
  });

  it("keeps the marks of a jump out of an endless loop, and not its tests", () => {
    const [first, second, after] = [opq(), opq(), ret()];
    const rounds = endless(
      mkIf(cond("a"), [second, leave("A")], null),
      mkIf(cond("b"), [leave("A")], null),
    );
    const { byTerminal, marks } = enumerateStructuredPaths<string, string>({
      statements: [first, block("A", rounds), after],
      terminalsByStmt: new Map([[after, ["T"]]]),
      marksByStmt: new Map([
        [first, ["1st"]],
        [second, ["2nd"]],
      ]),
    });
    expect(pathSigs(byTerminal.get("T"))).toEqual([
      "<unconditional>",
      "<unconditional>",
    ]);
    expect(marks.get("T")).toEqual([["1st", "2nd"], ["1st"]]);
  });

  it("runs the cleanup around a loop that a path jumps out of", () => {
    const [cleanup, after] = [opq(), ret()];
    const rounds = endless(mkIf(cond("a"), [leave("A")], null), opq());
    const { byTerminal } = enumerateStructuredPaths<string, string>({
      statements: [block("A", mkTry([rounds], [], [cleanup])), after],
      terminalsByStmt: new Map([
        [cleanup, ["cleanup"]],
        [after, ["after"]],
      ]),
      isResult: (one) => one === "after",
    });
    expect(pathSigs(byTerminal.get("cleanup"))).toEqual(["<unconditional>"]);
    expect(pathSigs(byTerminal.get("after"))).toEqual(["<unconditional>"]);
  });

  /** The paths at the end of the unit, with the lines each one skips. */
  const endOf = (statements: S[]) => {
    const { fallthrough, fallthroughEnds, fallthroughCaughtThrows } =
      enumerateStructuredPaths<string, string>({
        statements,
        terminalsByStmt: new Map(),
      });
    return {
      paths: fallthrough.map((path) => pathSigs([path]).join()),
      ends: fallthroughEnds,
      skipped: fallthroughCaughtThrows.map((all) =>
        all.map(({ skipped }) => skipped),
      ),
    };
  };

  it.each([
    ["that nothing leaves", [], "<unconditional>", "loop"],
    [
      "that a throw can end",
      [mkIf(cond("a"), [thr()], null)],
      "negative:earlyThrow:loop exited via throw: forever",
      "loopWithExits",
    ],
  ])("ends a path in an endless loop %s", (_, body, path, end) => {
    const after = ret();
    const rounds = { ...endless(...body, opq()), lines: { start: 2, end: 5 } };
    expect(pathsTo([rounds, after], after)).toEqual([[]]);
    expect(endOf([rounds, after])).toEqual({
      paths: [path],
      ends: [end],
      skipped: [[{ start: 6, end: Number.POSITIVE_INFINITY }]],
    });
    expect(leavesOnEveryPath([rounds])).toBe(true);
  });

  it("gives a branch around an endless loop two ends", () => {
    const either = mkIf(cond("a"), [endless(opq())], null);
    expect(endOf([either, opq()])).toEqual({
      paths: ["negative:explicit:a", "positive:explicit:a"],
      ends: ["endOfBody", "loop"],
      skipped: [[], []],
    });
    expect(leavesOnEveryPath([either])).toBe(false);
  });

  it("gives a response at the end, and in a loop that nothing leaves", () => {
    const responding = (rounds: S) =>
      pathsThatRespond(
        enumerateStructuredPaths<string, string>({
          statements: [mkIf(cond("a"), [rounds], null)],
          terminalsByStmt: new Map(),
        }),
      );
    const worker = responding(endless(opq()));
    expect(pathSigs(worker.fallthrough)).toEqual([
      "negative:explicit:a",
      "positive:explicit:a",
    ]);
    const throwing = mkIf(cond("b"), [thr()], null);
    expect(responding(endless(throwing, opq()))).toEqual({
      fallthrough: [[expect.objectContaining({ sourceText: "a" })]],
      fallthroughEnds: ["endOfBody"],
      fallthroughMarks: [[]],
      fallthroughCaughtThrows: [[]],
    });
  });

  it("runs no cleanup and no handler for a path that stays in the loop", () => {
    const [send, after] = [opq(), ret()];
    const statements = [mkTry([endless(opq())], [[opq()]], [opq()]), send];
    expect(pathsTo([...statements, after], send, after)).toEqual([
      ["positive:catchBlock:catch"],
      ["positive:catchBlock:catch"],
    ]);
    expect(endOf(statements)).toEqual({
      paths: ["positive:catchBlock:catch", "<unconditional>"],
      ends: ["endOfBody", "loop"],
      skipped: [[], []],
    });
  });

  it("goes on after a callback with an endless loop in it", () => {
    const after = ret();
    const start: S = {
      ...opq(),
      callbacks: [[endless(mkIf(cond("a"), [thr()], null), opq())]],
    };
    expect(pathsTo([start, after], after)).toEqual([
      ["negative:earlyThrow:loop exited via throw: forever"],
    ]);
    expect(endOf([start]).ends).toEqual(["endOfBody"]);
  });

  it("leaves an endless loop in another loop to the path of that one", () => {
    const inner = endless(mkIf(cond("a"), [thr()], null));
    expect(endOf([endless(inner)])).toMatchObject({
      paths: ["negative:earlyThrow:loop exited via throw: forever"],
      ends: ["loopWithExits"],
    });
    expect(endOf([mkLoop("x of xs", [inner])])).toMatchObject({
      paths: ["negative:earlyThrow:loop exited via throw: x of xs"],
      ends: ["endOfBody"],
    });
  });
});

describe("enumerateStructuredPaths, a cleanup on the way out", () => {
  /** The paths to each terminal by its name. All of them are what the function gives back. */
  const resultsOf = (
    statements: S[],
    terminals: Record<string, S>,
  ): Record<string, readonly string[]> => {
    const { byTerminal } = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map(
        Object.entries(terminals).map(
          ([name, stmt]) => [stmt, [name]] as const,
        ),
      ),
      isResult: () => true,
    });
    return Object.fromEntries(
      [...byTerminal].map(([name, paths]) => [name, pathSigs(paths)]),
    );
  };
  const quit = (): S => ({ kind: "exit", exit: "quit", exitKind: "return" });

  it("loses what an earlier return gives back when the cleanup returns too", () => {
    const [early, last] = [ret(), ret()];
    const tried = mkTry(
      [mkIf(cond("a"), [early], null), opq()],
      [[thr()]],
      [last],
    );
    expect(resultsOf([tried], { early, last })).toEqual({
      last: ["<unconditional>", "positive:catchBlock:catch"],
    });
  });

  it("keeps it on the paths that get to the end of the cleanup", () => {
    const [early, last, after] = [ret(), ret(), ret()];
    const tried = mkTry(
      [mkIf(cond("a"), [early], null)],
      [],
      [mkIf(cond("b"), [last], null)],
    );
    expect(resultsOf([tried, after], { early, last, after })).toEqual({
      early: ["positive:explicit:a ∧ negative:earlyReturn:b"],
      last: [
        "negative:earlyReturn:a ∧ positive:explicit:b",
        "positive:explicit:a ∧ positive:explicit:b",
      ],
      after: ["negative:earlyReturn:a ∧ negative:earlyReturn:b"],
    });
  });

  it("keeps a response that was sent before the cleanup returned", () => {
    const [early, last] = [ret(), ret()];
    const { byTerminal } = enumerateStructuredPaths({
      statements: [mkTry([early], [], [last])],
      terminalsByStmt: new Map([
        [early, ["early"]],
        [last, ["last"]],
      ]),
      isResult: () => false,
    });
    expect([...byTerminal.keys()]).toEqual(["early", "last"]);
  });

  it("gives a path that sent a response no other outcome from the cleanup", () => {
    const sent = ret(); // return res.json(order)
    const other = ret(); // return order
    const returnsLast = ret(); // finally { log(); return null }
    const returnsLate = mkIf(cond("late"), [returnsLast], null);

    for (const cleanup of [returnsLast, returnsLate]) {
      const { byTerminal } = enumerateStructuredPaths({
        statements: [
          mkTry([mkIf(cond("a"), [sent], null), other], [], [cleanup]),
        ],
        terminalsByStmt: new Map([
          [sent, ["sent", "returned"]],
          [other, ["other"]],
          [returnsLast, ["log", "last"]],
        ]),
        isResult: (terminal) => terminal !== "sent" && terminal !== "log",
        sendsResponse: (terminal) => terminal === "sent",
      });
      const isLate = cleanup === returnsLate ? " ∧ positive:explicit:late" : "";

      expect(pathSigs(byTerminal.get("sent"))).toEqual(["positive:explicit:a"]);
      expect(pathSigs(byTerminal.get("last"))).toEqual([
        `negative:earlyReturn:a${isLate}`,
      ]);
      expect(pathSigs(byTerminal.get("log"))).toEqual([
        `negative:earlyReturn:a${isLate}`,
        `positive:explicit:a${isLate}`,
      ]);
    }
  });

  it("goes through an inner cleanup on the way to an outer handler", () => {
    const thrown: S = {
      kind: "exit",
      exit: "throw",
      exitKind: "throw",
      caughtIn: [{ site: "outer", handlers: [0], surely: true }],
    };
    const handled = ret();
    const around = (cleanup: S): S => ({
      ...mkTry([mkTry([thrown], [], [cleanup])], [[handled]], null),
      site: "outer",
    });
    const [log, last] = [opq(), ret()];
    expect(resultsOf([around(log)], { log, handled })).toEqual({
      log: ["<unconditional>"],
      handled: ["<unconditional>", "positive:catchBlock:catch"],
    });
    expect(resultsOf([around(last)], { last, handled })).toEqual({
      last: ["<unconditional>"],
      handled: ["positive:catchBlock:catch"],
    });
  });

  it("goes through the cleanup when a round ends inside the try", () => {
    const log = opq();
    const rounds = mkLoop("x of xs", [
      mkTry([mkIf(cond("done"), [brk()], null)], [], [log]),
    ]);
    expect(resultsOf([rounds], { log })).toEqual({
      log: [
        "positive:explicit:some iteration of: x of xs ∧ negative:explicit:done",
        "positive:explicit:some iteration of: x of xs ∧ positive:explicit:done",
      ],
    });
  });

  it("leaves a loop inside the try without going through the cleanup", () => {
    const log = opq();
    const rounds = mkLoop("x of xs", [mkIf(cond("done"), [brk()], null)]);
    expect(resultsOf([mkTry([rounds], [], [log])], { log })).toEqual({
      log: ["<unconditional>"],
    });
  });

  it("runs no handler and no cleanup after the process ended", () => {
    const [stop, handled, log] = [quit(), opq(), opq()];
    const tried = mkTry([mkIf(cond("a"), [stop], null)], [[handled]], [log]);
    expect(resultsOf([tried], { stop, handled, log })).toEqual({
      stop: ["positive:explicit:a"],
      handled: ["positive:catchBlock:catch"],
      log: ["negative:earlyReturn:a", "positive:catchBlock:catch"],
    });
  });

  it("goes on after a callback that ends the process, since it may run later", () => {
    const after = ret();
    const closing: S = { ...opq(), callbacks: [[quit()]] };
    expect(resultsOf([closing, after], { after })).toEqual({
      after: ["<unconditional>"],
    });
  });
});
