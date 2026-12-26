/**
 * The code a Go program runs without any request or job asking for it:
 * the `main` of each command, every `init`, and the calls that set package
 * variables as the program loads. Test files and mocks start nothing here.
 */

import { nodeKey } from "../facts/names.js";

import type { Database } from "@suss/datalog";
import type { GoParsedFile } from "../facts/modules.js";

/** The fact keys of those bodies, file by file. The key for the calls that set a file's package variables is the file's path. */
export function startingBodies(
  files: readonly GoParsedFile[],
  db: Database,
): string[] {
  return files
    .filter((file) => file.testCode === null && file.mock === null)
    .flatMap((file) => [
      ...(db.lookup("callAtLoad", 0, file.path).length > 0 ? [file.path] : []),
      ...startingFunctions(file),
    ]);
}

function startingFunctions(file: GoParsedFile): string[] {
  const names = file.packageName === "main" ? ["init", "main"] : ["init"];
  return file.root.namedChildren
    .filter(
      (item) =>
        item.type === "function_declaration" &&
        names.includes(item.childForFieldName("name")?.text ?? ""),
    )
    .map((item) => nodeKey(file.path, item));
}
