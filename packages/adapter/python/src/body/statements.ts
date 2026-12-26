/** The steps each Python statement makes. */

import { added, at, Exit, isTrue, written } from "@suss/resolution/body";

import { children, field, fields } from "../ast.js";
import { exceptClausesOf } from "../handlers.js";
import { expressionOf, giveOut, isExpression, itemOf } from "./expressions.js";
import {
  callFunction,
  classValue,
  functionValue,
  passed,
} from "./functions.js";
import { KINDS } from "./kinds.js";
import { hasWord, type Making, partsOf, type Syntax } from "./making.js";
import { allOf, fitOf, fitOfSequence } from "./patterns.js";
import { assign, targetOf } from "./targets.js";
import { testOf } from "./tests.js";

import type {
  Arm,
  Expression,
  Handler,
  Read,
  Step,
  Takes,
  Test,
  Try,
} from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

type Kind = (typeof KINDS)["statements"][number];

type ReadsStatement = (node: PyNode, making: Making) => void;

export const PYTHON: Syntax = {
  statement,
  expression: expressionOf,
  test: testOf,
};

function statement(node: PyNode, making: Making): void {
  const read = STATEMENTS[node.type as Kind] as ReadsStatement | undefined;
  if (read !== undefined) {
    read(node, making);
    return;
  }
  if (!NOTHING.has(node.type)) {
    mayRun(node, making);
  }
}

const NOTHING: ReadonlySet<string> = new Set(KINDS.nothing);

const STATEMENTS: Readonly<Record<Kind, ReadsStatement>> = {
  expression_statement: (node, making) => {
    for (const part of partsOf(node)) {
      runOnly(part, making);
    }
  },
  assignment,
  augmented_assignment: changeInPlace,
  delete_statement: (node, making) => {
    for (const part of partsOf(node)) {
      takeAway(part, making);
    }
  },
  type_alias_statement: (node, making) => {
    const name = field(node, "left")?.descendantsOfType("identifier")[0];
    const value = field(node, "right");
    if (name !== undefined && value !== null) {
      assign(name, making.withoutSteps(value), written(node), making);
    }
  },
  import_statement: imports,
  import_from_statement: imports,

  function_definition: (node, making) => define(node, node, making),
  class_definition: (node, making) => define(node, node, making),
  decorated_definition: (node, making) => {
    const definition = field(node, "definition");
    if (definition !== null) {
      define(definition, node, making);
    }
  },

  if_statement: (node, making) => {
    const alternatives = fields(node, "alternative");
    branch(node, alternatives, making);
  },
  match_statement: match,
  // The `AssertionError` it raises isn't one of the steps.
  assert_statement: (node, making) => {
    for (const part of partsOf(node)) {
      runOnly(part, making);
    }
  },

  for_statement: forEach,
  while_statement: repeat,
  break_statement: (node, making) => making.leaveLoop("breaks", node),
  continue_statement: (node, making) => making.leaveLoop("continues", node),

  return_statement: (node, making) => {
    const [value] = partsOf(node);
    making.push({
      kind: "return",
      ...written(node),
      values: [value === undefined ? none(node) : making.expression(value)],
      results: [],
      from: making.scope.body,
    });
  },
  raise_statement: raise,
  try_statement: attempt,
  with_statement: (node, making) => {
    const items = partsOf(node)
      .filter(({ type }) => type === "with_clause")
      .flatMap(partsOf);
    withItems(node, items, making);
  },
};

export const none = (node: PyNode): Expression => ({
  kind: "literal",
  ...at(node),
  is: "nothing",
  text: "None",
});

// ---------------------------------------------------------------------------
// Expressions and writes
// ---------------------------------------------------------------------------

/** A docstring and `...` do nothing. */
function runOnly(node: PyNode, making: Making): void {
  if (node.type in STATEMENTS) {
    statement(node, making);
    return;
  }
  if (node.type === "yield") {
    giveOut(node, making, null);
    return;
  }
  const value = making.expression(node);
  if (value.kind !== "literal" && value.kind !== "read") {
    making.push({ kind: "run", ...written(node), value });
    return;
  }
  if (value.kind === "read" && value.variable.name !== null) {
    making.push({ kind: "run", ...written(node), value });
  }
}

/** `first = second = make()` writes the same value to each, from left to right. */
function assignment(node: PyNode, making: Making): void {
  const targets: PyNode[] = [];
  let value: PyNode | null = node;
  while (value?.type === "assignment") {
    const target = field(value, "left");
    if (target !== null) {
      targets.push(target);
    }
    value = field(value, "right");
  }
  const [only, ...others] = targets;
  const type = field(node, "type");
  if (type !== null && only !== undefined) {
    declareWith(type, only, value !== null, making);
  }
  if (value === null || only === undefined) {
    return;
  }

  const given = making.expression(value);
  if (others.length === 0) {
    assign(only, given, written(node), making);
    return;
  }
  const read = making.readable(given);
  for (const target of targets) {
    assign(target, read(), written(node), making);
  }
}

/**
 * `total: int = 0` says the type of a variable. Only the first write to it
 * can be a declaration, because a later one, or one in a loop, would take
 * away the value the variable already has.
 */
function declareWith(
  type: PyNode,
  target: PyNode,
  hasValue: boolean,
  making: Making,
): void {
  const { scope } = making;
  const variable = scope.names.get(target.text);
  const isFirst = scope.startsAt.get(target.text) === target.startIndex;
  if (target.type !== "identifier" || variable === undefined || !isFirst) {
    return;
  }
  if (!making.isInLoop) {
    making.push({
      kind: "declare",
      ...(hasValue ? added(target) : written(target)),
      variable,
      type: making.withoutSteps(type),
    });
  }
}

/** `rows += [2]` changes the list itself, for everybody who has it. */
function changeInPlace(node: PyNode, making: Making): void {
  const left = field(node, "left");
  const right = field(node, "right");
  if (left === null || right === null) {
    return;
  }
  const { to, read } = readAndWrite(left, making);
  const operator = field(node, "operator")?.type.replace(/=$/, "") ?? "";
  const [before, change] = making.eachInOrder([
    read,
    () => making.expression(right),
  ]);
  making.push({
    kind: "write",
    ...written(node),
    to: to(),
    value: {
      kind: "operator",
      ...at(node),
      operator,
      operands: [before as Expression, change as Expression],
    },
    changesValue: true,
  });
}

/** What `rows[at] += 1` reads and writes. The object and the key run once. */
function readAndWrite(
  target: PyNode,
  making: Making,
): {
  readonly to: () => ReturnType<typeof targetOf>;
  readonly read: () => Expression;
} {
  if (target.type === "identifier") {
    return {
      to: () => targetOf(target, making),
      read: () => making.expression(target),
    };
  }
  const place = targetOf(target, making);
  if (place.kind === "member") {
    const object = making.readable(place.object);
    const again = () => ({ ...place, object: object() });
    return { to: again, read: again };
  }
  if (place.kind === "element") {
    const object = making.readable(place.object);
    const index = making.readable(place.index);
    const again = () => ({ ...place, object: object(), index: index() });
    return { to: again, read: again };
  }
  return {
    to: () => place,
    read: () => ({ kind: "unknown", ...at(target), parts: [] }),
  };
}

function takeAway(target: PyNode, making: Making): void {
  if (target.type === "expression_list" || target.type === "tuple") {
    for (const part of partsOf(target)) {
      takeAway(part, making);
    }
    return;
  }
  making.push({
    kind: "unset",
    ...written(target),
    what: targetOf(target, making),
  });
}

/** `import a.b` gives `a` a value, and loads both. */
function imports(node: PyNode, making: Making): void {
  const module = field(node, "module_name")?.text ?? null;
  for (const one of fields(node, "name")) {
    const path = field(one, "name") ?? one;
    const alias = field(one, "alias");
    const [first] = children(path);
    const name = alias ?? first;
    if (name === undefined) {
      continue;
    }
    const isWhole = module === null && alias === null;
    assign(
      name,
      {
        kind: "import",
        ...at(path),
        from: module ?? (isWhole ? name.text : path.text),
        name: module === null ? null : path.text,
      },
      written(node),
      making,
    );
    if (isWhole && name.text !== path.text) {
      load(node, path.text, making);
    }
  }
  if (partsOf(node).some(({ type }) => type === "wildcard_import")) {
    load(node, module ?? "", making);
  }
}

/** A module that runs, without a name for it. */
function load(node: PyNode, from: string, making: Making): void {
  making.push({
    kind: "run",
    ...added(node),
    value: { kind: "import", ...at(node), from, name: null },
  });
}

/** `@router.get("/orders")` is called with the function, and what it gives back gets the name. */
function define(node: PyNode, statement: PyNode, making: Making): void {
  const name = field(node, "name");
  if (name === null) {
    return;
  }
  const decorators = partsOf(statement).filter(
    ({ type }) => type === "decorator",
  );
  const make = node.type === "class_definition" ? classValue : functionValue;
  const values = making.eachInOrder([
    ...decorators.map((one) => () => {
      const [value] = partsOf(one);
      return value === undefined ? none(one) : making.expression(value);
    }),
    () => make(node, making),
  ]);
  const defined = values.pop() as Expression;
  const value = values.reduceRight(
    (inner, decorator, index) =>
      callFunction(
        decorators[index] as PyNode,
        decorator,
        [passed(node, inner)],
        "decorator",
      ),
    defined,
  );
  assign(name, value, written(statement), making);
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

/** An `if` or an `elif`, with the ones after it. */
function branch(
  node: PyNode,
  [next, ...others]: readonly PyNode[],
  making: Making,
): void {
  const condition = field(node, "condition");
  if (condition === null) {
    mayRun(node, making);
    return;
  }
  const isElse = next?.type === "else_clause";
  making.push({
    kind: "if",
    ...written(node),
    test: making.test(condition),
    steps: making.block(field(node, "consequence")),
    otherwise: isElse
      ? making.block(field(next, "body"))
      : making.steps(() => {
          if (next !== undefined) {
            branch(next, others, making);
          }
        }),
  });
}

function match(node: PyNode, making: Making): void {
  const subjects = fields(node, "subject");
  const values = making.inOrder(subjects);
  const [only] = values;
  if (only === undefined) {
    return;
  }
  const subject = making.readable(
    values.length === 1 && !hasWord(node, ",")
      ? only
      : {
          kind: "list",
          number: only.number,
          start: only.start,
          end: values.at(-1)?.end ?? only.end,
          is: "tuple",
          items: values,
        },
  );
  making.push({
    kind: "switch",
    ...written(node),
    arms: partsOf(field(node, "body"))
      .filter(({ type }) => type === "case_clause")
      .map((clause) => armOf(clause, subject, making)),
  });
}

/** A pattern gives its names their values before the guard runs, and they keep them when it says no. */
function armOf(clause: PyNode, subject: () => Read, making: Making): Arm {
  const patterns = partsOf(clause).filter(
    ({ type }) => type === "case_pattern",
  );
  const [only = clause, ...others] = patterns;
  // `case first, second:` has the same patterns as `case (first, second):`.
  const fit =
    others.length === 0
      ? fitOf(only, subject, making)
      : fitOfSequence(clause, patterns, subject, making);
  const [condition] = partsOf(field(clause, "guard"));
  const guard =
    condition === undefined ? null : making.apart(() => making.test(condition));
  const test = allOf(only, fit.tests);
  return {
    ...at(clause),
    before: [],
    // `case found if found.ok` may still say no, so it isn't what takes the rest.
    test: test === null && guard !== null ? always(only) : test,
    takes: [...fit.takes, ...(guard?.steps ?? [])],
    guard: guard?.value ?? null,
    steps: making.block(field(clause, "consequence")),
    falls: false,
  };
}

const always = (node: PyNode): Test =>
  isTrue(at(node), {
    kind: "literal",
    ...at(node),
    is: "boolean",
    text: "true",
  });

// ---------------------------------------------------------------------------
// Loops
// ---------------------------------------------------------------------------

function forEach(node: PyNode, making: Making): void {
  const left = field(node, "left");
  const right = field(node, "right");
  if (left === null || right === null) {
    mayRun(node, making);
    return;
  }
  const over = making.expression(right);
  const breaks = new Exit(at(node));
  const continues = new Exit(at(node));
  const next = making.steps(() =>
    assign(left, itemOf(node, left), written(left), making),
  );
  const round = making.inLoop({ breaks, continues }, () =>
    making.push(...making.block(field(node, "body"))),
  );
  const loop: Step = {
    kind: "loop",
    ...written(withoutElse(node)),
    over,
    test: null,
    testsLast: false,
    steps: [...next, ...continues.around(round)],
    next: [],
  };
  making.push(...breaks.around([loop, ...otherwiseOf(node, making)]));
}

/** A test that needs steps runs at the start of each round, and leaves the loop when it's false. */
function repeat(node: PyNode, making: Making): void {
  const condition = field(node, "condition");
  const breaks = new Exit(at(node));
  const continues = new Exit(at(node));
  const ends = new Exit(at(node));
  const { steps, value: test } =
    condition === null || isAlwaysTrue(condition)
      ? { steps: [], value: null }
      : making.apart(() => making.test(condition));
  const round = making.inLoop({ breaks, continues }, () =>
    making.push(...making.block(field(node, "body"))),
  );
  const check: Step[] =
    condition === null || test === null || steps.length === 0
      ? []
      : [
          ...steps,
          {
            kind: "if",
            ...added(condition),
            test,
            steps: [],
            otherwise: [ends.leave(added(condition))],
          },
        ];
  const loop: Step = {
    kind: "loop",
    ...written(withoutElse(node)),
    over: null,
    test: steps.length === 0 ? test : null,
    testsLast: false,
    steps: [...check, ...continues.around(round)],
    next: [],
  };
  making.push(
    ...breaks.around([...ends.around([loop]), ...otherwiseOf(node, making)]),
  );
}

const isAlwaysTrue = ({ type, text }: PyNode): boolean =>
  type === "true" || (type === "integer" && /[1-9]/.test(text));

/** The part of a loop that repeats, which is where its step is written. */
export const withoutElse = (loop: PyNode) => ({
  startIndex: loop.startIndex,
  endIndex: field(loop, "body")?.endIndex ?? loop.endIndex,
});

/** The `else` of a loop runs once the loop ends by itself, and not after a `break`. */
const otherwiseOf = (loop: PyNode, making: Making): Step[] => {
  const alternative = field(loop, "alternative");
  return alternative === null ? [] : making.block(field(alternative, "body"));
};

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** `raise` with no value throws the error that is being handled. */
function raise(node: PyNode, making: Making): void {
  const cause = field(node, "cause");
  const [value] = partsOf(node).filter(({ id }) => id !== cause?.id);
  const [thrown, from] = making.inOrder([
    ...(value === undefined ? [] : [value]),
    ...(cause === null ? [] : [cause]),
  ]);
  making.push({
    kind: "throw",
    ...written(node),
    value: thrown ?? caught(node),
    cause: from ?? null,
  });
}

const caught = (node: PyNode): Expression => ({
  kind: "caught",
  ...at(node),
  stops: false,
});

function attempt(node: PyNode, making: Making): void {
  const clauses = partsOf(node);
  const handled = exceptClausesOf(node);
  const taken = handled.map((clause) =>
    making.apart(() => classesOf(clause, making)),
  );
  // A class that needs steps of its own has no place in a handler.
  if (taken.some(({ steps }) => steps.length > 0)) {
    mayRun(node, making);
    return;
  }
  const last = (type: string): PyNode | undefined =>
    partsOf(clauses.find((clause) => clause.type === type)).at(-1);
  const handlers = handled.map(
    (clause, index) => () =>
      handlerOf(clause, taken[index]?.value ?? { kind: "every" }, making),
  );
  const [first, ...later] = handled.some(isForGroups)
    ? handlers.map((one) => [one])
    : [handlers];
  let tried: Try = {
    kind: "try",
    ...written(node),
    steps: making.block(field(node, "body")),
    handlers: (first ?? []).map((handler) => handler()),
    otherwise: making.block(last("else_clause")),
    cleanup: [],
  };
  for (const made of later) {
    tried = {
      ...tried,
      steps: [{ ...tried, isWritten: false }],
      handlers: made.map((handler) => handler()),
      otherwise: [],
    };
  }
  making.push({ ...tried, cleanup: making.block(last("finally_clause")) });
}

/** One error can run several `except*`, so each is a `try` around the one before it. */
const isForGroups = ({ type }: PyNode): boolean =>
  type === "except_group_clause";

/** `KeyError` and `error` in `except KeyError as error`. */
function caughtAs(clause: PyNode): {
  readonly classes: PyNode | null;
  readonly name: PyNode | null;
} {
  const [value] = partsOf(clause).filter(({ type }) => type !== "block");
  if (value?.type !== "as_pattern") {
    return { classes: value ?? null, name: null };
  }
  return {
    classes: partsOf(value)[0] ?? null,
    name: partsOf(field(value, "alias"))[0] ?? null,
  };
}

function classesOf(clause: PyNode, making: Making): Takes {
  const { classes } = caughtAs(clause);
  if (classes === null) {
    return { kind: "every" };
  }
  return {
    kind: "classes",
    classes: making.inOrder(
      classes.type === "tuple" ? partsOf(classes) : [classes],
    ),
  };
}

/** The error has a name only until the handler ends. */
function handlerOf(clause: PyNode, takes: Takes, making: Making): Handler {
  const { name } = caughtAs(clause);
  return {
    ...at(clause),
    takes,
    steps: making.steps(() => {
      if (name !== null) {
        assign(name, caught(name), written(name), making);
      }
      making.push(...making.block(partsOf(clause).at(-1)));
      if (name !== null) {
        making.push({
          kind: "unset",
          ...added(name),
          what: targetOf(name, making),
        });
      }
    }),
  };
}

/**
 * `with open(path) as file:`. Whether an error in the body goes on is up
 * to what `__exit__` gives back.
 */
function withItems(
  node: PyNode,
  [item, ...others]: readonly PyNode[],
  making: Making,
): void {
  if (item === undefined) {
    making.push(...making.block(field(node, "body")));
    return;
  }
  const value = field(item, "value") ?? item;
  const target = value.type === "as_pattern" ? field(value, "alias") : null;
  const opened = target === null ? value : (partsOf(value)[0] ?? value);
  const object = making.readable(making.expression(opened));
  const isAsync = hasWord(node, "async");
  const method = (name: string): Expression => {
    const called = callFunction(
      opened,
      {
        kind: "member",
        ...at(opened),
        object: object(),
        name: isAsync ? `__a${name}__` : `__${name}__`,
      },
      [],
    );
    return isAsync ? { kind: "wait", ...at(opened), for: called } : called;
  };
  const entered = making.readable(method("enter"));
  making.push({
    kind: "try",
    ...added({ startIndex: item.startIndex, endIndex: node.endIndex }),
    steps: making.steps(() => {
      if (target !== null) {
        assign(target, entered(), written(item), making);
      }
      withItems(node, others, making);
    }),
    handlers: [
      {
        ...at(item),
        takes: { kind: "decidedBy", object: object() },
        steps: [],
      },
    ],
    otherwise: [],
    // It runs where the `with` ends, and not where the object is made.
    cleanup: [
      {
        kind: "run",
        ...added({ startIndex: node.endIndex, endIndex: node.endIndex }),
        value: method("exit"),
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// What a body doesn't know
// ---------------------------------------------------------------------------

/** Syntax without steps of its own. Any part of it may run, any number of times. */
function mayRun(node: PyNode, making: Making): void {
  making.push({
    kind: "unknown",
    ...written(node),
    steps: making.steps(() => anyOf(node, making)),
  });
}

function anyOf(node: PyNode, making: Making): void {
  for (const part of partsOf(node)) {
    if (part.type in STATEMENTS) {
      statement(part, making);
      continue;
    }
    if (part.type === "as_pattern") {
      const { classes, name } = caughtAs(node);
      if (classes !== null) {
        runOnly(classes, making);
      }
      if (name !== null) {
        assign(name, caught(name), written(name), making);
      }
      continue;
    }
    if (isExpression(part)) {
      runOnly(part, making);
      continue;
    }
    anyOf(part, making);
  }
}
