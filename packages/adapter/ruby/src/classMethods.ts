/**
 * The class method a bare call in a class body runs.
 *
 * Ruby looks on the class itself, then in the modules it extends, and
 * then does the same for its superclass. A concern gives the class that
 * includes it the methods in its `class_methods` block and in its nested
 * `ClassMethods` module, so both are looked up where the concern comes in
 * the ancestry. A module's own `def self.x` stays with the module.
 */

import { methodInAncestry } from "./ancestry.js";
import {
  bodyStatements,
  definedAtClassLevel,
  field,
  instanceMethodsByName,
  NO_BODY_BLOCKS,
  singletonMethodsByName,
} from "./ast.js";

import type {
  Ancestry,
  BodyReading,
  ExtendedModules,
  ReachedBody,
} from "./ancestry.js";
import type { RbNode } from "./parser.js";

/** What a lookup of class methods needs besides the ancestry. */
export interface ClassMethodReading extends BodyReading {
  readonly extended?: ExtendedModules | undefined;
  /** The module nested in an included one whose methods become class methods, Rails' `ClassMethods`. */
  readonly nestedModule?: string | undefined;
}

export interface ClassMethodFound {
  readonly method: RbNode;
  /** The body the method is written in. */
  readonly block: ReachedBody;
  /** Which ancestor it came from, so `super` can look past it. */
  readonly at: number;
}

/**
 * The ancestor whose body a statement runs in. A concern's `included`
 * block runs in the class that includes the concern, which is the
 * nearest class before it in the ancestry.
 */
export function classRunning(ancestry: Ancestry, at: number): number {
  for (let index = at; index >= 0; index--) {
    if (isClass(ancestry, index)) {
      return index;
    }
  }
  return at;
}

function isClass(ancestry: Ancestry, at: number): boolean {
  const entry = ancestry[at];
  return (
    entry?.type === "bodies" &&
    entry.blocks.some((block) => block.info.kind === "class")
  );
}

/** The class method `name` runs, looked up from one ancestor on, or null when the project defines none. */
export function classMethodInAncestry(
  ancestry: Ancestry,
  name: string,
  from: number,
  read: ClassMethodReading,
): ClassMethodFound | null {
  for (let at = from; at < ancestry.length; at++) {
    const entry = ancestry[at];
    if (entry?.type !== "bodies") {
      continue;
    }
    for (const block of [...entry.blocks].reverse()) {
      const method =
        ownClassMethod(block, name, read) ?? nestedMethod(block, name, read);
      if (method !== null) {
        return { ...method, at };
      }
    }
    for (const module of read.extended?.get(entry.name) ?? []) {
      const found = methodInAncestry(module, name, read);
      if (found.type === "found") {
        return { method: found.method, block: found.block, at };
      }
    }
  }
  return null;
}

type MethodInBody = Omit<ClassMethodFound, "at">;

function ownClassMethod(
  block: ReachedBody,
  name: string,
  read: ClassMethodReading,
): MethodInBody | null {
  const body = block.info.bodyNode;
  if (body === null) {
    return null;
  }
  const blocks = read.bodyBlocks ?? NO_BODY_BLOCKS;
  const method = singletonMethodsByName(body, blocks).get(name);
  if (method === undefined) {
    return null;
  }
  const handedOver =
    block.info.kind === "class" || definedAtClassLevel(method, body, blocks);
  return handedOver ? { method, block } : null;
}

function nestedMethod(
  block: ReachedBody,
  name: string,
  read: ClassMethodReading,
): MethodInBody | null {
  const { info } = block;
  if (
    read.nestedModule === undefined ||
    info.kind !== "module" ||
    info.bodyNode === null
  ) {
    return null;
  }
  for (const node of bodyStatements(info.bodyNode)) {
    if (
      node.type !== "module" ||
      field(node, "name")?.text !== read.nestedModule
    ) {
      continue;
    }
    const bodyNode = field(node, "body");
    const method =
      bodyNode === null
        ? undefined
        : instanceMethodsByName(bodyNode, read.bodyBlocks).get(name);
    if (method === undefined) {
      continue;
    }
    const qualifiedName = `${info.qualifiedName}::${read.nestedModule}`;
    return {
      method,
      block: {
        ...block,
        info: {
          ...info,
          node,
          qualifiedName,
          bodyNode,
          bodyNesting: [qualifiedName, ...info.bodyNesting],
        },
      },
    };
  }
  return null;
}
