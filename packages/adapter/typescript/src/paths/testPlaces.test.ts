import { Node, SyntaxKind } from "ts-morph";
import { describe, expect, it } from "vitest";

import { createTestProject } from "@suss/test-project";

import { bodiesOf, MAX_CACHED_BODY_FILES } from "../body/index.js";
import { RecentFiles } from "../body/recentFiles.js";
import { randomNameProgram, runMany } from "../facts/randomNamePrograms.js";
import { placeOfTest } from "./testPlaces.js";

import type { Expression, SourceFile } from "ts-morph";
import type { ConditionNode } from "../conditions.js";

const fileOf = (source: string, name = "/orders.ts"): SourceFile =>
  createTestProject().createSourceFile(name, source);

function readSame(one: ConditionNode, other: ConditionNode): boolean {
  const { places, file } = placeOfTest(one);
  return file.readSame(places, placeOfTest(other).places);
}

function testAt(node: Node): ConditionNode[] {
  if (Node.isIfStatement(node)) {
    return [node.getExpression()];
  }
  return Node.isCaseClause(node) ? [node] : [];
}

/** Whether the tests of `conn` in a function read the same values. There are two of them. */
function bothReadSame(body: string): boolean {
  const tests = fileOf(`
    async function work(conn, state, rows, other) { ${body} }
    let shared;
    function share() { shared = open(); }`)
    .getDescendants()
    .flatMap(testAt)
    .filter((test) => test.getText() !== "other");
  expect(tests).toHaveLength(2);
  return readSame(tests[0] as ConditionNode, tests[1] as ConditionNode);
}

describe("two tests with the same text", () => {
  it.each([
    "if (conn) return; conn = open(); if (conn) close();",
    "if (conn) log(); if (other) conn = open(); if (conn) close();",
    "try { if (conn) return; conn = open(); } finally { if (conn) close(); }",
    "while (other) { if (conn) return; conn = open(); } if (conn) close();",
    "const reopen = () => { conn = open(); }; if (conn) return; reopen(); if (conn) close();",
    "if (shared) return; share(); if (shared) close();",
    "if (state.conn) return; log(); if (state.conn) close();",
    "if (state.conn) return; await other; if (state.conn) close();",
    "if (state.conn) return; other.conn = 1; if (state.conn) close();",
    "if (rows[0]) return; rows[1] = 1; if (rows[0]) close();",
    "if (open()) return; log(); if (open()) close();",
    "switch (conn) { case 1: return; } conn = open(); switch (conn) { case 1: close(); }",
    "{ let one = open(); if (one) return; } { let one = open(); if (one) close(); }",
    "if (conn) return; later(() => { if (conn) close(); }); conn = open();",
    "let late; later(async () => { if (late) return; await other; if (late) close(); }); late = open();",
    "let one = open(); if (one) return; const late = () => { if (one) close(); }; one = open(); late();",
    "let one; for (const row of rows) { one = row; if (one) log(); later(() => { if (one) close(); }); }",
    "if (state.conn) return; later(() => { if (state.conn) close(); });",
    "const test = () => { if (state.conn) return; }; const end = () => { if (state.conn) close(); };",
    "class Store { late = () => { if (this.conn) close(); }; constructor() { if (this.conn) return; this.conn = open(); } }",
    "class Store { constructor() { this.conn = open(); } late = () => { if (this.conn) return; log(); if (this.conn) close(); }; }",
  ])("may read other values in %s", (body) => {
    expect(bothReadSame(body)).toBe(false);
  });

  it.each([
    "if (conn) return; log(); if (conn) close();",
    "if (rows) return; rows.push(1); if (rows) close();",
    "if (conn) log(); if (other) { conn = open(); return; } if (conn) close();",
    "if (conn) log(); if (conn) close(); conn = open();",
    "for (const one of rows) { if (one) log(); log(); if (one) close(); }",
    "if (state.conn) return; if (state.conn) close();",
    "if (state.conn) return; state.other = 1; if (state.conn) close();",
    "if (conn) return; later(() => { if (conn) close(); });",
    "const one = open(); later(async () => { if (one) return; await other; if (one) close(); });",
    "switch (conn) { case 1: return; } switch (conn) { case 1: close(); }",
    "const one = open(); if (one) return; await later(async () => { await other; if (one) close(); });",
    "const { one } = open(); if (one) return; later(() => { if (one) close(); });",
    "for (const one of rows) { if (one) log(); later(() => { if (one) close(); }); }",
    "if (other) { conn = open(); } else { if (conn) return; } if (conn) close();",
    "if (other) { await other; } else { if (state.conn) return; } if (state.conn) close();",
    "class Store { constructor() { this.conn = open(); } late = async (one) => { if (one) return; await other; if (one) close(); }; }",
    "class Store { constructor() { this.conn = open(); } late = () => { if (this.conn) return; if (this.conn) close(); }; }",
  ])("read the same values in %s", (body) => {
    expect(bothReadSame(body)).toBe(true);
  });
});

/** The lines where only one of the first and the last `case` can run. The body starts on line 2. */
function linesOfOneArm(
  ...body: string[]
): { start: number; end: number } | null {
  const arms = fileOf(["function work(kind, rows) {", ...body, "}"].join("\n"))
    .getDescendantsOfKind(SyntaxKind.CaseClause)
    .map(placeOfTest);
  const [first, last] = [arms[0], arms.at(-1)];
  if (first === undefined || last === undefined) {
    throw new Error("the function has no switch");
  }
  expect(arms.every(({ isArm }) => isArm)).toBe(true);
  return first.file.linesOfOneArm(first.places, last.places);
}

describe("the tests of two arms", () => {
  const WORK = { start: 1, end: 5 };

  it.each([
    'case "a": one(); break; case "b": two();',
    'case "a": one(); return; case "b": two();',
    'case "a": { one(); throw new Error(); } case "b": two();',
    'case "a": if (rows) { return; } else { break; } case "b": two();',
    'case "a": case "aa": one(); break; case "b": case "bb": two();',
    'case "a": one(); break; default: other(); break; case "b": two();',
  ])("run one at a time in %s", (arms) => {
    const lines = ["switch (kind) {", arms, "}"];

    expect(linesOfOneArm(...lines)).toEqual(WORK);
  });

  it("run one at a time whatever the switch is written on", () => {
    for (const subject of ["true", "next()", "rows.kind", "(kind = next())"]) {
      const lines = [
        `switch (${subject}) {`,
        "case rows.a: rows.b = true; break; case rows.b: two();",
        "}",
      ];
      expect(linesOfOneArm(...lines)).toEqual(WORK);
    }
  });

  it.each([
    'case "a": one(); case "b": two();',
    'case "a": if (rows) { break; } case "b": two();',
    'case "a": one(); case "c": other(); case "b": two();',
    'case "a": case "b": two();',
  ])("can both run in %s", (arms) => {
    expect(linesOfOneArm("switch (kind) {", arms, "}")).toBeNull();
  });

  it("run one at a time in one round of a loop, and in one call of a callback", () => {
    const arms = [
      "switch (kind) {",
      'case "a": one(); break; case "b": two(); continue;',
      "}",
    ];

    expect(linesOfOneArm("for (const kind of rows) {", ...arms, "}")).toEqual({
      start: 2,
      end: 6,
    });
    expect(
      linesOfOneArm("begin();", "rows.forEach((kind) => {", ...arms, "});"),
    ).toEqual({ start: 3, end: 7 });
  });

  it("aren't the ones of two switches", () => {
    const first = 'switch (kind) { case "a": one(); }';
    const second = 'switch (kind) { case "b": two(); }';

    expect(linesOfOneArm(first, second)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Random programs
// ---------------------------------------------------------------------------

const PROGRAMS = 150;

/** A read that a random program passes to `see` or `d`. */
interface Shown {
  readonly read: Expression;
  readonly key: number;
}

const FUNCTIONS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ArrowFunction,
  SyntaxKind.ClassStaticBlockDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.GetAccessor,
  SyntaxKind.MethodDeclaration,
]);

const functionAround = (node: Node): Node | undefined =>
  node.getFirstAncestor((one) => FUNCTIONS.has(one.getKind()));

const loopsAround = (node: Node): number[] =>
  node
    .getAncestors()
    .filter(
      (one) =>
        Node.isIterationStatement(one) &&
        functionAround(one) === functionAround(node),
    )
    .map((one) => one.getStart());

const shownIn = (file: SourceFile): Shown[] =>
  file
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => ["see", "d"].includes(call.getExpression().getText()))
    .map((call) => {
      const read = call.getArguments()[2] as Expression;
      return { read, key: read.getStart() };
    });

/** The program with a note for each call of a function, each round of a loop and each read. */
function withNotes(file: SourceFile, shown: readonly Shown[]): string {
  const runOf = (node: Node): string =>
    `run${functionAround(node)?.getStart() ?? ""}`;
  const notes: [at: number, text: string][] = [[0, "const run = newRun();"]];
  for (const block of file.getDescendantsOfKind(SyntaxKind.Block)) {
    const parent = block.getParentOrThrow();
    if (FUNCTIONS.has(parent.getKind())) {
      const made = `const ${runOf(block)} = newRun(${runOf(parent)});`;
      notes.push([block.getStart() + 1, made]);
    }
    if (Node.isIterationStatement(parent)) {
      const round = `newRound(${runOf(block)}, ${parent.getStart()});`;
      notes.push([block.getStart() + 1, round]);
    }
  }
  for (const { read, key } of shown) {
    notes.push([key, `note(${runOf(read)}, ${key}, `], [read.getEnd(), ")"]);
  }
  return notes
    .sort(([one], [other]) => other - one)
    .reduce(
      (text, [at, note]) => text.slice(0, at) + note + text.slice(at),
      file.getFullText(),
    );
}

/** One call of a function. */
interface Run {
  readonly outer: Run | undefined;
  readonly rounds: Map<number, number>;
  readonly last: Map<number, { value: unknown; rounds: Map<number, number> }>;
}

/** Another read that suss says gets the same value, and the loops around both. */
interface Same {
  readonly key: number;
  readonly loops: readonly number[];
}

function samesOf(shown: readonly Shown[]): Map<number, Same[]> {
  return new Map(
    shown.map(({ read, key }) => {
      const loops = new Set(loopsAround(read));
      const same = shown
        .filter((one) => one.read.getText() === read.getText())
        .filter((one) => one.key !== key && readSame(one.read, read))
        .map((one) => ({
          key: one.key,
          loops: loopsAround(one.read).filter((loop) => loops.has(loop)),
        }));
      return [key, same];
    }),
  );
}

/** What a read gave last in this call, or in one of a function around it. */
function lastOf(
  run: Run | undefined,
  { key, loops }: Same,
  rounds: Run["rounds"],
): { value: unknown } | undefined {
  if (run === undefined) {
    return undefined;
  }
  const last = run.last.get(key);
  return last === undefined
    ? lastOf(run.outer, { key, loops }, rounds)
    : loops.every((loop) => last.rounds.get(loop) === rounds.get(loop))
      ? last
      : undefined;
}

describe("two reads of a random program that suss says get the same value", () => {
  const seed = (Number(process.env.SUSS_FUZZ_SEED) || 20261226) % 1_000_000;

  it("do in every run", () => {
    let compared = 0;
    for (let i = 0; i < PROGRAMS; i++) {
      const source = randomNameProgram(seed + i);
      const file = fileOf(source, "/program.js");
      const shown = shownIn(file);
      const sames = samesOf(shown);
      const wrong = new Set<string>();
      const lineOf = (key: number): number =>
        file.getLineAndColumnAtPos(key).line;
      const note = (run: Run, key: number, value: unknown): unknown => {
        for (const same of sames.get(key) ?? []) {
          const last = lastOf(run, same, run.rounds);
          if (last !== undefined) {
            compared++;
            // A program may catch what `expect` throws here.
            if (!Object.is(value, last.value)) {
              wrong.add(`lines ${lineOf(same.key)} and ${lineOf(key)}`);
            }
          }
        }
        run.last.set(key, { value, rounds: new Map(run.rounds) });
        return value;
      };
      let made = 1000;
      runMany(withNotes(file, shown), 40, undefined, ({ v, d }) => ({
        note,
        newRun: (outer?: Run): Run => ({
          outer,
          rounds: new Map(),
          last: new Map(),
        }),
        newRound: ({ rounds }: Run, loop: number) =>
          rounds.set(loop, (rounds.get(loop) ?? 0) + 1),
        // Each write gives a value of its own.
        v: (line: number) => {
          v(line);
          return ++made;
        },
        d: (line: number, name: string, value: unknown) => {
          d(line, name, value);
          return Number(value) - ++made;
        },
      }));
      expect([...wrong], `program ${seed + i}\n${source}`).toEqual([]);
    }
    expect(compared).toBeGreaterThan(PROGRAMS);
  });
});

describe("bounded per-file body and test caches", () => {
  it("keeps recent entries in LRU order and invokes onEvict when over limit", () => {
    const evicted: string[] = [];
    const cache = new RecentFiles<string, string>(2, (value) =>
      evicted.push(value),
    );
    cache.set("a", "A");
    cache.set("b", "B");
    expect(cache.get("a")).toBe("A");
    cache.set("c", "C");
    expect(evicted).toEqual(["B"]);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe("A");
    cache.set("d", "D");
    expect(evicted).toEqual(["B", "C"]);
  });

  it("evicts older FileScopes past MAX_CACHED_BODY_FILES", () => {
    const project = createTestProject();
    const firstFile = project.createSourceFile("/b0.ts", "export const x = 0;");
    const first = bodiesOf(firstFile.compilerNode);
    expect(bodiesOf(firstFile.compilerNode)).toBe(first);

    for (let i = 1; i <= MAX_CACHED_BODY_FILES; i++) {
      const sf = project.createSourceFile(
        `/b${i}.ts`,
        `export const x${i} = ${i};`,
      );
      bodiesOf(sf.compilerNode);
    }

    expect(bodiesOf(firstFile.compilerNode)).not.toBe(first);
  });

  it("keeps the same TestsOfFile object and same-test result after more than 64 other files are read in between", () => {
    const project = createTestProject();
    const firstFile = project.createSourceFile(
      "/t0.ts",
      "export function f(x: any) { if (x) return 1; if (x) return 2; return 3; }",
    );
    const [cond0, cond1] = firstFile.getDescendants().flatMap(testAt);
    if (!cond0 || !cond1) {
      throw new Error("expected 2 conditions");
    }
    const first = placeOfTest(cond0);

    for (let i = 1; i <= MAX_CACHED_BODY_FILES + 5; i++) {
      const sf = project.createSourceFile(
        `/t${i}.ts`,
        `export function f${i}(x: any) { if (x) return ${i}; if (x) return ${i + 1}; return 0; }`,
      );
      const [c0, c1] = sf.getDescendants().flatMap(testAt);
      if (c0 !== undefined && c1 !== undefined) {
        const p0 = placeOfTest(c0);
        const p1 = placeOfTest(c1);
        p0.file.readSame(p0.places, p1.places);
      }
    }

    const second = placeOfTest(cond1);
    // `sameTest` compares `one.file === other.file`, so identity must survive eviction.
    expect(second.file).toBe(first.file);
    expect(first.file.readSame(first.places, second.places)).toBe(true);
  });
});
