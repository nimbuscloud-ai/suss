/** settledUses.ts: where a value goes, through every project function it is passed to. */

import { Node, type SourceFile } from "ts-morph";

import type { HeldUses } from "@suss/resolution";
import type { HeldUsesOptions, ResolutionStore } from "../facts/store.js";

/**
 * Where the value built at each key goes. A function it is passed to may
 * pass it on again, so that function's file is read and the question
 * asked once more until no new file turns up.
 */
export function settledUsesOf(
  keys: readonly string[],
  resolution: ResolutionStore,
  options?: HeldUsesOptions,
): ReadonlyMap<string, HeldUses> {
  const { nodeOf } = resolution.factAccess();
  const read = new Set<SourceFile>();
  const followed = new Set<string>();
  while (keys.length > 0) {
    const uses = resolution.heldUsesOf(keys, options);
    const passedTo = [...uses.values()]
      .flatMap((one) => one.arguments)
      .filter((call) => !followed.has(call));
    const callees = passedTo.flatMap((call) => {
      followed.add(call);
      const node = nodeOf(call);
      return Node.isCallExpression(node) ? [node.getExpression()] : [];
    });
    const files = [...resolution.resolveCalledFunctions(callees).values()]
      .flatMap((func) => (func === null ? [] : [func.getSourceFile()]))
      .filter((file) => !read.has(file) && isProjectSource(file));
    if (files.length === 0) {
      return uses;
    }

    for (const file of files) {
      read.add(file);
    }
    resolution.extractFiles(files);
  }
  return new Map();
}

function isProjectSource(file: SourceFile): boolean {
  return !file.isDeclarationFile() && !file.isInNodeModules();
}
