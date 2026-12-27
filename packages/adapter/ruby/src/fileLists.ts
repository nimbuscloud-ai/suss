/**
 * Files that code adds to a list a library keeps under a name, for the
 * library to load later:
 *
 *     config.paths["config/routes.rb"].concat(Dir["config/routes/*.rb"])
 *
 * Only what adds a file is read. Code that puts another list in its place,
 * or passes the list on, leaves the files unknown.
 */

import { itemsOf } from "@suss/values";

import { children, field, stringLiteralValue } from "./ast.js";
import { allKnown, type LoadReader, pathIn } from "./loadedFiles.js";
import { descendantsOf } from "./values/loopScopes.js";

import type { RbNode } from "./parser.js";

/** `config.paths["config/routes.rb"]` is the list `config/routes.rb` of `paths`. */
export interface NamedFileList {
  readonly of: string;
  readonly name: string;
}

const ADDS_FILES = new Set(["concat", "push"]);

/** The files that one file's code adds to the list, or null when suss can't read one of them. */
export function filesAddedTo(
  list: NamedFileList,
  root: RbNode,
  reader: LoadReader,
): readonly string[] | null {
  const files = descendantsOf(root, "string")
    .filter((one) => stringLiteralValue(one) === list.name)
    .map((name) =>
      reader.unlessItThrows(() => filesAddedAt(name, list, reader)),
    );
  return files.includes(null)
    ? null
    : allKnown(files.flatMap((one) => one ?? []));
}

/** What the place that writes the list's name adds. Nothing for a text that means something else. */
function filesAddedAt(
  name: RbNode,
  list: NamedFileList,
  reader: LoadReader,
): readonly string[] | null {
  const written = name.parent;
  if (written?.type !== "element_reference") {
    return isArgumentOf(name, list) ? null : [];
  }

  const [object] = children(written);
  if (!isNamed(object, list.of)) {
    return [];
  }

  const values = valuesAdded(written);
  return values === null
    ? null
    : allKnown(values.flatMap((one) => filesIn(one, reader)));
}

/** Whether the text is passed to a call on the lists, as `paths.add "config/routes.rb"` does. */
function isArgumentOf(name: RbNode, list: NamedFileList): boolean {
  const call = name.parent?.parent ?? null;
  return (
    call?.type === "call" && isNamed(field(call, "receiver") ?? call, list.of)
  );
}

function isNamed(node: RbNode | undefined, name: string): boolean {
  return (
    node !== undefined &&
    (node.type === "call" ? field(node, "method")?.text : node.text) === name
  );
}

/** What is added to the list at a node, with what a chain such as `list << one << two` adds after it. */
function valuesAdded(list: RbNode): readonly RbNode[] | null {
  const change = list.parent;
  const values = change === null ? null : valuesIn(change, list);
  if (change === null || values === null) {
    return null;
  }

  if (change.parent === null || !isMadeOn(change.parent, change)) {
    return values;
  }
  const after = valuesAdded(change);
  return after === null ? null : [...values, ...after];
}

/** The values one change adds to the list it is made on, or null for anything else done with the list. */
function valuesIn(change: RbNode, list: RbNode): readonly RbNode[] | null {
  if (!isMadeOn(change, list)) {
    return null;
  }

  if (change.type === "binary") {
    const value = field(change, "right");
    return field(change, "operator")?.text === "<<" && value !== null
      ? [value]
      : null;
  }
  return ADDS_FILES.has(field(change, "method")?.text ?? "")
    ? children(field(change, "arguments"))
    : null;
}

function isMadeOn(change: RbNode, list: RbNode): boolean {
  return ["left", "receiver"].some(
    (name) => field(change, name)?.id === list.id,
  );
}

/** The files in a value that is a path or a list of them, over every time that the code around it runs. */
function filesIn(value: RbNode, reader: LoadReader): (string | null)[] {
  const [spread] = value.type === "splat_argument" ? children(value) : [value];
  return spread === undefined
    ? [null]
    : reader.times.of(value).flatMap((given) => {
        const read = reader.read(spread, given);
        return (itemsOf(read) ?? [read]).map((one) =>
          pathIn(one, reader.startsIn),
        );
      });
}
