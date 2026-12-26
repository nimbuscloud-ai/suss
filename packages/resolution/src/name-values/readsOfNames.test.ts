import { describe, expect, it, vi } from "vitest";

import { Database } from "@suss/datalog";

import { NOT_COUNTED } from "../body/body.js";
import { type Contents, MadeBody } from "../body/madeBody.js";
import { type AskedInBodies, ReadsOfNames } from "./readsOfNames.js";

import type { Expression, Place, Step, Variable } from "../body/body.js";
import type { WrittenPoints } from "./stated.js";
import type { StoredNames } from "./storedNames.js";

/** Every place in a test starts at a different offset, and a read or a write of `x` ends there. */
let offset = 0;
const place = () => {
  offset += 1;
  return { number: NOT_COUNTED, start: offset, end: offset };
};

const readOf = (variable: Variable): Expression & { kind: "read" } => ({
  kind: "read",
  ...place(),
  variable,
});

const text = (value: string): Expression => ({
  kind: "literal",
  ...place(),
  is: "text",
  text: value,
});

const see = (variable: Variable): Step => ({
  kind: "run",
  ...place(),
  isWritten: true,
  value: readOf(variable),
});

const write = (variable: Variable, value: string): Step => ({
  kind: "write",
  ...place(),
  isWritten: true,
  to: readOf(variable),
  value: text(value),
  changesValue: false,
});

const either = (steps: Step[], otherwise: Step[]): Step => ({
  kind: "if",
  ...place(),
  isWritten: true,
  test: { kind: "isTrue", ...place(), of: text("c") },
  steps,
  otherwise,
});

interface Program {
  readonly reads: ReadsOfNames;
  readonly askedIn: () => AskedInBodies;
  /** The keys of the reads that `see` makes, in the order of the source. */
  readonly seen: string[];
}

interface Options {
  readonly isParameter?: boolean;
  readonly keepsEveryRead?: boolean;
  readonly stored?: StoredNames | null;
  readonly path?: string;
}

/** One function whose parameter `x` the steps read and write. */
function program(
  steps: (x: Variable) => Step[],
  {
    isParameter = true,
    keepsEveryRead = false,
    stored = null,
    path = "f.py",
  }: Options = {},
): Program {
  offset = 0;
  const parameters: Contents["parameters"][number][] = [];
  const written: Step[] = [];
  const body = new MadeBody({
    kind: "function",
    startsAt: 0,
    around: "f.py",
    takesListApart: false,
    starts: "atTheCall",
    isAsync: false,
    contents: () => ({
      receiver: null,
      parameters,
      returnType: null,
      steps: written,
    }),
  });
  const x = body.declare("x");
  written.push(...steps(x));
  if (isParameter) {
    parameters.push({
      variable: x,
      takes: "positionOrName",
      position: 0,
      type: null,
      decorators: [],
    });
  }
  const askedIn = vi.fn(
    () =>
      new Map([
        [body, new Map([[x, { id: `${path}#x 0`, key: `${path}#x` }]])],
      ]),
  );
  const seen: string[] = [];
  const keyOf = ({ start }: Place) => `${path}:${start}-${start}`;
  const reads = new ReadsOfNames(
    askedIn,
    { path, keyOf, known: {}, keepsEveryRead },
    stored,
  );
  for (const one of written) {
    if (one.kind === "run") {
      seen.push(keyOf(one.value));
    }
  }
  return { reads, askedIn, seen };
}

/** Each write gives the value whose key is the write's, and the caller gives `x` its first one. */
const WRITTEN: WrittenPoints = {
  describe: () => ({ isStated: true, placeholder: false, construction: null }),
  valueOf: (point) => (point === "f.py#x 0" ? "f.py#x" : `value of ${point}`),
};

function factsOf(reads: ReadsOfNames, isOfModule = false): string[] {
  const db = new Database();
  reads.state(db, WRITTEN, () => isOfModule);
  return db
    .relationNames()
    .flatMap((relation) =>
      db.facts(relation).map((row) => `${relation} ${row.join(", ")}`),
    );
}

describe("ReadsOfNames", () => {
  it("doesn't read a body before somebody asks", () => {
    const { reads, askedIn, seen } = program((x) => [see(x)]);
    expect(askedIn).not.toHaveBeenCalled();
    reads.keyOf(seen[0] as string);
    reads.nameOf(seen[0] as string);
    expect(askedIn).toHaveBeenCalledTimes(1);
  });

  it("gives a read of what the caller passed the key of the parameter, and states nothing for it", () => {
    const { reads, seen } = program((x) => [see(x)]);
    expect(seen.map((read) => reads.keyOf(read))).toEqual(["f.py#x"]);
    expect(seen.map((read) => reads.nameOf(read))).toEqual(["f.py#x"]);
    expect(factsOf(reads)).toEqual([]);
  });

  it("gives the reads after one write the key of the first, with one fact", () => {
    const { reads, seen } = program((x) => [
      see(x),
      write(x, "a"),
      see(x),
      see(x),
      write(x, "b"),
      see(x),
    ]);
    const [, second, third, last] = seen as [string, string, string, string];
    expect(seen.map((read) => reads.keyOf(read))).toEqual([
      "f.py#x",
      second,
      second,
      last,
    ]);
    expect(third).not.toBe(second);
    expect(factsOf(reads).map((fact) => fact.split(",")[0])).toEqual([
      `binds ${second}`,
      `binds ${last}`,
    ]);
  });

  it("gives the reads after two paths meet one key as well", () => {
    const { reads, seen } = program((x) => [
      either([write(x, "a")], [write(x, "b")]),
      see(x),
      see(x),
    ]);
    const [first] = seen as [string];
    expect(seen.map((read) => reads.keyOf(read))).toEqual([first, first]);
    expect(reads.points.joins.size).toBe(1);
    expect(factsOf(reads).filter((fact) => fact.startsWith("binds"))).toEqual([
      expect.stringContaining(`binds ${first}, f.py:join0.`),
    ]);
  });

  it("keeps a key for each read that no write comes before", () => {
    const { reads, seen } = program((x) => [see(x), see(x), write(x, "a")], {
      isParameter: false,
    });
    expect(seen.map((read) => reads.keyOf(read))).toEqual(seen);
    expect(factsOf(reads)).toEqual([]);
  });

  it("keeps a key and a fact for every read when a reader wants to show the steps", () => {
    const { reads, seen } = program(
      (x) => [see(x), write(x, "a"), see(x), see(x)],
      { keepsEveryRead: true },
    );
    expect(seen.map((read) => reads.keyOf(read))).toEqual(seen);
    expect(factsOf(reads).map((fact) => fact.split(",")[0])).toEqual(
      seen.map((read) => `binds ${read}`),
    );
  });

  it("says which name a read has only for a name of the module", () => {
    const { reads, seen } = program((x) => [write(x, "a"), see(x)]);
    const named = factsOf(reads, true).filter((one) => one.startsWith("reads"));
    expect(named).toEqual([`readsName ${seen[0]}, f.py#x`]);
    expect(factsOf(reads).join()).not.toContain("readsName");
  });

  describe("from what an earlier run stored", () => {
    const steps = (x: Variable): Step[] => [
      see(x),
      either([write(x, "a")], [write(x, "b")]),
      see(x),
      see(x),
      {
        kind: "throw",
        ...place(),
        isWritten: true,
        value: text("e"),
        cause: null,
      },
      see(x),
    ];
    const storedBy = ({ reads }: Program): StoredNames =>
      JSON.parse(JSON.stringify(reads.toStore()));

    it.each([true, false])(
      "says the same without the bodies, when the name being a parameter is %s",
      (isParameter) => {
        const first = program(steps, { isParameter });
        const again = program(steps, { isParameter, stored: storedBy(first) });

        expect(factsOf(again.reads, true)).toEqual(factsOf(first.reads, true));
        for (const read of first.seen) {
          expect(again.reads.keyOf(read)).toBe(first.reads.keyOf(read));
          expect(again.reads.nameOf(read)).toBe("f.py#x");
        }
        expect(again.reads.points).toEqual(first.reads.points);
        expect(again.reads.toStore()).toEqual(first.reads.toStore());
        expect(again.askedIn).not.toHaveBeenCalled();
      },
    );

    it("gives the keys the path that the file has now", () => {
      const stored = storedBy(program(steps));
      const moved = program(steps, { stored, path: "/work/g.py" });
      const there = program(steps, { path: "/work/g.py" });

      expect(JSON.stringify(stored)).not.toContain("f.py");
      expect(factsOf(moved.reads, true)).toEqual(factsOf(there.reads, true));
      expect(moved.askedIn).not.toHaveBeenCalled();
    });

    it("still knows a name that nothing reads", () => {
      const steps = (x: Variable) => [write(x, "a"), write(x, "b")];
      const stored = storedBy(program(steps));
      const { reads } = program(steps, { stored });
      expect(["f.py#x", "f.py#y"].map((name) => reads.hasName(name))).toEqual([
        true,
        false,
      ]);
    });
  });

  it("has nothing for a place that isn't one of the reads", () => {
    const { reads } = program((x) => [see(x)]);
    expect([reads.keyOf("f.py:90-91"), reads.nameOf("f.py:90-91")]).toEqual([
      null,
      null,
    ]);
  });
});
