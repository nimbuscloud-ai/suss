/**
 * What each Python expression is in a body. `a or b`, a comprehension and
 * the others with a branch or a loop in them are written out as steps, and
 * what's left is a read of the variable they write.
 */

import {
  added,
  at,
  isTrue,
  not,
  readOf,
  testValue,
  written,
} from "@suss/resolution/body";

import {
  children,
  field,
  fields,
  numberLiteralValue,
  stringContentValue,
} from "../ast.js";
import { callFunction, functionValue, generatorValue } from "./functions.js";
import { hasWord, type Making, partsOf } from "./making.js";
import { anyPartOf, assign, elementOf, memberOf, unknown } from "./targets.js";
import { isBuiltin, testOf } from "./tests.js";

import type {
  Argument,
  Expression,
  Field,
  Literal,
  Read,
  Spread,
} from "@suss/resolution/body";
import type { PyNode } from "../parser.js";
import type { KINDS } from "./kinds.js";

type Kind = (typeof KINDS)["expressions"][number];

type ReadsExpression = (node: PyNode, making: Making) => Expression;

export function expressionOf(node: PyNode, making: Making): Expression {
  const read = EXPRESSIONS[node.type as Kind] as ReadsExpression | undefined;
  return read === undefined ? anyPartOf(node, making) : read(node, making);
}

/** Whether a node has a value. */
export const isExpression = ({ type }: PyNode): boolean =>
  Object.hasOwn(EXPRESSIONS, type);

const testAsValue: ReadsExpression = (node, making) =>
  testValue(testOf(node, making));

const insideOf: ReadsExpression = (node, making) => {
  const [inside] = partsOf(node);
  return inside === undefined ? unknown(node) : making.expression(inside);
};

const EXPRESSIONS: Readonly<Record<Kind, ReadsExpression>> = {
  identifier: nameRead,
  attribute: memberOf,
  subscript: elementOf,
  slice,

  string: text,
  concatenated_string: text,
  integer: number,
  float: number,
  true: (node) => literal(node, "boolean", "true"),
  false: (node) => literal(node, "boolean", "false"),
  none: (node) => literal(node, "nothing", "None"),
  ellipsis: (node, making) =>
    readOf(making.file.variableOf("Ellipsis", making.scope), at(node)),

  list: (node, making) => listOf(node, "list", making),
  set: (node, making) => listOf(node, "set", making),
  tuple: (node, making) => listOf(node, "tuple", making),
  expression_list: (node, making) => listOf(node, "tuple", making),
  dictionary: record,
  list_comprehension: (node, making) => comprehension(node, making),
  set_comprehension: (node, making) => comprehension(node, making),
  dictionary_comprehension: (node, making) => comprehension(node, making),
  generator_expression: generatorValue,

  await: (node, making) => ({
    kind: "wait",
    ...at(node),
    for: insideOf(node, making),
  }),
  binary_operator: (node, making) =>
    operator(node, field(node, "operator")?.type ?? "", making),
  unary_operator: unary,
  not_operator: testAsValue,
  comparison_operator: testAsValue,
  boolean_operator: eitherValue,
  conditional_expression: conditional,
  named_expression: walrus,
  parenthesized_expression: insideOf,
  call,
  lambda: (node, making) => functionValue(node, making),
  yield: (node, making) => {
    const into = making.temporary();
    giveOut(node, making, readOf(into, at(node)));
    return readOf(into, at(node));
  },

  type: insideOf,
  union_type: (node, making) => operator(node, "|", making),
  member_type: (node, making) => {
    const [object, member] = partsOf(node);
    return {
      kind: "member",
      ...at(node),
      object: object === undefined ? unknown(node) : making.expression(object),
      name: member?.text ?? "",
    };
  },
  generic_type: genericType,
};

// ---------------------------------------------------------------------------
// Names and values
// ---------------------------------------------------------------------------

/**
 * A class body reads the name outside of it until it has given its own a
 * value, as in `status = status`. In a loop it can be either.
 */
function nameRead(node: PyNode, making: Making): Expression {
  const { file, scope } = making;
  const read = readOf(file.variableOf(node.text, scope), at(node));
  if (scope.around === null || !scope.readsBeforeWrites.has(node.id)) {
    return read;
  }
  const outer = readOf(file.variableOf(node.text, scope.around), at(node));
  return making.isInLoop && outer.variable !== read.variable
    ? unknown(node, [read, outer])
    : outer;
}

const literal = (
  node: PyNode,
  is: Literal["is"],
  written: string,
): Literal => ({ kind: "literal", ...at(node), is, text: written });

/** `2j` is a complex number, which a body has no value for. */
function number(node: PyNode): Expression {
  const digits = node.text.replaceAll("_", "");
  if (/[jJ]$/.test(digits)) {
    return unknown(node);
  }
  return literal(
    node,
    "number",
    node.type === "integer"
      ? BigInt(digits.replace(/^0+(?=\d)/, "")).toString()
      : String(numberLiteralValue(node)),
  );
}

/** A string, an f-string, and several of them written after each other. Bytes have no value in a body. */
function text(node: PyNode, making: Making): Expression {
  const strings = node.type === "string" ? [node] : partsOf(node);
  if (strings.some((one) => /^[a-z]*b/i.test(one.text))) {
    return unknown(node);
  }
  const pieces = strings
    .flatMap(partsOf)
    .filter(
      ({ type }) => type === "string_content" || type === "interpolation",
    );
  const values = making.eachInOrder(
    pieces.map((piece) => () => pieceOfText(piece, making)),
  );
  return values.every(isPlainText)
    ? literal(node, "text", values.map((value) => value.text).join(""))
    : {
        kind: "template",
        ...at(node),
        is: "text",
        parts: values.map((value) =>
          value.kind === "literal" && value.is === "text" ? value.text : value,
        ),
      };
}

const isPlainText = (value: Expression): value is Literal =>
  value.kind === "literal" && value.is === "text";

/** `{total:.2f}` formats the value, and `{total}` is its text. */
function pieceOfText(piece: PyNode, making: Making): Expression {
  if (piece.type === "string_content") {
    return literal(piece, "text", stringContentValue(piece));
  }
  const value = field(piece, "expression");
  if (value === null) {
    return unknown(piece);
  }
  const formats = piece.descendantsOfType("format_expression");
  if (partsOf(piece).length === 1 && !hasWord(piece, "=")) {
    return making.expression(value);
  }
  return {
    kind: "operator",
    ...at(piece),
    operator: "format",
    operands: making.inOrder([
      value,
      ...formats.flatMap((one) => fields(one, "expression")),
    ]),
  };
}

function listOf(
  node: PyNode,
  is: "list" | "set" | "tuple",
  making: Making,
): Expression {
  const parts = partsOf(node);
  const values = making.eachInOrder(
    parts.map(
      (part) => () =>
        isSpread(part) ? insideOf(part, making) : making.expression(part),
    ),
  );
  return {
    kind: "list",
    ...at(node),
    is,
    items: values.map((value, index) => {
      const part = parts[index] as PyNode;
      return isSpread(part) ? spreadOf(part, value) : value;
    }),
  };
}

const isSpread = ({ type }: PyNode): boolean =>
  type === "list_splat" || type === "dictionary_splat";

const spreadOf = (node: PyNode, value: Expression): Spread => ({
  kind: "spread",
  ...at(node),
  value,
});

function record(node: PyNode, making: Making): Expression {
  const parts = partsOf(node);
  const values = making.eachInOrder(
    parts.flatMap((part) =>
      part.type === "pair"
        ? [
            () => partOf(part, "key", making),
            () => partOf(part, "value", making),
          ]
        : [() => insideOf(part, making)],
    ),
  );
  const next = (): Expression => values.shift() as Expression;
  return {
    kind: "record",
    ...at(node),
    fields: parts.map((part): Field | Spread => {
      if (part.type !== "pair") {
        return spreadOf(part, next());
      }
      const key = next();
      return {
        kind: "field",
        ...at(part),
        key: isPlainText(key) ? key.text : key,
        value: next(),
      };
    }),
  };
}

function partOf(node: PyNode, name: string, making: Making): Expression {
  const part = field(node, name);
  return part === null ? unknown(node) : making.expression(part);
}

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

const operator = (
  node: PyNode,
  written: string,
  making: Making,
): Expression => ({
  kind: "operator",
  ...at(node),
  operator: written,
  operands: making.inOrder(partsOf(node)),
});

function unary(node: PyNode, making: Making): Expression {
  const written = field(node, "operator")?.type ?? "";
  const [value] = making.inOrder(partsOf(node));
  return written === "-" && value?.kind === "literal" && value.is === "number"
    ? literal(node, "number", `-${value.text}`)
    : {
        kind: "operator",
        ...at(node),
        operator: written,
        operands: value === undefined ? [] : [value],
      };
}

/** `rows[1:10:2]`, where a part nobody wrote is `None`. */
function slice(node: PyNode, making: Making): Expression {
  const parts: (PyNode | null)[] = [null];
  for (const child of node.children) {
    if (child.type === ":") {
      parts.push(null);
      continue;
    }
    parts[parts.length - 1] = child;
  }
  return {
    kind: "operator",
    ...at(node),
    operator: "slice",
    operands: making.eachInOrder(
      parts.map(
        (part) => () =>
          part === null
            ? literal(node, "nothing", "None")
            : making.expression(part),
      ),
    ),
  };
}

/** `a or b` gives `a` or `b`, whichever decided. */
function eitherValue(node: PyNode, making: Making): Expression {
  const left = field(node, "left");
  const right = field(node, "right");
  if (left === null || right === null) {
    return unknown(node);
  }
  const result = making.temporary();
  making.writeAdded(result, making.expression(left));
  const isSet = isTrue(at(left), readOf(result, at(left)));
  making.push({
    kind: "if",
    ...added(node),
    test:
      field(node, "operator")?.type === "and" ? isSet : not(at(left), isSet),
    steps: making.steps(() =>
      making.writeAdded(result, making.expression(right)),
    ),
    otherwise: [],
  });
  return readOf(result, at(node));
}

/** `then if test else other` */
function conditional(node: PyNode, making: Making): Expression {
  const [then, test, other] = partsOf(node);
  if (then === undefined || test === undefined || other === undefined) {
    return unknown(node);
  }
  const result = making.temporary();
  const writes = (value: PyNode) => () =>
    making.writeAdded(result, making.expression(value));
  making.push({
    kind: "if",
    ...written(node),
    test: making.test(test),
    steps: making.steps(writes(then)),
    otherwise: making.steps(writes(other)),
  });
  return readOf(result, at(node));
}

/** `(found := find(id))` */
function walrus(node: PyNode, making: Making): Expression {
  const name = field(node, "name");
  const value = field(node, "value");
  if (name === null || value === null) {
    return unknown(node);
  }
  const read = making.readable(making.expression(value));
  assign(name, read(), written(node), making);
  return read();
}

/** `yield row`, `yield from rows`, and `sent = yield`. */
export function giveOut(node: PyNode, making: Making, into: Read | null): void {
  const [value] = partsOf(node);
  making.push({
    kind: "giveOut",
    ...written(node),
    value:
      value === undefined
        ? literal(node, "nothing", "None")
        : making.expression(value),
    each: hasWord(node, "from"),
    into: into?.variable ?? null,
  });
}

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

function call(node: PyNode, making: Making): Expression {
  const callee = field(node, "function");
  const passed = field(node, "arguments");
  if (callee === null) {
    return anyPartOf(node, making);
  }
  // `sum(row.total for row in rows)` has no brackets of its own.
  const args =
    passed?.type === "generator_expression" ? [passed] : partsOf(passed);
  if (isBuiltin(callee, "super", making) && args.length !== 1) {
    const [after] = args;
    return {
      kind: "super",
      ...at(node),
      after: after === undefined ? null : making.expression(after),
    };
  }
  const [called, ...values] = making.eachInOrder([
    () => making.expression(callee),
    ...args.map((one) => () => valuePassed(one, making)),
  ]);
  return callFunction(
    node,
    called as Expression,
    values.map((value, index) => argumentOf(args[index] as PyNode, value)),
  );
}

const valuePassed: ReadsExpression = (argument, making) => {
  if (argument.type === "keyword_argument") {
    return partOf(argument, "value", making);
  }
  return ARGUMENT_KINDS[argument.type] === undefined
    ? making.expression(argument)
    : insideOf(argument, making);
};

const ARGUMENT_KINDS: Readonly<Record<string, Argument["kind"]>> = {
  keyword_argument: "name",
  list_splat: "list",
  parenthesized_list_splat: "list",
  dictionary_splat: "names",
};

const argumentOf = (node: PyNode, value: Expression): Argument => ({
  kind: ARGUMENT_KINDS[node.type] ?? "position",
  ...at(node),
  name:
    node.type === "keyword_argument"
      ? (field(node, "name")?.text ?? null)
      : null,
  value,
});

/** `dict[str, Order]`, which is the same as in an expression. */
function genericType(node: PyNode, making: Making): Expression {
  const [type, parameters] = partsOf(node);
  const listed = partsOf(parameters);
  const [object, ...items] = making.inOrder([
    ...(type === undefined ? [] : [type]),
    ...listed,
  ]);
  const [only] = items;
  return {
    kind: "element",
    ...at(node),
    object: object ?? unknown(node),
    index:
      items.length === 1 && only !== undefined
        ? only
        : { kind: "list", ...at(parameters ?? node), is: "tuple", items },
  };
}

// ---------------------------------------------------------------------------
// Comprehensions
// ---------------------------------------------------------------------------

/** `[row.id for row in rows if row.ok]` is a loop that adds to a list nobody wrote. */
function comprehension(node: PyNode, making: Making): Expression {
  const body = field(node, "body");
  const [first, ...clauses] = children(node).filter(
    ({ type }) => type === "for_in_clause" || type === "if_clause",
  );
  const collection = first === undefined ? null : field(first, "right");
  if (body === null || first === undefined || collection === null) {
    return unknown(node);
  }
  const over = making.expression(collection);
  const isRecord = body.type === "pair";
  const result = making.readable(
    isRecord
      ? { kind: "record", ...at(node), fields: [] }
      : {
          kind: "list",
          ...at(node),
          is: node.type === "set_comprehension" ? "set" : "list",
          items: [],
        },
  );
  making.inScope(making.file.of(node), () =>
    goThrough(first, over, clauses, making, () =>
      isRecord ? addField(body, result, making) : addItem(body, result, making),
    ),
  );
  return result();
}

/** The rounds of one `for` in a comprehension, with the clauses after it inside. */
export function goThrough(
  clause: PyNode,
  over: Expression,
  clauses: readonly PyNode[],
  making: Making,
  each: () => void,
): void {
  const target = field(clause, "left");
  making.push({
    kind: "loop",
    ...added(clause),
    over,
    test: null,
    testsLast: false,
    steps: making.steps(() => {
      if (target !== null) {
        declareIn(target, making);
        assign(target, itemOf(clause, target), written(target), making);
      }
      nextClause(clauses, making, each);
    }),
    next: [],
  });
}

function nextClause(
  [clause, ...others]: readonly PyNode[],
  making: Making,
  each: () => void,
): void {
  if (clause === undefined) {
    each();
    return;
  }
  const right = field(clause, "right");
  if (right !== null) {
    goThrough(clause, making.expression(right), others, making, each);
    return;
  }
  const [condition] = partsOf(clause);
  if (condition !== undefined) {
    making.push({
      kind: "if",
      ...written(clause),
      test: making.test(condition),
      steps: making.steps(() => nextClause(others, making, each)),
      otherwise: [],
    });
  }
}

/** A comprehension has new variables in each round, which a `for` statement hasn't. */
function declareIn(target: PyNode, making: Making): void {
  const names =
    target.type === "identifier"
      ? [target]
      : target.descendantsOfType("identifier");
  for (const name of names) {
    const variable = making.scope.names.get(name.text);
    if (variable !== undefined) {
      making.push({
        kind: "declare",
        ...written(name),
        variable,
        type: null,
      });
    }
  }
}

/** What a round gets from its collection. `async for` waits for it. */
export function itemOf(loop: PyNode, target: PyNode): Expression {
  const item: Expression = { kind: "item", ...at(target), isKey: false };
  return hasWord(loop, "async")
    ? { kind: "wait", ...at(target), for: item }
    : item;
}

function addItem(body: PyNode, list: () => Read, making: Making): void {
  const value = making.expression(body);
  making.push({
    kind: "write",
    ...added(body),
    to: { kind: "nextPlace", ...at(body), of: list() },
    value,
    changesValue: false,
  });
}

/** The key runs before the value here, and a write runs its value first. */
function addField(pair: PyNode, record: () => Read, making: Making): void {
  const index = making.kept(partOf(pair, "key", making));
  const value = partOf(pair, "value", making);
  making.push({
    kind: "write",
    ...added(pair),
    to: { kind: "element", ...at(pair), object: record(), index },
    value,
    changesValue: false,
  });
}
