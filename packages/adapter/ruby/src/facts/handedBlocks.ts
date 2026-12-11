/**
 * Where a method runs the block its caller hands it, and which calls in
 * the method that run is under.
 *
 * Ruby runs a handed block with `yield`, through the block parameter as
 * `block.call`, `block.()`, `block.yield` or `block[]`, or by handing it
 * on to another call as `&block`, a bare `&` or `...`. The fact walk
 * states each run with the calls whose blocks it's written in, and the
 * call it hands the block on to. A method that runs its block inside
 * `transaction do ... end` then rescues what `transaction` rescues.
 *
 * A bare `super` hands the block on too, and isn't read here, since the
 * method it reaches isn't a call this module can point to.
 */

import { BLOCK_TYPES, children, field, METHOD_TYPES } from "../ast.js";
import { INVOKE_METHOD } from "./languageWords.js";
import { parametersOf } from "./locals.js";

import type { RbNode } from "../parser.js";

/** How a method takes the block its caller hands it. */
export interface HandedBlock {
  /** The block parameter's name, `block` for `&block`, or null for a bare `&` and for none. */
  readonly name: string | null;
  /** Whether the method writes a bare `&`, which it hands on as `&`. */
  readonly anonymous: boolean;
  /** Whether the method writes `...`, which hands the block on with everything else. */
  readonly forwardsAll: boolean;
}

/** The method's block parameter, or null for a lambda, whose `yield` runs the block of the method around it. */
export function handedBlockOf(method: RbNode): HandedBlock | null {
  if (!METHOD_TYPES.has(method.type)) {
    return null;
  }
  const parameters = parametersOf(method);
  const block = parameters.find((one) => one.type === "block_parameter");
  return {
    name: block === undefined ? null : (field(block, "name")?.text ?? null),
    anonymous: block !== undefined && field(block, "name") === null,
    forwardsAll: parameters.some((one) => one.type === "forward_parameter"),
  };
}

/** The ways a call runs the proc it's sent to. */
const PROC_RUNNING_METHODS = new Set([INVOKE_METHOD, "yield"]);

/**
 * The calls in `method` the run of the handed block at `node` is under,
 * innermost first, with the call itself first when it's the one the
 * block is handed on to. Null when `node` doesn't run the block.
 */
export function callsAroundHandedBlockRun(
  node: RbNode,
  method: RbNode,
  handed: HandedBlock,
): RbNode[] | null {
  const runs = runsHandedBlock(node, handed);
  if (!runs && !handsBlockOn(node, handed)) {
    return null;
  }
  return [...(runs ? [] : [node]), ...callsWithBlockAround(node, method)];
}

function runsHandedBlock(node: RbNode, handed: HandedBlock): boolean {
  if (node.type === "yield") {
    return true;
  }
  if (handed.name === null) {
    return false;
  }
  if (node.type === "element_reference") {
    return isNamed(field(node, "object"), handed.name);
  }
  if (node.type !== "call" || !isNamed(field(node, "receiver"), handed.name)) {
    return false;
  }
  // `block.(x)` is a call with no method name.
  const method = field(node, "method");
  return method === null || PROC_RUNNING_METHODS.has(method.text);
}

/** `run(&block)`, `run(&)` or `run(...)`, which hand the method's block to `run`. */
function handsBlockOn(node: RbNode, handed: HandedBlock): boolean {
  if (node.type !== "call") {
    return false;
  }
  return children(field(node, "arguments")).some((argument) => {
    if (argument.type === "forward_argument") {
      return handed.forwardsAll;
    }
    if (argument.type !== "block_argument") {
      return false;
    }
    const [given] = children(argument);
    return given === undefined
      ? handed.anonymous
      : handed.name !== null && isNamed(given, handed.name);
  });
}

function isNamed(node: RbNode | null, name: string): boolean {
  return node?.type === "identifier" && node.text === name;
}

/** The calls whose written block `node` is in, up to the method, innermost first. */
function callsWithBlockAround(node: RbNode, method: RbNode): RbNode[] {
  const found: RbNode[] = [];
  let child = node;
  let parent = node.parent;
  while (parent !== null && parent.id !== method.id) {
    if (BLOCK_TYPES.has(child.type) && parent.type === "call") {
      found.push(parent);
    }
    child = parent;
    parent = parent.parent;
  }
  return found;
}
