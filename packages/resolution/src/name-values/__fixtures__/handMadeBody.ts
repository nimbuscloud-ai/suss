/** Steps and expressions for the tests that write a body by hand. */

import { NOT_COUNTED } from "../../body/body.js";
import { type Contents, MadeBody } from "../../body/madeBody.js";

import type {
  Call,
  Expression,
  FunctionValue,
  Place,
  Step,
  Test,
  Variable,
} from "../../body/body.js";

/** The keys of the reads and writes in a test, by the offset each one gets. */
export const keys: string[] = [];

/** A new offset. With parts, the place goes from the first of them up to it. */
export const place = (key = "", ...parts: readonly Place[]): Place => {
  const end = keys.push(key) - 1;
  const start = Math.min(end, ...parts.map((part) => part.start));
  return { number: NOT_COUNTED, start, end };
};

export const step = (...parts: readonly Place[]) => ({
  ...place("", ...parts),
  isWritten: true,
});

export const read = (
  variable: Variable,
  key = "r",
): Expression & { kind: "read" } => ({
  kind: "read",
  ...place(key),
  variable,
});

export const text = (value: string): Expression => ({
  kind: "literal",
  ...place(),
  is: "text",
  text: value,
});

export const write = (
  variable: Variable,
  key: string,
  value: Expression = text(key),
): Step => {
  const to = read(variable, key);
  return { kind: "write", ...step(value, to), to, value, changesValue: false };
};

export const run = (value: Expression): Step => ({
  kind: "run",
  ...step(value),
  value,
});

export const isTrue = (of: Expression = text("c")): Test => ({
  kind: "isTrue",
  ...place("", of),
  of,
});

export const when = (test: Test, ...steps: Step[]): Step => ({
  kind: "if",
  ...step(test, ...steps),
  test,
  steps,
  otherwise: [],
});

export const sometimes = (...steps: Step[]): Step => when(isTrue(), ...steps);

export const loop = (...steps: Step[]): Step => ({
  kind: "loop",
  ...step(...steps),
  over: null,
  test: isTrue(),
  testsLast: false,
  steps,
  next: [],
});

export const call = (callee: Expression, ...values: Expression[]): Call => ({
  kind: "call",
  ...place("", callee, ...values),
  callee,
  args: values.map((value) => ({
    kind: "position",
    ...place("", value),
    name: null,
    value,
  })),
  constructs: false,
  runs: "now",
  writtenAs: "call",
});

/** What a body in a test has besides its steps. */
export type BodyParts = Partial<
  Pick<MadeBody, "kind" | "starts" | "isAsync"> &
    Pick<Contents, "parameters"> & {
      reads: Variable[];
      writes: Variable[];
    }
>;

export function bodyIn(
  around: MadeBody | string,
  options: BodyParts,
  steps: (body: MadeBody) => Step[],
): MadeBody {
  return new MadeBody({
    kind: options.kind ?? "function",
    startsAt: 0,
    around,
    takesListApart: false,
    starts: options.starts ?? "atTheCall",
    isAsync: options.isAsync ?? false,
    contents: (body) => ({
      receiver: null,
      parameters: options.parameters ?? [],
      returnType: null,
      steps: steps(body),
    }),
  });
}

export const functionIn = (
  around: MadeBody,
  options: BodyParts,
  steps: (body: MadeBody) => Step[],
): FunctionValue => ({
  kind: "function",
  ...place(),
  body: bodyIn(around, options, steps),
  runsOn: "call",
  reads: options.reads ?? [],
  writes: options.writes ?? [],
});

export const giveBack = (from: MadeBody): Step => ({
  kind: "return",
  ...step(),
  values: [text("done")],
  results: [],
  from,
});
