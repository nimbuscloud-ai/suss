/**
 * Where a program reads each struct field, with the type of the struct.
 * A program with many routers keeps most of them in fields, and each one
 * asks about its own field. Working out a type costs far more than finding
 * the read, so each is worked out once for a run.
 */

import { nodeKey } from "./facts/names.js";
import { peelParens } from "./values/nodes.js";

import type { NameUses, Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";
import type { GoRouterTypes } from "./routerTypes.js";

/** One read of a field, such as `s.router`. */
export interface FieldRead extends Written {
  /** The struct it's read off, or null when its type isn't a struct suss can read. */
  readonly struct: GoNode | null;
}

export interface FieldReads {
  /** Every read of a field with this name, on whichever struct. */
  readonly of: (field: string) => readonly FieldRead[];
  /** What each router call is made on, by its key, where that is a struct with a router embedded under this name. */
  readonly onEmbedded: (field: string) => readonly string[];
}

export function fieldReads(
  uses: () => Pick<NameUses, "members" | "calls">,
  types: Pick<GoRouterTypes, "typeOf" | "structOf" | "routersEmbedded">,
  routerMethods: readonly string[],
): FieldReads {
  const structAt = (operand: GoNode | null, file: string): GoNode | null => {
    const type = operand === null ? null : types.typeOf(operand, file);
    return type === null ? null : types.structOf(type);
  };

  const embeddedCalls = (): ReadonlyMap<string, readonly string[]> => {
    const found = new Map<string, string[]>();
    for (const method of new Set(routerMethods)) {
      for (const { node, file } of uses().calls.get(method) ?? []) {
        const operand = operandOf(node.childForFieldName("function"));
        const struct = structAt(operand, file.path);
        if (operand === null || struct === null) {
          continue;
        }

        const key = nodeKey(file.path, peelParens(operand));
        for (const field of types.routersEmbedded(struct)) {
          const keys = found.get(field) ?? [];
          keys.push(key);
          found.set(field, keys);
        }
      }
    }
    return found;
  };

  const reads = new Map<string, readonly FieldRead[]>();
  let embedded: ReadonlyMap<string, readonly string[]> | null = null;
  return {
    of: (field) => {
      const known =
        reads.get(field) ??
        (uses().members.get(field) ?? []).map((one) => ({
          ...one,
          struct: structAt(operandOf(one.node), one.file.path),
        }));
      reads.set(field, known);
      return known;
    },
    onEmbedded: (field) => {
      embedded ??= embeddedCalls();
      return embedded.get(field) ?? [];
    },
  };
}

/** What a selector reads its member off. */
function operandOf(selector: GoNode | null): GoNode | null {
  return selector?.childForFieldName("operand") ?? null;
}
