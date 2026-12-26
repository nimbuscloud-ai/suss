/**
 * Counts what's in a body, and names the functions and classes in it.
 *
 * A step or an expression is known by its number, so an edit in another
 * body, a comment or a new line changes no key. An inner body is known by
 * the name it's given, passed or returned under, for the same reason.
 */

import { counted, inKey, NOT_COUNTED } from "./body.js";
import { visitExpression, visitStep, visitTarget, visitTest } from "./visit.js";

import type {
  Body,
  Call,
  ClassValue,
  Expression,
  FunctionValue,
  Parameter,
  Place,
  Step,
  Steps,
  Target,
  Test,
} from "./body.js";
import type { Fragment, Visitor } from "./visit.js";

export interface Numbered {
  readonly parameters: readonly Parameter[];
  readonly returnType: Expression | null;
  readonly steps: Steps;
}

/** The start and the end of everything in a body, by its number, counted from where the body starts. */
export type Offsets = Int32Array;

/**
 * Numbers everything in a body, and tells `name` the key of each function
 * and class directly in it.
 */
export function numberParts(
  { key, kind, startsAt }: Pick<Body, "key" | "kind" | "startsAt">,
  { parameters, returnType, steps }: Numbered,
  name: (inner: Body, key: string) => void,
): Offsets {
  const numbering = new Numbering(
    kind === "file" ? key : `${key}>`,
    startsAt,
    name,
  );
  for (const { type, decorators } of parameters) {
    for (const one of type === null ? decorators : [...decorators, type]) {
      numbering.expression(one);
    }
  }

  if (returnType !== null) {
    numbering.expression(returnType);
  }

  for (const step of steps) {
    numbering.step(step);
  }
  return numbering.offsets();
}

class Numbering implements Visitor {
  private readonly places: number[] = [];
  private readonly timesUsed = new Map<string, number>();
  /** What a function here is called when nothing between says more: the variable it's written to, or the call it's passed to. */
  private called = "";

  constructor(
    private readonly prefix: string,
    private readonly startsAt: number,
    private readonly name: (inner: Body, key: string) => void,
  ) {}

  offsets(): Offsets {
    return Int32Array.from(this.places);
  }

  step(step: Step): void {
    this.count(step);
    this.under(calledIn(step), () => visitStep(step, this));
  }

  expression(expression: Expression): void {
    this.count(expression);
    const visit = EXPRESSIONS_WITH_NAMES[expression.kind];
    if (visit === undefined) {
      visitExpression(expression, this);
      return;
    }
    visit(this, expression as never);
  }

  target(target: Target): void {
    this.count(target);
    visitTarget(target, this);
  }

  test(test: Test): void {
    this.count(test);
    visitTest(test, this);
  }

  fragment(fragment: Fragment): void {
    this.count(fragment);
  }

  call(call: Call): void {
    this.expression(call.callee);
    this.under(joined(this.called, nameOfCall(call)), () => {
      for (const argument of call.args) {
        this.fragment(argument);
        this.expression(argument.value);
      }
    });
  }

  record({ fields }: Extract<Expression, { kind: "record" }>): void {
    for (const field of fields) {
      this.fragment(field);
      if (field.kind === "spread") {
        this.expression(field.value);
        continue;
      }

      const { key, value } = field;
      if (typeof key !== "string") {
        this.expression(key);
      }
      this.under(joined(this.called, shortened(textOf(key))), () =>
        this.expression(value),
      );
    }
  }

  inner(value: FunctionValue | ClassValue): void {
    const name = this.called === "" ? value.kind : this.called;
    const nth = this.timesUsed.get(name) ?? 0;
    this.timesUsed.set(name, nth + 1);
    this.name(value.body, `${this.prefix}${counted(name, nth)}`);
    this.under("", () => visitExpression(value, this));
  }

  private under(called: string, visit: () => void): void {
    const before = this.called;
    this.called = called;
    visit();
    this.called = before;
  }

  private count(place: Place): void {
    const { startsAt, places } = this;
    if (place.number !== NOT_COUNTED) {
      throw new Error(
        `Something from ${place.start} to ${place.end} is in two places of a body, or has a number of its own. Its key starts with ${this.prefix}`,
      );
    }
    (place as { number: number }).number = places.length / 2;
    places.push(place.start - startsAt, place.end - startsAt);
  }
}

/** The expressions that say what a function in them is called. The others leave it as it is. */
const EXPRESSIONS_WITH_NAMES: {
  readonly [Kind in Expression["kind"]]?: (
    numbering: Numbering,
    expression: Extract<Expression, { readonly kind: Kind }>,
  ) => void;
} = {
  call: (numbering, call) => numbering.call(call),
  record: (numbering, record) => numbering.record(record),
  function: (numbering, value) => numbering.inner(value),
  class: (numbering, value) => numbering.inner(value),
};

function calledIn(step: Step): string {
  if (step.kind === "write") {
    return nameOfTarget(step.to);
  }
  return step.kind === "return" ? "return" : "";
}

function nameOfTarget(target: Target): string {
  if (target.kind === "nextPlace" || target.kind === "behind") {
    return "";
  }
  return nameOf(target);
}

/** `orders.list` for a name and its members. Of a chain of calls only the last one counts, so that a new link changes one name. */
function nameOf(expression: Expression): string {
  if (expression.kind === "read") {
    return shortened(expression.variable.name);
  }

  if (expression.kind === "member") {
    return joined(nameOfObject(expression.object), shortened(expression.name));
  }

  if (expression.kind === "element") {
    return joined(
      nameOfObject(expression.object),
      shortened(textOf(expression.index)),
    );
  }
  return expression.kind === "super" ? "super" : "";
}

function nameOfObject(object: Expression): string {
  const read = object.kind === "wait" ? object.for : object;
  if (read.kind !== "call") {
    return nameOf(read);
  }
  const { callee } = read;
  const last =
    callee.kind === "member" ? shortened(callee.name) : nameOf(callee);
  return `${last}${firstTextOf(read)}`;
}

/** `app.get("/users")` */
function nameOfCall(call: Call): string {
  return `${nameOf(call.callee)}${firstTextOf(call)}`;
}

const LONGEST_TEXT = 80;

/** Two names that only differ after the cut are the same here, and are counted. */
function shortened(name: string | null): string {
  return name === null ? "" : inKey(name.slice(0, LONGEST_TEXT));
}

/** The first argument of a call when it's a plain text, since that says which route, test or event a callback is for. */
function firstTextOf({ args: [first] }: Call): string {
  const text = first === undefined ? null : textOf(first.value);
  return text === null
    ? ""
    : `(${JSON.stringify(text.slice(0, LONGEST_TEXT))})`;
}

function textOf(written: string | Expression): string | null {
  if (typeof written === "string") {
    return written;
  }
  return written.kind === "literal" &&
    (written.is === "text" || written.is === "symbol")
    ? written.text
    : null;
}

function joined(before: string, after: string): string {
  return before === "" || after === "" ? before + after : `${before}.${after}`;
}
