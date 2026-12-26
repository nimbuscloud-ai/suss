/** Ruby's calls, with `super`, `yield` and the block a call is given. */

import { at } from "@suss/resolution/body";

import { BLOCK_TYPES, field } from "../ast.js";
import { callFunction, functionValue, methodOfSelf } from "./functions.js";
import { type Making, partsOf } from "./making.js";
import { insideOf, keyOf, passedOn, recordOf, valueOfPair } from "./records.js";
import { definesIn, ownerOf, type Passed, UNNAMED } from "./scopes.js";
import { unknown } from "./targets.js";

import type {
  Argument,
  Expression,
  Parameter,
  Variable,
} from "@suss/resolution/body";
import type { RbNode } from "../parser.js";

/** One argument: its value, and how it's passed once the ones after it ran too. */
interface Given {
  readonly read: () => Expression;
  readonly pass: (value: Expression) => Argument;
}

/** What the statement around a call already knows about it. */
interface CallOptions {
  /** The object it's called on, when that has run already, as in `user&.name`. */
  readonly object?: Expression;
  /** What a `break` in the block writes. */
  readonly blockWrites?: readonly Variable[];
}

/**
 * `rows.find(id, by: :name) { ... }`, `rows[1] { ... }`, and `lambda { }`,
 * which is the function itself.
 */
export function callOf(
  node: RbNode,
  making: Making,
  { object, blockWrites = [] }: CallOptions = {},
): Expression {
  const receiver = field(node, "receiver") ?? field(node, "object");
  const block = field(node, "block");
  if (block !== null && makesAFunction(node)) {
    return functionValue(block, making);
  }
  const given = argumentsIn(node, making);
  if (block !== null) {
    given.push({
      read: () => functionValue(block, making, blockWrites),
      pass: (value) => argument(block, "block", value),
    });
  }
  const readsReceiver = receiver !== null && object === undefined;
  const values = making.eachInOrder([
    ...(readsReceiver ? [() => making.expression(receiver)] : []),
    ...given.map(({ read }) => read),
  ]);
  const calledOn = readsReceiver ? values.shift() : object;
  const args = values.map((value, index) =>
    (given[index] as Given).pass(value),
  );
  return receiver !== null && isMadeWithNew(node, receiver)
    ? callFunction(node, calledOn as Expression, args, true)
    : callFunction(node, calleeOf(node, calledOn ?? null, making), args);
}

/** `Order.new(id)` makes an order. `user.orders.new` calls a method that may do anything. */
const isMadeWithNew = (node: RbNode, receiver: RbNode): boolean =>
  field(node, "method")?.text === "new" &&
  (receiver.type === "constant" || receiver.type === "scope_resolution");

function calleeOf(
  node: RbNode,
  object: Expression | null,
  making: Making,
): Expression {
  const method = field(node, "method");
  if (method?.type === "super") {
    return superOf(method, making);
  }
  const name = method?.text ?? NAMELESS[node.type] ?? "";
  return object === null
    ? methodOfSelf(method ?? node, name, making)
    : {
        kind: "member",
        ...at({
          startIndex: node.startIndex,
          endIndex: method?.endIndex ?? node.endIndex,
        }),
        object,
        name,
      };
}

/** The method that `double.(2)` and `rows[1] { }` call. */
const NAMELESS: Readonly<Record<string, string>> = {
  call: "call",
  element_reference: "[]",
};

const MAKES_A_FUNCTION: ReadonlySet<string> = new Set(["lambda", "proc"]);

/** `lambda { }`, `proc { }` and `Proc.new { }`. */
function makesAFunction(node: RbNode): boolean {
  const receiver = field(node, "receiver");
  const method = field(node, "method")?.text ?? "";
  return receiver === null
    ? MAKES_A_FUNCTION.has(method)
    : receiver.text === "Proc" && method === "new";
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

const argument = (
  node: RbNode,
  kind: Argument["kind"],
  value: Expression,
  name: string | null = null,
): Argument => ({ kind, ...at(node), name, value });

function argumentsIn(node: RbNode, making: Making): Given[] {
  if (node.type === "element_reference") {
    const [, ...indexes] = partsOf(node).filter(
      ({ type }) => !BLOCK_TYPES.has(type),
    );
    return indexes.flatMap((part) => givenBy(part, making));
  }
  const list = field(node, "arguments") ?? partsOf(node)[0];
  return list?.type === "argument_list"
    ? partsOf(list).flatMap((part) => givenBy(part, making))
    : [];
}

function givenBy(part: RbNode, making: Making): Given[] {
  const spread = SPREADS[part.type];
  if (spread !== undefined) {
    return [
      {
        read: () => insideOf(part, UNNAMED[spread.unnamed], making),
        pass: (value) => argument(part, spread.kind, value),
      },
    ];
  }
  if (part.type === "forward_argument") {
    return Object.values(SPREADS).map(({ kind, unnamed }) => ({
      read: () => passedOn(part, UNNAMED[unnamed], making),
      pass: (value) => argument(part, kind, value),
    }));
  }
  return part.type === "pair"
    ? [pairGiven(part, making)]
    : [
        {
          read: () => making.expression(part),
          pass: (value) => argument(part, "position", value),
        },
      ];
}

const SPREADS: Readonly<
  Record<
    string,
    { readonly kind: Argument["kind"]; readonly unnamed: keyof typeof UNNAMED }
  >
> = {
  splat_argument: { kind: "list", unnamed: "list" },
  hash_splat_argument: { kind: "names", unnamed: "names" },
  block_argument: { kind: "block", unnamed: "block" },
};

/** `id: 1` and `:id => 1` fill a parameter by its name. `"id" => 1` and `key => 1` are in a hash. */
function pairGiven(pair: RbNode, making: Making): Given {
  const key = field(pair, "key");
  const name =
    key !== null && IS_NAME.has(key.type) ? keyOf(pair, making) : null;
  return name?.kind === "literal" && name.is === "symbol"
    ? {
        read: () => valueOfPair(pair, making),
        pass: (value) => argument(pair, "name", value, name.text),
      }
    : {
        read: () => recordOf(pair, [pair], making),
        pass: (value) => argument(pair, "names", value),
      };
}

const IS_NAME: ReadonlySet<string> = new Set([
  "hash_key_symbol",
  "simple_symbol",
]);

// ---------------------------------------------------------------------------
// `super` and `yield`
// ---------------------------------------------------------------------------

/** The method of the class above that has the same name as the one around it. */
function superOf(node: RbNode, { scope }: Making): Expression {
  const { methodName } = ownerOf(scope);
  const above: Expression = { kind: "super", ...at(node), after: null };
  return methodName === null
    ? unknown(node, [above])
    : { kind: "member", ...at(node), object: above, name: methodName };
}

const PASSED_ON_AS: Readonly<Record<Parameter["takes"], Argument["kind"]>> = {
  position: "position",
  positionOrName: "position",
  name: "name",
  otherPositions: "list",
  otherNames: "names",
  block: "block",
};

/** A `super` without brackets passes what the parameters are at that moment, and the block. */
export function superWithTheSame(node: RbNode, making: Making): Expression {
  const { passed, blockPassed } = ownerOf(making.scope);
  const all: Passed[] = [
    ...passed,
    ...(blockPassed === null
      ? []
      : [{ variable: blockPassed, takes: "block" } as const]),
  ];
  return callFunction(
    node,
    superOf(node, making),
    all.map(({ variable, takes }) =>
      argument(
        node,
        PASSED_ON_AS[takes],
        { kind: "read", ...at(node), variable },
        takes === "name" ? variable.name : null,
      ),
    ),
  );
}

/** `yield row` calls the block that the method was given. */
export function yieldOf(node: RbNode, making: Making): Expression {
  const given = argumentsIn(node, making);
  const values = making.eachInOrder(given.map(({ read }) => read));
  const { blockPassed } = ownerOf(making.scope);
  return callFunction(
    node,
    blockPassed === null
      ? unknown(node)
      : { kind: "read", ...at(node), variable: blockPassed },
    values.map((value, index) => (given[index] as Given).pass(value)),
  );
}

/** The variable of a method that this class or file defines, or null for another one. */
export const methodDefined = (
  name: string,
  { scope }: Making,
): Variable | null => definesIn(scope).members.get(name) ?? null;
