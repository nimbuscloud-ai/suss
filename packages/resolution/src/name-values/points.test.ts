import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { type NamePoints, pointsOf, writesWithTests } from "./points.js";
import { programs, type Seen, shown, writesSeen } from "./randomPrograms.js";
import { reachingWrites } from "./reachingWrites.js";

import type { Statement } from "./statements.js";

// A fixed seed makes a failure repeat. The nightly fuzz job sets its own.
const PROPERTY_SEED = Number(process.env.SUSS_FUZZ_SEED) || 20261224;

const line = (
  kind: "read" | "write" | "passed",
  key: string,
  name = "x",
): Statement => ({
  kind: "line",
  line: { kind, key, name },
});
const passed = (key: string, name?: string): Statement =>
  line("passed", key, name);
const read = (key: string, name?: string): Statement => line("read", key, name);
const write = (key: string, name?: string): Statement =>
  line("write", key, name);
const either = (left: Statement[], right: Statement[] = []): Statement => ({
  kind: "either",
  arms: [left, right],
});
const block = (label: string, ...body: Statement[]): Statement => ({
  kind: "block",
  label,
  body,
});
const leave = (label: string): Statement => ({ kind: "leave", label });
const loop = (own: readonly string[], ...body: Statement[]): Statement => ({
  kind: "loop",
  startsNew: (name) => own.includes(name),
  body,
});
const functionOf = (
  own: readonly string[],
  ...statements: Statement[]
): Statement => ({
  kind: "line",
  line: {
    kind: "function",
    calledBy: null,
    body: { statements, startsNew: (name) => own.includes(name) },
  },
});

/** The writes behind a read, or null for a read no path gets to. */
function writesBehind(
  { reads, joins }: NamePoints,
  key: string,
): string[] | null {
  const point = reads.get(key);
  if (point === undefined || point === null) {
    return point === null ? [] : null;
  }
  const found = new Set([point]);
  for (const one of found) {
    joins.get(one)?.forEach((input) => found.add(input));
  }
  return [...found].filter((one) => !joins.has(one)).sort();
}

const answer = (statements: Statement[], key = "r"): string[] | null =>
  writesBehind(pointsOf(statements, "join"), key);

describe("pointsOf", () => {
  it("gives a read the last write before it", () => {
    const statements = [write("a"), read("r"), write("b"), read("last")];
    expect(answer(statements)).toEqual(["a"]);
    expect(answer(statements, "last")).toEqual(["b"]);
  });

  it("gives nothing for a read with no write before it", () => {
    expect(answer([read("r"), write("a")])).toEqual([]);
  });

  it("doesn't know a read no path gets to", () => {
    expect(answer([write("a"), { kind: "return" }, read("r")])).toBeNull();
  });

  it("brings both arms together, and only the arms that go on", () => {
    expect(answer([either([write("a")], [write("b")]), read("r")])).toEqual([
      "a",
      "b",
    ]);
    expect(
      answer([write("a"), either([write("b"), { kind: "return" }]), read("r")]),
    ).toEqual(["a"]);
  });

  it("points two reads of one meeting place at the same join", () => {
    const { reads, joins } = pointsOf(
      [
        either([write("a")], [write("b")]),
        read("one"),
        read("other"),
        either([write("a", "y")], []),
      ],
      "join",
    );
    expect(reads.get("one")).toBe(reads.get("other"));
    expect(joins.size).toBe(1);
  });

  it("gives a place that reads a name twice what both reads get", () => {
    // `if x is there: x.go()`, both from the one place of `x?.go()`.
    expect(
      answer([
        either([write("nothing")], [write("a")]),
        read("r"),
        either([write("there"), read("r")]),
      ]),
    ).toEqual(["a", "nothing", "there"]);
  });

  it("gives a read in a loop what a round before it wrote", () => {
    const statements = [
      write("a"),
      block("L", loop([], either([leave("L")]), read("r"), write("b"))),
      read("after"),
    ];
    expect(answer(statements)).toEqual(["a", "b"]);
    expect(answer(statements, "after")).toEqual(["a", "b"]);
  });

  it("starts each round without the names the loop makes anew", () => {
    expect(
      answer([
        block("L", loop(["x"], either([leave("L")]), read("r"), write("b"))),
      ]),
    ).toEqual([]);
  });

  it("gives a handler every value the body had, and a cleanup the way in", () => {
    const statements: Statement[] = [
      write("a"),
      {
        kind: "try",
        body: [write("b"), write("c")],
        handlers: [[read("caught")]],
        after: [read("fine")],
        cleanup: [read("last")],
      },
      read("r"),
    ];
    expect(answer(statements, "caught")).toEqual(["a", "b", "c"]);
    expect(answer(statements, "fine")).toEqual(["c"]);
    expect(answer(statements, "last")).toEqual(["a", "b", "c"]);
    expect(answer(statements)).toEqual(["a", "b", "c"]);
  });

  it("keeps what a name had on each way into a cleanup that leaves it alone", () => {
    expect(
      answer([
        write("a"),
        {
          kind: "try",
          body: [either([{ kind: "return" }]), write("b")],
          handlers: [],
          after: [],
          cleanup: [write("other", "y")],
        },
        read("r"),
      ]),
    ).toEqual(["b"]);
  });

  it("gives a function what a name had when it was made and every later write", () => {
    expect(
      answer([
        write("before"),
        write("a"),
        functionOf([], read("r")),
        write("b"),
      ]),
    ).toEqual(["a", "b"]);
  });

  it("gives a read after a function what the function writes too", () => {
    expect(
      answer([write("a"), functionOf([], write("b")), write("c"), read("r")]),
    ).toEqual(["b", "c"]);
  });

  it("keeps a function's own names to itself", () => {
    expect(
      answer([write("a"), functionOf(["x"], write("b")), read("r")]),
    ).toEqual(["a"]);
  });

  it("gives a function made in a loop what a later round writes", () => {
    expect(
      answer([
        write("a"),
        block(
          "L",
          loop([], either([leave("L")]), write("b"), functionOf([], read("r"))),
        ),
      ]),
    ).toEqual(["b"]);
    expect(
      answer([
        block(
          "L",
          loop(
            [],
            write("b"),
            functionOf([], read("r")),
            either([leave("L")]),
            write("c"),
          ),
        ),
      ]),
    ).toEqual(["b", "c"]);
  });
});

describe("writesWithTests", () => {
  /** What each write behind the read `r` has passed. */
  const testsAt = (...statements: Statement[]): Record<string, string[]> =>
    Object.fromEntries(
      [...(writesWithTests(statements).get("r") ?? [])].map(([key, tests]) => [
        key,
        [...tests].sort(),
      ]),
    );

  it("gives a value the tests between its write and the read", () => {
    expect(
      testsAt(passed("before"), write("a"), passed("t"), read("r")),
    ).toEqual({ a: ["t"] });
    expect(testsAt(write("a"), read("r"), passed("later"))).toEqual({ a: [] });
    expect(testsAt(write("a"), passed("t", "y"), read("r"))).toEqual({ a: [] });
  });

  it("starts again for a value that's written after the test", () => {
    expect(
      testsAt(
        write("a"),
        either([passed("empty"), write("b")], [passed("there")]),
        read("r"),
      ),
    ).toEqual({ a: ["there"], b: [] });
  });

  it("keeps the tests that every way to the read has", () => {
    expect(
      testsAt(
        write("a"),
        passed("both"),
        either([passed("left")], [passed("right")]),
        read("r"),
      ),
    ).toEqual({ a: ["both"] });
    expect(
      testsAt(
        write("a"),
        either([passed("empty"), { kind: "return" }], [passed("there")]),
        read("r"),
      ),
    ).toEqual({ a: ["there"] });
  });

  it("goes through a loop, whose first round has passed nothing yet", () => {
    const around = (...body: Statement[]): Statement[] => [
      write("a"),
      block("L", loop([], ...body)),
      read("r"),
    ];
    expect(
      testsAt(
        ...around(
          either([passed("over"), leave("L")], [passed("goes on")]),
          either([write("b")]),
        ),
      ),
    ).toEqual({ a: ["over"], b: ["over"] });
    expect(
      testsAt(...around(either([leave("L")]), passed("t"), write("b"))),
    ).toEqual({ a: [], b: [] });
  });

  it("counts a function's test only for its own names, since other code can write the rest at any time", () => {
    expect(testsAt(write("a"), functionOf([], passed("t"), read("r")))).toEqual(
      { a: [] },
    );
    expect(
      testsAt(write("a"), functionOf([], write("b")), passed("t"), read("r")),
    ).toEqual({ a: ["t"], b: [] });
    expect(
      testsAt(functionOf(["x"], write("a"), passed("t"), read("r"))),
    ).toEqual({ a: ["t"] });
  });
});

/** Whether every write a run showed is among the ones an answer has. */
function missed(
  ran: Seen,
  said: (key: string) => Iterable<string> | null | undefined,
): string[] {
  return [...ran].flatMap(([key, writes]) => {
    const known = new Set(said(key) ?? []);
    return [...writes.keys()]
      .filter((one) => !known.has(one))
      .map((one) => `${key} got ${one}`);
  });
}

describe("random programs", () => {
  const RUNS = 60;
  const EVERYTHING = { functions: true, cleanups: true };

  it("lists every write a run gave to a read", () => {
    fc.assert(
      fc.property(programs(EVERYTHING), (statements) => {
        const ran = writesSeen(statements, RUNS);
        const points = pointsOf(statements, "join");
        const reaching = reachingWrites(statements);
        const text = shown(statements);
        expect(
          missed(ran, (key) => writesBehind(points, key)),
          text,
        ).toEqual([]);
        expect(
          missed(ran, (key) => reaching.get(key)),
          text,
        ).toEqual([]);
      }),
      { numRuns: 400, seed: PROPERTY_SEED },
    );
  });

  it("says that a value passed a test only when it did in every run", () => {
    fc.assert(
      fc.property(programs(EVERYTHING), (statements) => {
        const said = writesWithTests(statements);
        const wrong = [...writesSeen(statements, RUNS)].flatMap(
          ([read, writes]) =>
            [...writes].flatMap(([write, tests]) =>
              [...(said.get(read)?.get(write) ?? ["the write"])]
                .filter((one) => !tests.has(one))
                .map((one) => `${read} got ${write} without ${one}`),
            ),
        );
        expect(wrong, shown(statements)).toEqual([]);
      }),
      { numRuns: 600, seed: PROPERTY_SEED },
    );
  });

  // A cleanup is read once for every way into it, so a write it may or may
  // not hide is listed on all of them, and a function may run at any time.
  it("agrees with the slower pass where neither a cleanup nor a function is involved", () => {
    const plain = { functions: false, cleanups: false };
    fc.assert(
      fc.property(programs(plain), (statements) => {
        const points = pointsOf(statements, "join");
        const reaching = reachingWrites(statements);
        const text = shown(statements);
        expect([...points.reads.keys()].sort(), text).toEqual(
          [...reaching.keys()].sort(),
        );
        for (const [key, writes] of reaching) {
          expect(writesBehind(points, key), `${key} in\n${text}`).toEqual(
            [...writes].sort(),
          );
        }
      }),
      { numRuns: 600, seed: PROPERTY_SEED },
    );
  });
});
