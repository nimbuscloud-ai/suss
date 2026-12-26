import { describe, expect, it } from "vitest";

import { type Flow, type Language, statementsOf } from "./flow.js";
import { pointsOf } from "./points.js";

/** A node of a language made up for these tests. A name is read, and anything else runs as its flow says. */
interface Made {
  readonly name?: string;
  readonly key?: string;
  readonly children?: readonly Made[];
  readonly flow?: Flow<Made>;
  /** The names each run or round of this node has new ones of. */
  readonly own?: readonly string[];
}

const LANGUAGE: Language<Made> = {
  flowOf: (node) =>
    node.flow ?? (node.key === undefined ? undefined : { does: "read" }),
  childrenOf: ({ children = [] }) => children,
  nameAt: ({ name = null }) => name,
  keyOf: ({ key = "" }) => key,
  startsNew: (name, { own = [] }) => own.includes(name),
  functionNamed: ({ name = "" }) => (name.startsWith("f") ? name : null),
};

const read = (key: string, name = "x"): Made => ({ name, key });
const write = (key: string, name = "x"): Flow<Made> & { does: "write" } => ({
  does: "write",
  target: { name, key },
});
const node = (flow: Flow<Made>, own: readonly string[] = []): Made => ({
  flow,
  own,
});
const call = (name: string): Made => ({ name, key: `call of ${name}` });
const functionNamed = (name: string, ...body: Made[]): Made =>
  node({ does: "later", now: [], body, name: { name } });

const leave = (
  how: "return" | "break" | "continue" | "retry" | "redo",
  to?: string,
): Flow<Made> & { does: "leave" } => ({ does: "leave", first: [], how, to });

const sometimes = (...parts: Parameters<typeof statementsOf<Made>>[0]): Made =>
  node({ does: "choose", first: [], arms: [parts, []] });

/** The writes behind a read, in the order of their keys. */
function writesAt(
  roots: Parameters<typeof statementsOf<Made>>[0],
  key = "r",
): string[] {
  const { reads, joins } = pointsOf(statementsOf(roots, LANGUAGE), "join");
  const point = reads.get(key);
  if (point === undefined) {
    throw new Error(`no path gets to ${key}`);
  }
  const found = new Set(point === null ? [] : [point]);
  for (const one of found) {
    joins.get(one)?.forEach((input) => found.add(input));
  }
  return [...found].filter((one) => !joins.has(one)).sort();
}

describe("statementsOf", () => {
  it("runs the children of a node without a flow in order", () => {
    const parts = [node(write("a")), read("r")];
    expect(writesAt([{ children: parts }])).toEqual(["a"]);
    expect(writesAt([{ does: "inOrder", parts }])).toEqual(["a"]);
  });

  it("runs nothing for a node that does nothing", () => {
    expect(
      statementsOf([node({ does: "nothing" }), null, undefined], LANGUAGE),
    ).toEqual([]);
  });

  it("goes round a loop, runs its step after a `continue`, and leaves it on a `break`", () => {
    const loop = (extra: Partial<Flow<Made>>): Made =>
      node({
        does: "repeat",
        before: [write("start")],
        test: [read("test")],
        round: [
          sometimes(leave("continue")),
          sometimes(write("broke"), leave("break")),
          write("round"),
        ],
        step: [read("step")],
        ...extra,
      } as Flow<Made>);
    const roots = [loop({}), read("r")];
    expect(writesAt(roots, "test")).toEqual(["round", "start"]);
    expect(writesAt(roots, "step")).toEqual(["round", "start"]);
    expect(writesAt(roots)).toEqual(["broke", "round", "start"]);
    expect(writesAt([loop({ endless: true }), read("r")])).toEqual(["broke"]);
    expect(writesAt([loop({ after: [write("else")] }), read("r")])).toEqual([
      "broke",
      "else",
    ]);
  });

  it("runs the round before a test that comes last", () => {
    const loop = node({
      does: "repeat",
      before: [],
      test: [read("test")],
      testLast: true,
      round: [write("round")],
    });
    expect(writesAt([write("a"), loop, read("r")])).toEqual(["round"]);
    expect(writesAt([write("a"), loop], "test")).toEqual(["round"]);
  });

  it("goes to the loop or the statement a label is on", () => {
    const inner = node({
      does: "repeat",
      before: [],
      round: [
        write("inner"),
        sometimes(leave("continue", "outer")),
        sometimes(leave("break", "outer")),
        write("last"),
      ],
    });
    const outer = node({
      does: "repeat",
      before: [],
      round: [read("round"), inner, write("after")],
    });
    const roots = [
      write("a"),
      node({ does: "labelled", label: "outer", body: outer }),
      read("r"),
    ];
    expect(writesAt(roots, "round")).toEqual(["a", "after", "inner"]);
    expect(writesAt(roots)).toEqual(["a", "after", "inner"]);
  });

  it("treats a jump with nowhere to go as the end of the body", () => {
    expect(() => writesAt([write("a"), leave("break"), read("r")])).toThrow(
      "no path gets to r",
    );
  });

  it("goes from each test to its case, and into the next case when it falls", () => {
    const pick = (falls: boolean, isDefault: boolean): Made =>
      node({
        does: "switch",
        first: [],
        endsOnBreak: true,
        cases: [
          { first: [write("test")], body: [write("one", "y")], falls },
          {
            first: [],
            body: [
              read("second", "y"),
              sometimes(leave("break")),
              write("two"),
            ],
            falls: false,
            isDefault,
          },
        ],
      });
    const roots = (falls: boolean, isDefault = true) => [
      write("a"),
      write("b", "y"),
      pick(falls, isDefault),
      read("r"),
    ];
    expect(writesAt(roots(false), "second")).toEqual(["b"]);
    expect(writesAt(roots(true), "second")).toEqual(["b", "one"]);
    expect(writesAt(roots(false))).toEqual(["test", "two"]);
  });

  it("throws when nothing matches, for a construct that does", () => {
    const pick = (throwsWithoutMatch: boolean): Made =>
      node({
        does: "switch",
        first: [],
        endsOnBreak: false,
        throwsWithoutMatch,
        cases: [
          {
            first: [],
            matched: [write("bound", "y")],
            mayRefuse: true,
            body: [write("one")],
            falls: false,
          },
        ],
      });
    expect(writesAt([write("a"), pick(false), read("r")])).toEqual([
      "a",
      "one",
    ]);
    expect(writesAt([write("a"), pick(true), read("r")])).toEqual(["one"]);
    expect(writesAt([pick(false), read("r", "y")])).toEqual(["bound"]);
  });

  it("starts a guarded body again on a `retry`, and a body on a `redo`", () => {
    const guard = (cleanup: Made[]): Made =>
      node({
        does: "guard",
        body: [read("start"), write("body")],
        handlers: [[write("caught"), sometimes(leave("retry"))]],
        after: [],
        cleanup,
      });
    expect(writesAt([write("a"), guard([])], "start")).toEqual(["a", "caught"]);
    expect(writesAt([guard([read("last")])], "last")).toEqual([
      "body",
      "caught",
    ]);
    const rerun = node({
      does: "rerun",
      body: [read("r"), write("a"), sometimes(leave("redo"))],
    });
    expect(writesAt([rerun])).toEqual(["a"]);
  });

  it("leaves out what does nothing to a name, and keeps a way out", () => {
    const loop = (...round: Parameters<typeof statementsOf<Made>>[0]): Made =>
      node({ does: "repeat", before: [], endless: true, round });
    const guard = (...body: Parameters<typeof statementsOf<Made>>[0]): Made =>
      node({ does: "guard", body, handlers: [], after: [], cleanup: [] });
    const named = node({
      does: "labelled",
      label: "here",
      body: sometimes(leave("break", "here")),
    });
    const idle = [
      node({ does: "repeat", before: [], test: [], round: [named] }),
      node({
        does: "switch",
        first: [],
        cases: [{ first: [], body: [leave("break")], falls: false }],
        endsOnBreak: true,
      }),
      node({ does: "rerun", body: [] }),
      guard(),
    ];
    expect(statementsOf(idle, LANGUAGE)).toEqual([]);
    expect(
      statementsOf([node(write("a"))], { ...LANGUAGE, matters: () => false }),
    ).toEqual([]);
    expect(() =>
      writesAt([write("a"), loop(guard(leave("return"))), read("r")]),
    ).toThrow("no path gets to r");
  });

  it("lets any part of an unknown statement run, any number of times", () => {
    const unknown: Made = {
      flow: { does: "unknown" },
      children: [read("inside"), node(write("b"))],
    };
    const roots = [write("a"), unknown, read("r")];
    expect(writesAt(roots)).toEqual(["a", "b"]);
    expect(writesAt(roots, "inside")).toEqual(["a", "b"]);
    expect(
      statementsOf([{ flow: { does: "unknown" }, children: [] }], LANGUAGE),
    ).toEqual([]);
  });

  it("runs what a class does once after the functions in it exist", () => {
    const made = node({
      does: "later",
      now: [write("now")],
      body: [read("r")],
      after: [write("after")],
      name: null,
    });
    expect(writesAt([made])).toEqual(["after", "now"]);
  });
});

describe("a function with a name", () => {
  it("runs no sooner than the first statement that mentions it", () => {
    const get = functionNamed("f", read("r"));
    expect(
      writesAt([write("a"), get, write("b"), call("f"), write("c")]),
    ).toEqual(["b", "c"]);
  });

  it("runs once its scope is done when nothing there mentions it", () => {
    const get = functionNamed("f", read("r"));
    expect(writesAt([get, write("a"), write("b")])).toEqual(["b"]);
  });

  it("can run from where it is made in a guarded body, whose cleanup can call it too", () => {
    const guard = node({
      does: "guard",
      body: [
        write("before"),
        functionNamed("f", read("r")),
        write("a"),
        sometimes({ flow: { does: "leave", first: [], how: "throw" } }),
        write("b"),
        call("f"),
      ],
      handlers: [],
      after: [],
      cleanup: [call("f")],
    });
    expect(writesAt([guard])).toEqual(["a", "b", "before"]);
  });

  it("runs no sooner than its mention in a block that its name ends with", () => {
    const block = node({
      does: "scope",
      statements: [functionNamed("f", read("r")), write("b"), call("f")],
    });
    expect(writesAt([write("a"), block, write("c")])).toEqual(["b", "c"]);
  });

  it("is mentioned by a loop that only calls it", () => {
    const loop = node({ does: "repeat", before: [], round: [call("f")] });
    const set = functionNamed("f", node(write("b")));
    expect(writesAt([write("a"), set, loop, read("r")])).toEqual(["a", "b"]);
  });

  it("exists before a statement that mentions a function that mentions it", () => {
    const set = functionNamed("f2", node(write("b")));
    const outer = functionNamed("f1", call("f2"));
    expect(writesAt([write("a"), set, outer, call("f1"), read("r")])).toEqual([
      "a",
      "b",
    ]);
  });
});
