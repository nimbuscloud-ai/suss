/**
 * Cuts failing programs down to the smallest ones that still fail, so that
 * programs with the same cause come out the same.
 *
 * All programs shrink side by side: starting an interpreter costs more than
 * running a small program, so each round tries a few cuts of every program
 * in one go.
 */

import { compare, isFailure } from "./compare.js";
import { isWellFormed } from "./program.js";

import type { Language } from "./languages.js";
import type { Func, Program, Statement, Text, Thing } from "./program.js";

const PATH: Text = { kind: "path" };
const OBJECT: Thing = { kind: "object", url: PATH };

type Json = null | boolean | string | number | Json[] | { [key: string]: Json };

const STATEMENTS = new Set(["body", "otherwise", "caught"]);
const TEXTS = new Set(["url", "text", "one", "other", "path"]);

const replaced = <T>(list: readonly T[], at: number, by: readonly T[]): T[] => [
  ...list.slice(0, at),
  ...by,
  ...list.slice(at + 1),
];

/** The statements that can take the place of one: none, or the ones inside it. */
function insteadOf(
  statement: Statement,
  functions: readonly Func[],
): (readonly Statement[])[] {
  const inlined = functions.filter(
    ({ name, params, gives }) =>
      statement.kind === "call" &&
      statement.call.to === name &&
      params.length === 0 &&
      gives === null,
  );
  return [
    [],
    ...("body" in statement ? [statement.body] : []),
    ...("otherwise" in statement ? [statement.otherwise] : []),
    ...("caught" in statement ? [statement.caught] : []),
    ...inlined.map(({ body }) => body),
  ];
}

function simplerText(text: Text): Text[] {
  const parts: Record<Text["kind"], () => Text[]> = {
    path: () => [],
    name: () => [PATH],
    field: () => [PATH],
    result: () => [PATH],
    longer: () => (text.kind === "longer" ? [PATH, text.text] : []),
    either: () => (text.kind === "either" ? [PATH, text.one, text.other] : []),
  };
  return parts[text.kind]();
}

const simplerThing = (thing: Thing): Thing[] => [
  ...(thing.kind === "object" ? [] : [OBJECT]),
  ...(thing.kind === "copy" ? [thing.of] : []),
];

/** Every way to cut one thing out of a piece of the tree. */
function* cuts(
  node: Json,
  key: string,
  functions: readonly Func[],
): Generator<Json> {
  if (node === null || typeof node !== "object") {
    return;
  }

  if (Array.isArray(node)) {
    for (const [i, one] of node.entries()) {
      if (STATEMENTS.has(key)) {
        for (const by of insteadOf(one as unknown as Statement, functions)) {
          yield replaced(node, i, by as unknown as Json[]);
        }
      }

      for (const cut of cuts(one, "", functions)) {
        yield replaced(node, i, [cut]);
      }
    }
    return;
  }

  const isText = TEXTS.has(key) || key === "value:text";
  if (isText) {
    yield* simplerText(node as unknown as Text) as unknown as Json[];
  } else if (key === "of" || key === "value:thing") {
    yield* simplerThing(node as unknown as Thing) as unknown as Json[];
  }

  for (const [inner, value] of Object.entries(node)) {
    const said = inner === "value" ? `value:${String(node.for)}` : inner;
    for (const cut of cuts(value, said, functions)) {
      yield { ...node, [inner]: cut };
    }
  }
}

/** The same function without one of its parameters, and every call without that argument. */
function withoutParam(program: Program, func: string, at: number): Program {
  return JSON.parse(JSON.stringify(program), (_key, value) => {
    if (value?.to === func) {
      return { ...value, args: replaced(value.args, at, []) };
    }

    return value?.name === func && value.params !== undefined
      ? { ...value, params: replaced(value.params, at, []) }
      : value;
  }) as Program;
}

const isWait = ({ kind }: Statement): boolean => kind === "wait";

/** The same function without `async`, a result, or both. */
function plainer(func: Func): Func[] {
  const strip = (drop: (one: Statement) => boolean): Statement[] =>
    JSON.parse(JSON.stringify(func.body), (_key, value) =>
      Array.isArray(value) ? value.filter((one) => !drop(one)) : value,
    ) as Statement[];
  return [
    ...(func.isAsync ? [{ ...func, isAsync: false, body: strip(isWait) }] : []),
    ...(func.gives === null
      ? []
      : [
          {
            ...func,
            gives: null,
            body: strip(({ kind }) => kind === "return"),
          },
        ]),
  ];
}

function* smaller(program: Program): Generator<Program> {
  const { outer, functions, main } = program;
  yield { ...program, style: "module" };
  yield { ...program, isSplit: false };
  yield { ...program, startsItself: true };
  for (const i of outer.keys()) {
    yield { ...program, outer: replaced(outer, i, []) };
  }
  for (const [i, func] of functions.entries()) {
    yield { ...program, functions: replaced(functions, i, []) };
    for (const one of plainer(func)) {
      yield { ...program, functions: replaced(functions, i, [one]) };
    }
    for (const at of func.params.keys()) {
      yield withoutParam(program, func.name, at);
    }
  }
  for (const one of plainer(main)) {
    yield { ...program, main: one };
  }
  for (const cut of cuts(
    { functions, main } as unknown as Json,
    "",
    functions,
  )) {
    yield { ...program, ...(cut as object) } as Program;
  }
}

/** How much there is to read in a program. */
function sizeOf(program: Program): number {
  const { outer, functions, main, style, isSplit, startsItself } = program;
  const text = JSON.stringify([outer, functions, main]);
  const extras = [style === "class", isSplit, !startsItself].filter(Boolean);
  const asyncs = text.split('"isAsync":true').length - 1;
  return text.length + 25 * extras.length + 10 * asyncs;
}

/** Counts each kind of name from 1 again, so that equal programs look equal. */
export function tidied(program: Program): Program {
  const names = new Map<string, string>();
  const counts = new Map<string, number>();
  const text = JSON.stringify(program).replace(
    /"([a-z]+)\d+"/g,
    (written, start: string) => {
      const known = names.get(written);
      if (known !== undefined) {
        return known;
      }

      const count = (counts.get(start) ?? 0) + 1;
      counts.set(start, count);
      names.set(written, `"${start}${count}"`);
      return `"${start}${count}"`;
    },
  );
  return JSON.parse(text) as Program;
}

interface Shrinking {
  current: Program;
  /** Cuts of the current program that nobody has tried, smallest first. */
  left: Program[];
}

const AT_ONCE = 10;

const cutsOf = (program: Program, tried: Set<string>): Program[] =>
  [...smaller(program)]
    .filter((one) => sizeOf(one) < sizeOf(program) && isWellFormed(one))
    .map(tidied)
    .filter((one) => !tried.has(JSON.stringify(one)))
    .sort((a, b) => sizeOf(a) - sizeOf(b));

export async function shrink(
  programs: readonly Program[],
  runs: number,
  language: Language,
): Promise<Program[]> {
  // What is known to pass, which no program has to try again.
  const passing = new Set<string>();
  const start = (program: Program): Shrinking => ({
    current: program,
    left: cutsOf(program, passing),
  });
  const all = programs.map((one) => start(tidied(one)));
  for (;;) {
    const open = distinct(all).filter(({ left }) => left.length > 0);
    if (open.length === 0) {
      return all.map(({ current }) => current);
    }

    const tries = open.map((one) => one.left.splice(0, AT_ONCE));
    const flat = tries.flat();
    const { results } = await compare(
      flat.map((one) => language.write(one)),
      runs,
      language,
    );
    const failing = new Set(
      flat.filter((one, i) => {
        const fails = results[i]?.some(isFailure) ?? false;
        if (!fails) {
          passing.add(JSON.stringify(one));
        }

        return fails;
      }),
    );
    for (const [i, one] of open.entries()) {
      const found = tries[i]?.find((tried) => failing.has(tried));
      if (found !== undefined) {
        const before = JSON.stringify(one.current);
        const next = start(found);
        all
          .filter(({ current }) => JSON.stringify(current) === before)
          .forEach((same) => Object.assign(same, next));
      }
    }
  }
}

/** Programs that came out the same go on as one. */
function distinct(all: readonly Shrinking[]): Shrinking[] {
  const byText = new Map(all.map((one) => [JSON.stringify(one.current), one]));
  return [...byText.values()];
}
