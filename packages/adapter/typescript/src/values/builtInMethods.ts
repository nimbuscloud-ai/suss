/**
 * Whether a call runs a method of one of the language's built-in types
 * that leaves both the value it is called on and its arguments alone.
 * The checker says which declaration the method is, so a project class
 * with a `get` or a `map` of its own doesn't match, and neither does a
 * value whose type suss can't read.
 */

import { Node } from "ts-morph";

import { BUILT_IN_METHODS_LEAVING_VALUES_ALONE } from "../facts/languageWords.js";
import { peelSyntax } from "../walk/unwrap.js";

import type { CallExpression, SourceFile } from "ts-morph";

export function runsBuiltInMethodLeavingValuesAlone(
  call: CallExpression,
): boolean {
  const callee = peelSyntax(call.getExpression());
  if (!Node.isPropertyAccessExpression(callee)) {
    return false;
  }

  const method = callee.getName();
  const declarations =
    callee.getNameNode().getSymbol()?.getDeclarations() ?? [];
  return (
    declarations.length > 0 &&
    declarations.every((declaration) => {
      const owner = declaration.getParent();
      return (
        Node.isInterfaceDeclaration(owner) &&
        isDefaultLibrary(declaration.getSourceFile()) &&
        BUILT_IN_METHODS_LEAVING_VALUES_ALONE.get(owner.getName())?.has(
          method,
        ) === true
      );
    })
  );
}

const defaultLibraryByFile = new WeakMap<object, boolean>();

function isDefaultLibrary(file: SourceFile): boolean {
  const key = file.compilerNode;
  const known = defaultLibraryByFile.get(key);
  if (known !== undefined) {
    return known;
  }

  const program = file.getProject().getProgram().compilerObject;
  const found = program.isSourceFileDefaultLibrary(key);
  defaultLibraryByFile.set(key, found);
  return found;
}
