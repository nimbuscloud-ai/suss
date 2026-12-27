/**
 * A tiny language for the engine's own tests. Each node is a plain
 * object whose `shape` is the lowered form, and `module()` fills in the
 * parent links. The rows cover `+`, `===`, `!`, a few array and string
 * methods and five callees, enough to exercise every path through it.
 */

import { numberWithPoint } from "./constantText.js";
import {
  type Element,
  type Expression,
  expressionBodyOf,
  type Field,
  type FunctionShape,
  type Handler,
  type Lowering,
  listsOfTry,
  type Parameter,
  parameter,
  type Row,
  type Site,
  type Statement,
  statementsOf,
  type TemplatePart,
  type Try,
  type WritesBehind,
} from "./language.js";
import {
  appended,
  equals,
  extended,
  fallbackRow,
  joined,
  negationRow,
  plus,
  stripped,
  takesLeftWhenFalse,
} from "./operations.js";
import {
  everyOption,
  opposite,
  stringIsEmpty,
  truthinessFrom,
} from "./truthiness.js";
import {
  concat,
  constant,
  hole,
  record as recordValue,
  text,
  type Value,
} from "./value.js";

import type { ConstantText } from "./constantText.js";

/** The test language writes `none` for a missing value, which no language does, and keeps a float's point. */
export const testConstantText: ConstantText = {
  null: "none",
  undefined: "none",
  true: "true",
  false: "false",
  number: numberWithPoint,
};

/** The test language counts values as true the way JavaScript does. */
export const testTruthiness = truthinessFrom({
  constant: ({ options }) => everyOption(options, Boolean),
  string: (value) => opposite(stringIsEmpty(value)),
  sequence: () => true,
  unbounded: () => true,
  record: () => true,
  hole: () => null,
  ref: () => null,
  deferred: () => null,
});

export interface TestNode {
  shape: Expression<TestNode> | Statement<TestNode>;
  parent: TestNode | null;
  /** For a function node: its parameters and body. */
  fn?: FunctionShape<TestNode>;
  /** For a module: its statements. */
  moduleBody?: TestNode[];
  /** Set on a name node to say what it resolves to elsewhere. */
  writtenTo?: TestNode;
  /** Set on a read of a name written more than once, the way an adapter would. */
  behind?: WritesBehind<TestNode>;
  /** Set on a read to say which function or module the name belongs to. */
  owner?: TestNode;
  /** Set on a call node to say which function it calls. */
  calls?: TestNode;
  /** Set on a call node the engine can't follow that only reads what it is given. */
  leavesArgumentsAlone?: boolean;
  /** Set on a spread to say which fields its declared type allows. */
  spreadFields?: string[];
  /** Set on a throw to say which class its error has. */
  throwsClass?: string;
  /** Set on a read to say what its declared type limits it to. */
  declared?: Value;
  mutatedNames?: string[];
  /** On a root: the names it writes more than once, which a sound run reads as holes. */
  reboundNames?: string[];
  freeNames?: string[];
}

function node(
  shape: Expression<TestNode> | Statement<TestNode>,
  extra: Partial<TestNode> = {},
): TestNode {
  return { shape, parent: null, ...extra };
}

export const lit = (value: string | number | boolean | null): TestNode =>
  node({ kind: "literal", value });
export const floatLit = (value: number): TestNode =>
  node({ kind: "literal", value, isFloat: true });
export const name = (text: string, writtenTo?: TestNode): TestNode =>
  node({ kind: "name", text }, writtenTo === undefined ? {} : { writtenTo });
export const member = (object: TestNode, field: string): TestNode =>
  node({ kind: "member", object, name: field });
export const element = (object: TestNode, index: TestNode): TestNode =>
  node({ kind: "element", object, index });
export const array = (
  ...items: (TestNode | { spread: TestNode })[]
): TestNode =>
  node({
    kind: "array",
    items: items.map(
      (item): Element<TestNode> =>
        "spread" in item
          ? { kind: "spread", node: item.spread }
          : { kind: "value", node: item },
    ),
  });
export const record = (
  fields: Record<string, TestNode> | { spread: TestNode }[],
): TestNode =>
  node({
    kind: "record",
    fields: Array.isArray(fields)
      ? fields.map(
          (entry): Field<TestNode> => ({
            kind: "spread",
            node: entry.spread,
          }),
        )
      : Object.entries(fields).map(
          ([key, value]): Field<TestNode> => ({
            kind: "field",
            name: key,
            value,
          }),
        ),
  });
/** A record whose fields and spreads come in the order given. */
export const fieldsInOrder = (
  ...entries: ({ spread: TestNode } | [string, TestNode])[]
): TestNode =>
  node({
    kind: "record",
    fields: entries.map(
      (entry): Field<TestNode> =>
        Array.isArray(entry)
          ? { kind: "field", name: entry[0], value: entry[1] }
          : { kind: "spread", node: entry.spread },
    ),
  });
export const template = (
  ...parts: (string | TestNode | TemplatePart<TestNode>)[]
): TestNode =>
  node({
    kind: "template",
    parts: parts.map((part) => {
      if (typeof part === "string") {
        return { text: part };
      }
      return "shape" in part ? { expression: part } : part;
    }),
  });
export const op = (operator: string, ...operands: TestNode[]): TestNode =>
  node({ kind: "operator", operator, operands });
export const cond = (
  condition: TestNode,
  whenTrue: TestNode,
  whenFalse: TestNode,
): TestNode => node({ kind: "conditional", condition, whenTrue, whenFalse });
export const computedRecord = (
  entries: [TestNode, TestNode][],
  spread?: TestNode,
): TestNode =>
  node({
    kind: "record",
    fields: [
      ...entries.map(
        ([key, value]): Field<TestNode> => ({
          kind: "computed",
          name: key,
          value,
        }),
      ),
      ...(spread === undefined
        ? []
        : [{ kind: "spread", node: spread } as Field<TestNode>]),
    ],
  });
export const call = (
  receiver: TestNode | null,
  method: string | null,
  args: (
    | TestNode
    | { spread: TestNode }
    | { named: string; node: TestNode }
  )[] = [],
  extra: Partial<TestNode> & {
    origin?: { module: string; name: string };
    constructs?: boolean;
    spreadsNames?: TestNode[];
  } = {},
): TestNode => {
  const { origin, constructs, spreadsNames, ...rest } = extra;
  return node(
    {
      kind: "call",
      callee: {
        receiver,
        name: method,
        origin: () => origin ?? null,
      },
      args: args.map((arg): Element<TestNode> => {
        if ("spread" in arg) {
          return { kind: "spread", node: arg.spread };
        }
        if ("named" in arg) {
          return { kind: "named", name: arg.named, node: arg.node };
        }
        return { kind: "value", node: arg };
      }),
      constructs: constructs ?? false,
      ...(spreadsNames === undefined ? {} : { leavesOut: true, spreadsNames }),
    },
    rest,
  );
};
export const fn = (
  parameterList: (string | Parameter<TestNode>)[],
  body: TestNode[] | TestNode,
  {
    namesArriveTogether,
    ...extra
  }: Partial<TestNode> & { namesArriveTogether?: true } = {},
): TestNode => {
  // A plain name's position is its index in this list. A Parameter the
  // caller built keeps the position it was given.
  const parameters = parameterList.map((entry, position) =>
    typeof entry === "string"
      ? parameter<TestNode>(entry, null, position)
      : entry,
  );
  const shape: FunctionShape<TestNode> = {
    parameters,
    body: Array.isArray(body) ? body : { expression: body },
    ...(namesArriveTogether === undefined ? {} : { namesArriveTogether }),
  };
  return node(
    { kind: "function", node: null as unknown as TestNode },
    {
      fn: shape,
      ...extra,
    },
  );
};
export const opaque = (): TestNode => node({ kind: "opaque" });

export const declare = (bindings: Record<string, TestNode | null>): TestNode =>
  node({
    kind: "declare",
    bindings: Object.entries(bindings).map(([key, value]) => ({
      name: key,
      value,
    })),
  });
/** `const { a: [found] } = value`, with the entries that lead to the name. */
export const takenApart = (
  text: string,
  value: TestNode,
  takes: readonly string[],
): TestNode =>
  node({ kind: "declare", bindings: [{ name: text, value, takes }] });
export const assign = (
  target: TestNode,
  value: TestNode,
  operator: string | null = null,
  isResult = false,
): TestNode => node({ kind: "assign", target, operator, value, isResult });
export const expr = (value: TestNode): TestNode =>
  node({ kind: "expression", value });
export const branch = (
  condition: TestNode | null,
  ...arms: TestNode[][]
): TestNode => node({ kind: "branch", condition, arms });
export const loop = (body: TestNode[]): TestNode =>
  node({ kind: "loop", body });
export const ret = (value: TestNode | null): TestNode =>
  node({ kind: "return", value });
export const block = (body: TestNode[]): TestNode =>
  node({ kind: "block", body });
/** A throw, of an error of the class when one is given. */
export const throws = (throwsClass?: string): TestNode =>
  node({ kind: "throw" }, throwsClass === undefined ? {} : { throwsClass });
export const attempt = (
  steps: TestNode[],
  cleanup: TestNode[],
  rest: Partial<Pick<Try<TestNode>, "handlers" | "otherwise">> = {},
): TestNode =>
  node({ kind: "try", steps, handlers: [], otherwise: [], cleanup, ...rest });
/** A handler for the classes, or for every error when none are listed. */
export const handler = (
  steps: TestNode[],
  ...classes: string[]
): Handler<TestNode> => ({
  takes:
    classes.length === 0
      ? { kind: "every" }
      : { kind: "classes", classes: classes.map((one) => name(one)) },
  steps,
});
/** Links every node to its parent and returns the module node. */
export function module(body: TestNode[]): TestNode {
  const root = node({ kind: "opaque" }, { moduleBody: body });
  for (const stmt of body) {
    link(stmt, root);
  }
  return root;
}

function link(child: TestNode, parent: TestNode): void {
  child.parent = parent;
  for (const grandchild of childrenOf(child)) {
    link(grandchild, child);
  }
}

function childrenOf(n: TestNode): TestNode[] {
  if (n.fn !== undefined) {
    const defaults = n.fn.parameters.flatMap((entry) => [
      ...(entry.default === null ? [] : [entry.default]),
      ...(entry.patternDefault === undefined ? [] : [entry.patternDefault]),
    ]);
    const returned = expressionBodyOf(n.fn.body);
    return [
      ...defaults,
      ...(returned === null ? statementsOf(n.fn.body) : [returned]),
    ];
  }
  const shape = n.shape;
  const table: Record<string, () => TestNode[]> = {
    literal: () => [],
    name: () => [],
    opaque: () => [],
    function: () => [],
    template: () =>
      shape.kind === "template"
        ? shape.parts.flatMap((part) =>
            "expression" in part ? [part.expression] : [],
          )
        : [],
    member: () => (shape.kind === "member" ? [shape.object] : []),
    element: () =>
      shape.kind === "element" ? [shape.object, shape.index] : [],
    array: () => (shape.kind === "array" ? shape.items.map((i) => i.node) : []),
    record: () =>
      shape.kind === "record"
        ? shape.fields.flatMap((f) =>
            f.kind === "spread"
              ? [f.node]
              : f.kind === "field"
                ? [f.value]
                : [f.name, f.value],
          )
        : [],
    call: () =>
      shape.kind === "call"
        ? [
            ...(shape.callee.receiver === null ? [] : [shape.callee.receiver]),
            ...shape.args.map((a) => a.node),
            ...(shape.spreadsNames ?? []),
          ]
        : [],
    operator: () => (shape.kind === "operator" ? [...shape.operands] : []),
    conditional: () =>
      shape.kind === "conditional"
        ? [shape.condition, shape.whenTrue, shape.whenFalse]
        : [],
    declare: () =>
      shape.kind === "declare"
        ? shape.bindings.flatMap((b) => (b.value === null ? [] : [b.value]))
        : [],
    assign: () => (shape.kind === "assign" ? [shape.target, shape.value] : []),
    expression: () => (shape.kind === "expression" ? [shape.value] : []),
    branch: () =>
      shape.kind === "branch"
        ? [
            ...(shape.condition === null ? [] : [shape.condition]),
            ...shape.arms.flat(),
          ]
        : [],
    loop: () => (shape.kind === "loop" ? [...shape.body] : []),
    return: () =>
      shape.kind === "return" && shape.value !== null ? [shape.value] : [],
    block: () => (shape.kind === "block" ? [...shape.body] : []),
    try: () => (shape.kind === "try" ? listsOfTry(shape).flat() : []),
  };
  return table[shape.kind]?.() ?? [];
}

function isStatement(n: TestNode): boolean {
  return [
    "declare",
    "assign",
    "expression",
    "branch",
    "loop",
    "return",
    "block",
    "try",
  ].includes(n.shape.kind);
}

/** The kinds of the expressions and of everything in them. */
function kindsIn(nodes: readonly TestNode[]): Set<string> {
  return new Set(
    nodes.flatMap((n) => [n.shape.kind, ...kindsIn(childrenOf(n))]),
  );
}

function isRoot(n: TestNode): boolean {
  return n.fn !== undefined || n.moduleBody !== undefined;
}

function siteOf(n: TestNode): Site<TestNode> | null {
  const path: TestNode[] = [];
  let current = n;
  while (current.parent !== null) {
    const parent = current.parent;
    if (isStatement(current) || isRoot(parent)) {
      path.unshift(current);
    }
    if (isRoot(parent)) {
      return { root: parent, path };
    }
    current = parent;
  }
  return null;
}

const rows: Row[] = [
  {
    kind: "operator",
    operator: "+",
    arity: 2,
    apply: ([a, b]) =>
      plus(a ?? hole("value"), b ?? hole("value"), testConstantText),
  },
  {
    kind: "operator",
    operator: "===",
    arity: 2,
    apply: ([a, b]) => equals(a ?? hole("value"), b ?? hole("value")),
  },
  negationRow("!", testTruthiness),
  fallbackRow("&&", takesLeftWhenFalse(testTruthiness)),
  fallbackRow("||", testTruthiness),
  {
    kind: "method",
    method: "push",
    on: "sequence",
    apply: ({ receiver, args }) => ({
      result: constant(0),
      receiver: appended(receiver ?? hole("value"), args),
    }),
  },
  {
    kind: "method",
    method: "push",
    on: "unbounded",
    apply: ({ receiver, args }) => ({
      result: constant(0),
      receiver: appended(receiver ?? hole("value"), args),
    }),
  },
  {
    kind: "method",
    method: "join",
    on: "sequence",
    apply: ({ receiver, args }) => ({
      result: joined(receiver ?? hole("value"), args[0], testConstantText),
    }),
  },
  {
    kind: "method",
    method: "join",
    on: "unbounded",
    apply: ({ receiver, args }) => ({
      result: joined(receiver ?? hole("value"), args[0], testConstantText),
    }),
  },
  {
    kind: "method",
    method: "concat",
    on: "sequence",
    apply: ({ receiver, args, contentOf }) => ({
      result: args.reduce(
        (sequence, other) => extended(sequence, contentOf(other)),
        receiver ?? hole("value"),
      ),
    }),
  },
  {
    kind: "method",
    method: "concat",
    on: "string",
    apply: ({ receiver, args }) => ({
      result: concat([receiver ?? text(""), ...args], testConstantText),
    }),
  },
  {
    kind: "method",
    method: "sort",
    on: "any",
    apply: () => ({ result: "receiver" }),
  },
  {
    kind: "method",
    method: "trim",
    on: "string",
    apply: ({ receiver }) => ({ result: stripped(receiver ?? hole("value")) }),
  },
  {
    kind: "callee",
    origin: { module: "lib", name: "trim" },
    apply: ({ args }) => ({ result: stripped(args[0] ?? hole("value")) }),
  },
  {
    kind: "callee",
    origin: { module: "path", name: "join" },
    apply: ({ args }) => ({
      result: concat(
        args.flatMap((arg, i) => (i === 0 ? [arg] : [text("/"), arg])),
        testConstantText,
      ),
    }),
  },
  {
    kind: "callee",
    origin: { module: "lib", name: "same" },
    apply: () => ({ result: "receiver" }),
  },
  {
    kind: "callee",
    origin: { module: "lib", name: "Box" },
    constructs: true,
    apply: ({ args }) => ({ result: args[0] ?? hole("value") }),
  },
  {
    kind: "callee",
    origin: { module: "lib", name: "Failure" },
    constructs: true,
    apply: () => ({ result: recordValue([], true) }),
  },
];

export const testLowering: Lowering<TestNode> = {
  expression: (n) => n.shape as Expression<TestNode>,
  statement: (n) => n.shape as Statement<TestNode>,
  siteOf,
  functionOf: (n) => {
    if (n.fn !== undefined) {
      return n.fn;
    }
    if (n.moduleBody !== undefined) {
      return { parameters: [], body: n.moduleBody };
    }
    return null;
  },
  writtenTo: (n) => n.writtenTo ?? null,
  writesBehind: (n) => n.behind ?? null,
  ownerOf: (n) => n.owner ?? null,
  callable: (n) => n.calls ?? null,
  mutatedInNestedFunction: (root, text) =>
    root.mutatedNames?.includes(text) ?? false,
  followsWrites: (root, text) =>
    !(root.reboundNames?.includes(text) ?? false) &&
    !(root.mutatedNames?.includes(text) ?? false),
  failsAt: (stmt) => {
    const kinds = kindsIn(childrenOf(stmt).filter((n) => !isStatement(n)));
    if (kinds.has("call")) {
      return "call";
    }
    return kinds.has("member") ? "read" : null;
  },
  catches: (thrown, classes) => {
    const thrownClass = thrown?.throwsClass;
    if (thrownClass === undefined) {
      return "maybe";
    }
    const listed = classes.map(({ shape }) =>
      shape.kind === "name" ? shape.text : null,
    );
    return listed.includes(thrownClass) ? "yes" : "no";
  },
  leavesArgumentsAlone: (n) => n.leavesArgumentsAlone === true,
  fieldsSpreadMaySet: (n) =>
    n.spreadFields === undefined ? null : new Set(n.spreadFields),
  freeNamesOf: (f) => f.freeNames ?? [],
  holeNameOf: (n) => {
    if (n.shape.kind === "name") {
      return n.shape.text;
    }
    if (n.shape.kind === "member") {
      return n.shape.name;
    }
    return "param";
  },
  declaredValueOf: (n) => n.declared ?? null,
  truthiness: testTruthiness,
  constantText: testConstantText,
  rows,
  forkTest: testForkTest,
};

const ownKeys = new WeakMap<TestNode, string>();
let nextOwnKey = 0;

/**
 * A name, or a name under `!`, is a key that is the name; any other
 * condition leaves the fork joined. A branch with no condition, and a
 * test of a name the root writes twice, gets a key of its own.
 */
function testForkTest(
  fork: TestNode,
  root: TestNode,
): { key: string; negated: boolean; reads: string[] } | null {
  const shape = fork.shape;
  const condition =
    shape.kind === "branch" || shape.kind === "conditional"
      ? shape.condition
      : null;
  if (condition === null) {
    return { key: ownKeyOf(fork), negated: false, reads: [] };
  }
  const inner = condition.shape;
  const negated =
    inner.kind === "operator" &&
    inner.operator === "!" &&
    inner.operands.length === 1;
  const tested =
    negated && inner.kind === "operator" ? inner.operands[0] : condition;
  const compared = tested === undefined ? null : comparedName(tested);
  if (compared !== null) {
    return { key: compared.key, negated, reads: [compared.name] };
  }
  if (tested?.shape.kind !== "name") {
    return null;
  }
  const text = tested.shape.text;
  const shared = root.reboundNames?.includes(text) !== true;
  return {
    key: shared ? text : `${text}${ownKeyOf(fork)}`,
    negated,
    reads: [text],
  };
}

/** `x === "a"`, keyed by its text, and the name it reads. */
function comparedName(
  condition: TestNode,
): { key: string; name: string } | null {
  const shape = condition.shape;
  if (shape.kind !== "operator" || shape.operator !== "===") {
    return null;
  }
  const [left, right] = shape.operands;
  if (left?.shape.kind !== "name" || right?.shape.kind !== "literal") {
    return null;
  }
  return {
    key: `${left.shape.text}===${String(right.shape.value)}`,
    name: left.shape.text,
  };
}

function ownKeyOf(fork: TestNode): string {
  let key = ownKeys.get(fork);
  if (key === undefined) {
    key = `#${nextOwnKey++}`;
    ownKeys.set(fork, key);
  }
  return key;
}
