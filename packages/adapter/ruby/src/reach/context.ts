/**
 * The index every call in the run is resolved against: each class the
 * run defines with its method lookup order worked out, each method a
 * file defines outside a class, and the value facts the rules follow a
 * receiver through.
 *
 * It is built once, before any body is read, because the effect
 * lowering needs the same answer the reach walk does. A Ruby call with
 * no arguments is a method call when the rules settle its receiver, and
 * a property read otherwise.
 */

import { ancestryOf } from "../ancestry.js";
import {
  BLOCK_TYPES,
  bodyStatements,
  field,
  methodsDefinedIn,
  NO_BODY_BLOCKS,
  OWN_BODY_TYPES,
  spanOf,
} from "../ast.js";
import { createConstantFileCache } from "../constantPath.js";
import { nodeId } from "../facts/values.js";
import { walkDefinitions } from "../scope.js";
import { methodDefinitionsIn } from "../values/evaluator.js";

import type { WrittenFunction } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { AncestorLookup, Ancestry, ReachedBody } from "../ancestry.js";
import type { BodyBlocks } from "../ast.js";
import type { DefinedMethod } from "../classBodies.js";
import type { DynamicNames } from "../defineMethod.js";
import type { RbLoaderPattern } from "../pack.js";
import type { RbNode } from "../parser.js";
import type { ReachContext, ReachedFunction } from "./resolveCallee.js";

/** Reads every file once up front, so resolving a call never re-reads a file. */
export async function buildReachContext(
  files: readonly { file: string; root: RbNode }[],
  facts: Database,
  bodyBlocks: BodyBlocks = NO_BODY_BLOCKS,
  dynamicNames: DynamicNames = new Map(),
  loaders: readonly RbLoaderPattern[] = [],
  definedMethods: ReadonlyMap<string, readonly DefinedMethod[]> = new Map(),
): Promise<ReachContext> {
  const blocksByQualifiedName = new Map<string, ReachedBody[]>();
  const classes: { file: string; info: ReachedBody["info"] }[] = [];
  // Both use the value facts' node keys, so a class or method the rules
  // settle on maps back to its qualified name.
  const classNames = new Map<string, string>();
  const classOfMethod = new Map<string, string>();
  for (const { file, root } of files) {
    walkDefinitions(root, (info) => {
      classes.push({ file, info });
      classNames.set(nodeId(file, info.node), info.qualifiedName);
      const body = info.bodyNode;
      for (const method of body === null ? [] : methodsDefinedIn(body)) {
        classOfMethod.set(nodeId(file, method), info.qualifiedName);
      }
    });
  }
  const knownClasses = new Set(classes.map(({ info }) => info.qualifiedName));
  for (const { file, info } of classes) {
    const list = blocksByQualifiedName.get(info.qualifiedName) ?? [];
    list.push({ info, knownClasses, file });
    blocksByQualifiedName.set(info.qualifiedName, list);
  }

  const definitions = new Map<string, ReachedFunction>();
  for (const { file, root } of files) {
    for (const [key, method] of methodDefinitionsIn(file, root)) {
      const name = field(method, "name")?.text;
      if (name === undefined) {
        continue;
      }
      const owner = classOfMethod.get(key) ?? null;
      definitions.set(key, {
        file,
        node: method,
        name,
        exportPath: owner === null ? [name] : [owner, name],
        enclosingQualifiedName: owner,
      });
    }
  }
  // A scope's lambda runs as the class method it defines.
  for (const { file, info } of classes) {
    const defined = definedMethods.get(nodeId(file, info.node)) ?? [];
    for (const { name, lambda } of defined) {
      definitions.set(nodeId(file, lambda), {
        file,
        node: lambda,
        name,
        exportPath: [info.qualifiedName, name],
        enclosingQualifiedName: info.qualifiedName,
      });
    }
  }

  const topLevelMethods = new Map<string, ReachedFunction[]>();
  for (const { file, root } of files) {
    for (const method of topLevelMethodNodes(root)) {
      const found = definitions.get(nodeId(file, method));
      if (found === undefined) {
        continue;
      }
      const list = topLevelMethods.get(found.name) ?? [];
      list.push(found);
      topLevelMethods.set(found.name, list);
    }
  }

  const lookup: AncestorLookup = {
    root: "",
    pathConvention: "railsUnderscore",
    ancestryRootClassNames: [],
    constantFiles: createConstantFileCache(),
    // Every class the run defines is already in `blocksByQualifiedName`.
    // A name missing from it is outside the run, so there is no file to read.
    parsedFile: async () => null,
    localDefinition: (name) => blocksByQualifiedName.get(name) ?? null,
  };

  const ancestries = new Map<string, Ancestry>(
    await Promise.all(
      [...blocksByQualifiedName].map(
        async ([name, blocks]) =>
          [name, await ancestryOf(name, blocks, lookup)] as [string, Ancestry],
      ),
    ),
  );

  return {
    lookup,
    ancestries,
    topLevelMethods,
    facts,
    classNames,
    definitions,
    bodyBlocks,
    dynamicNames,
    loaders,
  };
}

/** Every method in the run's files, called or not. The number in an id such as `Order.call@2` counts these. */
export function writtenFunctions(
  { definitions }: Pick<ReachContext, "definitions">,
  displayPathOf: (file: string) => string,
): WrittenFunction[] {
  const displayed = new Map<string, string>();
  return [...definitions.values()].map(({ file, node, name, exportPath }) => {
    const path = displayed.get(file) ?? displayPathOf(file);
    displayed.set(file, path);
    return { file: path, name, exportPath, start: spanOf(node).start };
  });
}

/**
 * Every `def` written outside any class, module, method or block. Ruby
 * makes each one a private method of every object. A block may run with
 * another `self`, as RSpec's `describe` and `Class.new` do, and then a
 * `def` in it belongs to that object's class.
 */
function topLevelMethodNodes(root: RbNode, found: RbNode[] = []): RbNode[] {
  for (const child of bodyStatements(root)) {
    if (child.type === "method") {
      found.push(child);
      continue;
    }
    if (OWN_BODY_TYPES.has(child.type) || BLOCK_TYPES.has(child.type)) {
      continue;
    }
    topLevelMethodNodes(child, found);
  }
  return found;
}
