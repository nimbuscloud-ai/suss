/**
 * Every function in a run's files, called or not, by the name an id gives it.
 * The number in an id such as `read@2` counts these.
 */

import { fileOfKey } from "@suss/resolution";

import { spanOf, stripDecorators } from "./ast.js";
import { reachedFunctionOf } from "./reach/resolveCallee.js";

import type { WrittenFunction } from "@suss/behavioral-ir";
import type { BoundPythonFile } from "./boundFiles.js";
import type { PyNode } from "./parser.js";

export function writtenFunctions(
  definitions: ReadonlyMap<string, PyNode>,
  filesByPath: ReadonlyMap<string, BoundPythonFile>,
): WrittenFunction[] {
  const written: WrittenFunction[] = [];
  for (const [key, node] of definitions) {
    const file = filesByPath.get(fileOfKey(key));
    if (file === undefined || isOverloadStub(node)) {
      continue;
    }
    const { name, exportPath } = reachedFunctionOf(file, node);
    written.push({
      file: file.displayPath,
      name,
      exportPath,
      start: spanOf(node).start,
    });
  }
  return written;
}

/** Whether a function only states a signature for the one after it. Python replaces it before anything can call it, so it never has a summary. */
function isOverloadStub(node: PyNode): boolean {
  return (
    node.parent !== null &&
    stripDecorators(node.parent).decorators.some((one) =>
      /^@\s*([\w.]+\.)?overload\s*$/.test(one.text),
    )
  );
}
