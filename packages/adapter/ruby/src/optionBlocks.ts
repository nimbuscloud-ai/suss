/**
 * The options a call gets from a block it is written in.
 *
 * ActiveSupport's `with_options only: :show do` adds its options to every
 * call in the block, and a call passes its own over them. A block that
 * takes a parameter, `do |options|`, adds them only to the calls made on
 * it, `options.before_action :login`, and those run on the class too.
 */

import {
  BLOCK_TYPES,
  type BodyBlocks,
  children,
  field,
  METHOD_TYPES,
} from "./ast.js";
import { withOptionsAtTheEnd } from "./callArguments.js";

import type { PassedArguments } from "./callArguments.js";
import type { RbNode } from "./parser.js";

/** Where a body ends, so a block outside it adds nothing to a call inside. */
const BODIES = new Set([...METHOD_TYPES, "class", "module", "singleton_class"]);

/** The nearest call whose block adds its options to `call`, or null when none does. */
export function optionsCallAround(
  call: RbNode,
  blocks: BodyBlocks | undefined,
): RbNode | null {
  if (blocks === undefined) {
    return null;
  }
  const receiver = call.type === "call" ? field(call, "receiver") : null;
  const madeOn = receiver?.type === "self" ? undefined : receiver?.text;
  let block = call.parent;
  while (block !== null && !BODIES.has(block.type)) {
    const adds = BLOCK_TYPES.has(block.type) ? block.parent : null;
    if (adds?.type === "call" && passesItsOptions(adds, blocks)) {
      const parameter = children(field(block, "parameters"))[0];
      if (madeOn === parameter?.text) {
        return adds;
      }
    }
    block = block.parent;
  }
  return null;
}

function passesItsOptions(call: RbNode, blocks: BodyBlocks): boolean {
  const kind = blocks.get(field(call, "method")?.text ?? "");
  return kind?.passesItsOptions === true;
}

/**
 * What a call passes with the options of the block around it under its
 * own. When some of its own options couldn't be read, one of them may
 * replace an option of the block, so those are left out as unread too.
 */
export function withOptionsUnder(
  passed: PassedArguments,
  around: PassedArguments,
): PassedArguments {
  const own =
    passed.positional.at(-1)?.value().kind === "record"
      ? withOptionsAtTheEnd(passed)
      : passed;
  if (own.unreadKeywords !== null) {
    return own;
  }
  const options = withOptionsAtTheEnd(around);
  // The call around takes nothing but options, so anything left is one it couldn't read.
  const unread = options.positional[0]?.node ?? null;
  return {
    ...own,
    keyword: { ...options.keyword, ...own.keyword },
    unreadKeywords: options.unreadKeywords ?? unread,
  };
}
