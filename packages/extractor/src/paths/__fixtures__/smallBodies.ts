/**
 * Small bodies for the tests of `statementsOfPaths`, and an adapter for a
 * made-up language that decides everything by name. `quit()` ends the path,
 * `halt()` the process, `fail()` throws, and `each`, `forever`,
 * `transaction` and `respond_to` run the function they get. `translated`
 * throws `NotFound` in place of `Lost`, as a call and in a `with`. Every
 * part has a place of its own, around its parts.
 */

import { NOT_COUNTED } from "@suss/resolution/body";

import { enumerateStructuredPaths } from "../enumeratePaths.js";
import {
  statementsOfPaths,
  terminalsByStatement,
} from "../statementsOfPaths.js";

import type {
  Arm,
  Block,
  Body,
  Call,
  Expression,
  FunctionValue,
  Handler,
  If,
  Leave,
  Loop,
  Place,
  Return,
  Run,
  Step,
  Switch,
  Takes,
  Test,
  Throw,
  Try,
  Write,
} from "@suss/resolution/body";
import type {
  Catches,
  EntersOn,
  ErrorInstead,
  FunctionRuns,
  PathQuestions,
  Thrown,
} from "../pathQuestions.js";
import type { Home, Span } from "../statementPlaces.js";
import type {
  ConditionHandle,
  ConditionInfo,
  StatementBlock,
  StructuredStatement,
} from "../structuredStatement.js";

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

let offset = 0;

/** A new place, from the first of the parts to after the last. */
function placeAround(...parts: readonly Span[]): Place {
  const next = offset + 1;
  offset += 2;
  return {
    number: NOT_COUNTED,
    start: Math.min(next, ...parts.map(({ start }) => start)),
    end: offset,
  };
}

const written = (...parts: readonly Span[]) => ({
  ...placeAround(...parts),
  isWritten: true,
});

/** The steps for parts of a statement, and then the step of the statement around them. */
export const within = (whole: Step, parts: Step[]): Step[] => [
  ...parts,
  {
    ...whole,
    start: Math.min(whole.start, ...parts.map(({ start }) => start)),
    end: Math.max(whole.end, ...parts.map(({ end }) => end)),
  },
];

/** Makes a step into one that nobody wrote. */
export const unwritten = <Kind extends Step>(step: Kind): Kind => ({
  ...step,
  isWritten: false,
});

// ---------------------------------------------------------------------------
// Expressions and tests
// ---------------------------------------------------------------------------

export const word = (name: string): Expression => ({
  kind: "read",
  ...placeAround(),
  variable: { name, declaredBy: "outside", nth: 0, isMember: false },
});

export function call(name: string, ...values: Expression[]): Call {
  const callee = word(name);
  return {
    kind: "call",
    ...placeAround(callee, ...values),
    callee,
    args: values.map((value) => ({
      kind: "position",
      ...placeAround(value),
      name: null,
      value,
    })),
    constructs: false,
    runs: "now",
    writtenAs: "call",
  };
}

const isTrue = (of: Expression): Test => ({
  kind: "isTrue",
  ...placeAround(of),
  of,
});

export function not(name: string): Test {
  const test = isTrue(word(name));
  return { kind: "not", ...placeAround(test), test };
}

const testFrom = (test: string | Test): Test =>
  typeof test === "string" ? isTrue(word(test)) : test;

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

export function bodyOf(make: (body: Body) => Step[]): Body {
  const steps: Step[] = [];
  const body: Body = {
    kind: "function",
    key: "",
    startsAt: 0,
    around: null,
    parameters: [],
    receiver: null,
    takesListApart: false,
    starts: "atTheCall",
    isAsync: false,
    returnType: null,
    steps,
  };
  steps.push(...make(body));
  return body;
}

export function fn(make: (body: Body) => Step[]): FunctionValue {
  const body = bodyOf(make);
  return {
    kind: "function",
    ...placeAround(...body.steps),
    reads: [],
    writes: [],
    body,
    runsOn: "call",
  };
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export function run(value: string | Expression): Run {
  const ran = typeof value === "string" ? call(value) : value;
  return { kind: "run", ...written(ran), value: ran };
}

/** Writes a variable nobody wrote. */
export function keep(value: Expression): Write {
  const to = word("t");
  return {
    kind: "write",
    ...placeAround(value),
    isWritten: false,
    to: to as Write["to"],
    value,
    changesValue: false,
  };
}

export function when(
  test: string | Test,
  steps: Step[],
  otherwise: Step[] = [],
): If {
  const read = testFrom(test);
  return {
    kind: "if",
    ...written(read, ...steps, ...otherwise),
    test: read,
    steps,
    otherwise,
  };
}

export function block(make: (self: Block) => Step[]): Block {
  const steps: Step[] = [];
  const self: Block = {
    kind: "block",
    ...placeAround(),
    isWritten: false,
    steps,
  };
  steps.push(...make(self));
  return Object.assign(self, placeAround(...steps));
}

export const leave = (target: Block): Leave => ({
  kind: "leave",
  ...written(),
  block: target,
});

export function back(from: Body, value: Expression = word("nil")): Return {
  return {
    kind: "return",
    ...written(value),
    values: [value],
    results: [],
    from,
  };
}

/** What a function that runs off its end gives back, in the place of the whole function. */
export const end = (from: Body): Return => ({
  ...unwritten(back(from)),
  start: from.startsAt,
});

export const unread = (...steps: Step[]): Step => ({
  kind: "unknown",
  ...written(...steps),
  steps,
});

export function raise(name: string): Throw {
  const value = word(name);
  return { kind: "throw", ...written(value), value, cause: null };
}

export function loop(
  over: string | null,
  steps: Step[],
  test: string | null = null,
): Loop {
  const collection = over === null ? null : word(over);
  const read = test === null ? null : testFrom(test);
  const parts = [collection, read, ...steps].filter((one) => one !== null);
  return {
    kind: "loop",
    ...written(...parts),
    over: collection,
    test: read,
    testsLast: false,
    steps,
    next: [],
  };
}

export function arm(
  test: string | null,
  steps: Step[],
  { falls = false }: { falls?: boolean } = {},
): Arm {
  const read = test === null ? null : testFrom(test);
  return {
    ...placeAround(...(read === null ? steps : [read, ...steps])),
    before: [],
    test: read,
    takes: [],
    guard: null,
    steps,
    falls,
  };
}

export const choose = (...arms: Arm[]): Switch => ({
  kind: "switch",
  ...written(...arms),
  arms,
});

export function handler(takes: string | null, steps: Step[]): Handler {
  const read: Takes =
    takes === null
      ? { kind: "every" }
      : { kind: "classes", classes: [word(takes)] };
  return { ...placeAround(...steps), takes: read, steps };
}

/** The handler of `with object:`. */
export const decidedBy = (object: string): Handler => ({
  ...placeAround(),
  takes: { kind: "decidedBy", object: word(object) },
  steps: [],
});

export function attempt(
  steps: Step[],
  handlers: Handler[],
  others: { otherwise?: Step[]; cleanup?: Step[] } = {},
): Try {
  const { otherwise = [], cleanup = [] } = others;
  return {
    kind: "try",
    ...written(...steps, ...handlers, ...otherwise, ...cleanup),
    steps,
    handlers,
    otherwise,
    cleanup,
  };
}

// ---------------------------------------------------------------------------
// The made-up language
// ---------------------------------------------------------------------------

function textOf(one: Expression | Test): string {
  if (one.kind === "read") {
    return one.variable.name ?? "t";
  }
  if (one.kind === "call") {
    return textOf(one.callee);
  }
  return one.kind === "isTrue" ? textOf(one.of) : one.kind;
}

const condition = (text: string): ConditionHandle<string> => ({
  sourceText: text,
  expression: text,
});

const NOT_FOUND: ErrorInstead = {
  kind: "errorInstead",
  replaces: (thrown) => catches("Lost", thrown),
};

function nameOf(thrown: Thrown): string {
  if (thrown.kind === "errorInstead") {
    return "NotFound";
  }
  return textOf(thrown.kind === "throw" ? thrown.value : thrown);
}

/** `Busy` is surely a `Busy`, and an `Unknown` may be anything. */
function catches(taken: string, thrown: Thrown): Catches {
  const text = nameOf(thrown);
  if (text === taken) {
    return "surely";
  }
  return taken === "Unknown" || text === "Unknown" ? "maybe" : "never";
}

/** The arms of `respond_to`, whose block calls each format with the function for it. */
function formatsIn({ body }: FunctionValue): FunctionRuns<string> {
  const arms = body.steps.flatMap((step) => {
    if (step.kind !== "run" || step.value.kind !== "call") {
      return [];
    }
    const value = step.value.args[0]?.value;
    return [
      {
        test: condition(textOf(step.value)),
        body: value?.kind === "function" ? value : null,
      },
    ];
  });
  return { how: "oneOf", arms, otherwise: null };
}

const RUNS: Record<string, (value: FunctionValue) => FunctionRuns<string>> = {
  later: () => ({ how: "aside" }),
  each: () => ({ how: "anyNumberOfTimes", header: condition("each") }),
  perhaps: () => ({ how: "once", when: condition("it runs") }),
  transaction: () => ({
    how: "once",
    stops: (thrown) => catches("Rollback", thrown),
  }),
  once: () => ({ how: "once" }),
  forever: () => ({
    how: "untilStopped",
    header: condition("forever"),
    stops: (thrown) => catches("Stop", thrown),
  }),
  safely: () => ({
    how: "once",
    stops: (thrown) => catches("Unknown", thrown),
    stopsOn: "always",
  }),
  translated: () => ({ how: "once", throwsInstead: [NOT_FOUND] }),
  respond_to: formatsIn,
};

const ENDINGS: Record<string, ReturnType<PathQuestions<string>["endingOf"]>> = {
  quit: { exit: "return" },
  halt: { exit: "quit" },
  fail: { exit: "throw" },
  check: { exit: "throw", unless: condition("check") },
};

const ENTERS_ON: Record<string, EntersOn> = {
  manager: "whenStranded",
  translated: "whenCaught",
};

export const QUESTIONS: PathQuestions<string> = {
  testOf: ({ test }) =>
    test.kind === "not"
      ? { condition: condition(textOf(test.test)), holdsInSteps: false }
      : { condition: condition(textOf(test)), holdsInSteps: true },
  isBranch: ({ isWritten, test }) => isWritten && textOf(test) !== "inline",
  splitsOn: (step) => {
    const value = step.kind === "return" ? step.values[0] : undefined;
    const text = value === undefined ? "" : textOf(value);
    return text === "ok" ? condition(text) : null;
  },
  armTest: ({ test }, stacked) =>
    condition(
      [...stacked.map((one) => one.test), test]
        .flatMap((one) => (one === null ? [] : [textOf(one)]))
        .join(" or "),
    ),
  headerOf: ({ over, test }) =>
    condition(over === null ? textOf(test ?? word("forever")) : textOf(over)),
  endingOf: (one) => ENDINGS[textOf(one)] ?? null,
  runsOf: (value, of) =>
    of === null ? { how: "aside" } : (RUNS[textOf(of)]?.(value) ?? null),
  entersOn: ({ takes }) =>
    (takes.kind === "decidedBy" ? ENTERS_ON[textOf(takes.object)] : null) ??
    "always",
  throwsInstead: ({ takes }) =>
    takes.kind === "decidedBy" && textOf(takes.object) === "translated"
      ? [NOT_FOUND]
      : [],
  catches: ({ takes }, thrown) =>
    takes.kind === "classes" && takes.classes[0] !== undefined
      ? catches(textOf(takes.classes[0]), thrown)
      : "never",
  siteOf: (tried) => tried,
  lineOf: (at) => at,
};

// ---------------------------------------------------------------------------
// What a test compares
// ---------------------------------------------------------------------------

/** Everything of these kinds in some steps, also in the functions there. */
function partsOf<Part extends Call | Return | Throw>(
  steps: readonly Step[],
  ...kinds: Part["kind"][]
): Part[] {
  const found: Part[] = [];
  const visit = (value: unknown): void => {
    if (typeof value !== "object" || value === null) {
      return;
    }

    if ("kind" in value && kinds.some((kind) => kind === value.kind)) {
      found.push(value as Part);
    }

    for (const [key, part] of Object.entries(value)) {
      // These two go back to something around the step.
      if (key !== "block" && key !== "from") {
        visit(part);
      }
    }
  };
  visit(steps);
  return found;
}

export const signature = (path: readonly ConditionInfo<string>[]): string =>
  path.length === 0
    ? "always"
    : path
        .map(({ polarity, sourceText }) =>
          polarity === "positive" ? sourceText : `not ${sourceText}`,
        )
        .join(", ");

/** The conditions on each path to each of these calls. A call that no path gets to has none. */
export function pathsTo(
  body: Body,
  ...names: string[]
): Record<string, string[]> {
  const calls = new Map(
    partsOf<Call>(body.steps, "call").map((one) => [textOf(one), one]),
  );
  const asked = names.flatMap((name) => calls.get(name) ?? []);
  const read = statementsOfPaths(body, asked, QUESTIONS);
  const { terminalsByStmt } = terminalsByStatement(asked, read.homeOf);
  const { byTerminal } = enumerateStructuredPaths({
    statements: read.statements,
    terminalsByStmt,
    isResult: () => false,
  });
  return Object.fromEntries(
    asked.map((one) => [
      textOf(one),
      (byTerminal.get(one) ?? []).map(signature),
    ]),
  );
}

/** What a body returns or throws, by name, with the conditions on each path to it. */
export function resultsOf(body: Body): Record<string, string[]> {
  const ways = partsOf<Return | Throw>(body.steps, "return", "throw").filter(
    (one) => one.kind === "throw" || one.from === body,
  );
  const read = statementsOfPaths(body, ways, QUESTIONS);
  const homes = new Map<string, Home<string> | null>([
    ...ways.map(
      (one) =>
        [
          textOf(one.kind === "throw" ? one.value : (one.values[0] ?? NIL)),
          read.homeOf(one),
        ] as const,
    ),
    ["NotFound", read.homeOfError(NOT_FOUND)],
  ]);
  const homeOf = (name: string) => homes.get(name) ?? null;
  const { terminalsByStmt } = terminalsByStatement(
    [...homes.keys()].filter((name) => homeOf(name) !== null),
    homeOf,
  );
  const { byTerminal } = enumerateStructuredPaths({
    statements: read.statements,
    terminalsByStmt,
    isResult: () => true,
  });
  return Object.fromEntries(
    [...byTerminal].map(([name, paths]) => [name, paths.map(signature)]),
  );
}

const NIL = word("nil");

/** The statements of a body, with nothing asked about. */
export const statementsFor = (body: Body): string[] =>
  listing(statementsOfPaths(body, [], QUESTIONS).statements);

type Listed = {
  readonly [Kind in StructuredStatement["kind"]]: (
    one: Extract<StructuredStatement<string>, { readonly kind: Kind }>,
  ) => string[];
};

const LISTED: Listed = {
  if: ({ condition: test, thenBody, elseBody }) => [
    `if ${test.sourceText}`,
    ...further(thenBody),
    ...(elseBody === null ? [] : ["else", ...further(elseBody)]),
  ],
  switch: ({ groups }) =>
    groups.flatMap(({ condition: test, body }) => [
      test === null ? "default" : `case ${test.sourceText}`,
      ...further(body),
    ]),
  loop: ({ condition: header, body }) => [
    `loop ${header.sourceText}`,
    ...further(body),
  ],
  block: ({ body }) => ["block", ...further(body)],
  try: ({ tryBody, handlers, elseBody, finallyBody }) => [
    "try",
    ...further(tryBody),
    ...handlers.flatMap((steps) => ["handler", ...further(steps)]),
    ...(elseBody === null ? [] : ["otherwise", ...further(elseBody)]),
    ...(finallyBody === null ? [] : ["cleanup", ...further(finallyBody)]),
  ],
  exit: ({ exit, site }) => [
    exit === "leave" && site === undefined ? "ends the round" : exit,
  ],
  opaque: ({ callbacks = [] }) => [
    "step",
    ...callbacks.flatMap((steps) => ["callback", ...further(steps)]),
  ],
};

function listing(statements: StatementBlock<string>): string[] {
  return statements.flatMap((one) => {
    const list = LISTED[one.kind] as (
      one: StructuredStatement<string>,
    ) => string[];
    return list(one);
  });
}

const further = (statements: StatementBlock<string>): string[] =>
  listing(statements).map((line) => `  ${line}`);
