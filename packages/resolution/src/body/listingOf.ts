/**
 * Prints a body the way the README beside this file lists one, for tests. A step nobody wrote starts with `~`, and `t1` is the first
 * variable nobody wrote.
 */

import type {
  Argument,
  Block,
  Body,
  Call,
  Expression,
  Handler,
  Parameter,
  Step,
  Steps,
  Target,
  Test,
  Variable,
} from "./body.js";

type OfKind<T extends { kind: string }, K extends T["kind"]> = Extract<
  T,
  { kind: K }
>;

type Printed<T extends { kind: string }, Text> = {
  readonly [K in T["kind"]]: (one: OfKind<T, K>) => Text;
};

const BEFORE_A_CALL: Record<Call["writtenAs"], string> = {
  call: "",
  decorator: "@",
  element: "element ",
  template: "template ",
};

/** The steps of a body, with the bodies written in it further in. */
export function listingOf(body: Body): string {
  return new Listing().body(body).join("\n");
}

class Listing {
  private readonly blocks = new Map<Block, string>();
  /** The bodies in the step being printed. Their steps come after it. */
  private inner: Body[] = [];

  body(body: Body): string[] {
    return this.steps(body.steps);
  }

  private steps(steps: Steps): string[] {
    return steps.flatMap((step) => {
      const outer = this.inner;
      this.inner = [];
      const [first = "", ...others] = this.step(step);
      const inner = this.inner.flatMap((body) => [
        `    ${this.firstLine(body)}`,
        ...indented(indented(indented(this.body(body)))),
      ]);
      this.inner = outer;
      return [`${step.isWritten ? "  " : "~ "}${first}`, ...inner, ...others];
    });
  }

  private firstLine({ kind, parameters, returnType, starts, isAsync }: Body) {
    const given = parameters.map((one) => this.parameter(one)).join(", ");
    return [
      kind === "class" ? "class" : `function (${given})`,
      ...(returnType === null ? [] : [`-> ${this.value(returnType)}`]),
      ...(starts === "atTheCall" ? [] : [starts]),
      ...(isAsync ? ["async"] : []),
    ].join(" ");
  }

  private parameter({ variable, takes, position, type }: Parameter): string {
    const typed = type === null ? "" : `: ${this.value(type)}`;
    return `${this.name(variable)}${typed} by ${takes}${position === null ? "" : ` ${position}`}`;
  }

  private step(step: Step): string[] {
    const print = this.stepKinds[step.kind] as (step: Step) => string[];
    return print(step);
  }

  private readonly stepKinds: Printed<Step, string[]> = {
    declare: ({ variable, type }) => [
      `declare ${this.name(variable)}${type === null ? "" : `: ${this.value(type)}`}`,
    ],
    write: ({ to, value, changesValue }) => [
      `write ${this.target(to)} = ${this.value(value)}${changesValue ? ", which changes the value" : ""}`,
    ],
    unset: ({ what }) => [`unset ${this.target(what)}`],
    run: ({ value }) => [`run ${this.value(value)}`],
    if: ({ test, steps, otherwise }) => [
      `if ${this.test(test)}`,
      ...indented(this.steps(steps)),
      ...(otherwise.length === 0
        ? []
        : ["  otherwise", ...indented(this.steps(otherwise))]),
    ],
    switch: ({ arms }) => [
      "switch",
      ...arms.flatMap(({ before, test, takes, guard, steps, falls }) => [
        ...indented(this.steps(before)),
        `    ${test === null ? "whatever is left" : `when ${this.test(test)}`}`,
        ...indented(indented(this.steps(takes))),
        ...(guard === null ? [] : [`      and ${this.test(guard)}`]),
        ...indented(indented(this.steps(steps))),
        ...(falls ? ["      and on into the next arm"] : []),
      ]),
    ],
    loop: ({ over, test, testsLast, steps, next }) => [
      `loop${over === null ? "" : ` over ${this.value(over)}`}${test === null ? "" : ` while ${this.test(test)}${testsLast ? ", asked last" : ""}`}`,
      ...indented(this.steps(steps)),
      ...(next.length === 0
        ? []
        : ["  after each round", ...indented(this.steps(next))]),
    ],
    block: (block) => {
      const name = String.fromCharCode(65 + this.blocks.size);
      this.blocks.set(block, name);
      return [`block ${name}`, ...indented(this.steps(block.steps))];
    },
    leave: ({ block }) => [`leave ${this.blocks.get(block)}`],
    return: ({ values }) => [
      `return ${values.map((one) => this.value(one)).join(", ")}`,
    ],
    throw: ({ value, cause }) => [
      `throw ${this.value(value)}${cause === null ? "" : ` because of ${this.value(cause)}`}`,
    ],
    try: ({ steps, handlers, otherwise, cleanup }) => [
      "try",
      ...indented(this.steps(steps)),
      ...handlers.flatMap((one) => [
        `  handler for ${this.taken(one)}`,
        ...indented(this.steps(one.steps)),
      ]),
      ...(otherwise.length === 0
        ? []
        : ["  otherwise", ...indented(this.steps(otherwise))]),
      ...(cleanup.length === 0
        ? []
        : ["  cleanup", ...indented(this.steps(cleanup))]),
    ],
    giveOut: ({ value, each, into }) => [
      `give out ${each ? "each of " : ""}${this.value(value)}${into === null ? "" : `, into ${this.name(into)}`}`,
    ],
    unknown: ({ steps }) => ["unknown", ...indented(this.steps(steps))],
  };

  private taken({ takes }: Handler): string {
    if (takes.kind === "every") {
      return "every error";
    }
    return takes.kind === "classes"
      ? this.values(takes.classes)
      : `what ${this.value(takes.object)} decides`;
  }

  private values(values: readonly Expression[]): string {
    return values.map((one) => this.value(one)).join(", ");
  }

  private value(expression: Expression): string {
    const print = this.expressionKinds[expression.kind] as (
      expression: Expression,
    ) => string;
    return print(expression);
  }

  private readonly expressionKinds: Printed<Expression, string> = {
    literal: ({ is, text }) => (is === "text" ? JSON.stringify(text) : text),
    template: ({ parts }) =>
      `\`${parts.map((part) => (typeof part === "string" ? part : `{${this.value(part)}}`)).join("")}\``,
    read: ({ variable }) => this.name(variable),
    member: ({ object, name }) => `${this.value(object)}.${name}`,
    element: ({ object, index }) =>
      `${this.value(object)}[${this.value(index)}]`,
    super: ({ after }) =>
      after === null ? "super" : `super after ${this.value(after)}`,
    behind: ({ reference }) => `*${this.value(reference)}`,
    reference: ({ to }) => `&${this.target(to)}`,
    part: ({ of, at }) => `${this.value(of)} part ${at}`,
    item: ({ isKey }) => (isKey ? "key of the item" : "item"),
    list: ({ is, items }) =>
      `${is === "list" ? "" : `${is} `}[${items.map((one) => (one.kind === "spread" ? `...${this.value(one.value)}` : this.value(one))).join(", ")}]`,
    record: ({ fields }) =>
      `{${fields.map((one) => (one.kind === "spread" ? `...${this.value(one.value)}` : `${this.word(one.key)}: ${this.value(one.value)}`)).join(", ")}}`,
    rest: ({ of, without }) =>
      `${this.value(of)} without ${"keys" in without ? without.keys.map((key) => this.word(key)).join(", ") : `${without.atTheStart} and ${without.atTheEnd}`}`,
    call: ({ callee, args, constructs, writtenAs }) =>
      `${BEFORE_A_CALL[writtenAs]}${constructs ? "new " : ""}${this.value(callee)}(${args.map((one) => this.argument(one)).join(", ")})`,
    operator: ({ operator, operands }) => {
      const [left, right, ...others] = operands;
      return left === undefined || right === undefined || others.length > 0
        ? `${operator}(${this.values(operands)})`
        : `(${this.value(left)} ${operator} ${this.value(right)})`;
    },
    test: ({ test }) => `(${this.test(test)})`,
    wait: (wait) => `wait ${this.value(wait.for)}`,
    function: ({ body, runsOn }) => {
      this.inner.push(body);
      return runsOn === "call" ? "function" : `function for a ${runsOn}`;
    },
    class: ({ body, bases }) => {
      this.inner.push(body);
      return `class(${this.values(bases)})`;
    },
    import: ({ from, name }) =>
      `import ${name === null ? "" : `${name} of `}${from}`,
    caught: () => "caught",
    unknown: ({ parts }) => `unknown(${this.values(parts)})`,
  };

  private word(key: string | Expression): string {
    return typeof key === "string" ? key : `[${this.value(key)}]`;
  }

  private argument({ kind, name, value }: Argument): string {
    const before = { position: "", name: `${name}=`, list: "*", names: "**" };
    return `${kind === "block" ? "&" : before[kind]}${this.value(value)}`;
  }

  private target(target: Target): string {
    return target.kind === "nextPlace"
      ? `next place of ${this.value(target.of)}`
      : this.value(target);
  }

  private test(test: Test): string {
    const print = this.testKinds[test.kind] as (test: Test) => string;
    return print(test);
  }

  private readonly testKinds: Printed<Test, string> = {
    isTrue: ({ of }) => `${this.value(of)} is true`,
    isNothing: ({ of }) => `${this.value(of)} is nothing`,
    isLeftOut: ({ of }) => `${this.name(of)} is left out`,
    isEmpty: ({ of }) => `${this.value(of)} is empty`,
    isEqual: ({ of, to }) => `${this.value(of)} equals ${this.value(to)}`,
    compare: ({ operator, of, to }) =>
      `${this.value(of)} ${operator} ${this.value(to)}`,
    isOneOf: ({ of, values }) =>
      `${this.value(of)} is one of ${this.values(values)}`,
    isIn: ({ of, collection }) =>
      `${this.value(of)} is in ${this.value(collection)}`,
    isA: ({ of, classes }) =>
      `${this.value(of)} is a ${classes.map((one) => this.value(one)).join(" or ")}`,
    isVariant: ({ of, variant }) =>
      `${this.value(of)} is variant ${this.value(variant)}`,
    fits: ({ of, pattern }) => `${this.value(of)} fits ${this.value(pattern)}`,
    hasKey: ({ of, key }) => `${this.value(of)} has key ${this.value(key)}`,
    not: ({ test }) => `not ${this.test(test)}`,
    every: ({ tests }) =>
      `(${tests.map((one) => this.test(one)).join(" and ")})`,
    some: ({ tests }) => `(${tests.map((one) => this.test(one)).join(" or ")})`,
    either: () => "either",
  };

  private name({ name, nth }: Variable): string {
    return name ?? `t${nth + 1}`;
  }
}

const indented = (lines: readonly string[]): string[] =>
  lines.map((line) => `  ${line}`);
