import { describe, expect, it, vi } from "vitest";

import { Database } from "@suss/datalog";

import { NOT_COUNTED } from "../body/body.js";
import { type Contents, MadeBody } from "../body/madeBody.js";
import { type AskedInBodies, ReadsOfNames } from "./readsOfNames.js";

import type { Expression, Place, Step, Variable } from "../body/body.js";
import type { WrittenPoints } from "./stated.js";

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

/** One function whose parameter `x` the steps read and write. */
function program(
  steps: (x: Variable) => Step[],
  { isParameter = true, keepsEveryRead = false } = {},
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
    () => new Map([[body, new Map([[x, { id: "f#x 0", key: "f#x" }]])]]),
  );
  const seen: string[] = [];
  const keyOf = ({ start }: Place) => `f.py:${start}-${start}`;
  const reads = new ReadsOfNames(askedIn, {
    path: "f.py",
    keyOf,
    known: {},
    keepsEveryRead,
  });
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
  valueOf: (point) => (point === "f#x 0" ? "f#x" : `value of ${point}`),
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
    expect(seen.map((read) => reads.keyOf(read))).toEqual(["f#x"]);
    expect(seen.map((read) => reads.nameOf(read))).toEqual(["f#x"]);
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
      "f#x",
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
    expect(named).toEqual([`readsName ${seen[0]}, f#x`]);
    expect(factsOf(reads).join()).not.toContain("readsName");
  });

  it("has nothing for a place that isn't one of the reads", () => {
    const { reads } = program((x) => [see(x)]);
    expect([reads.keyOf("f.py:90-91"), reads.nameOf("f.py:90-91")]).toEqual([
      null,
      null,
    ]);
  });
});
