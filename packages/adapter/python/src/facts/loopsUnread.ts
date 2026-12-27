/**
 * The functions with a loop that suss threw an error on. What a loop imports
 * is one part of its file, so a bug there leaves that loop unread and the
 * rest of the file is read as always. The run lists the function, so routes
 * that are missing aren't the only sign of the bug.
 */

import path from "node:path";

import { unreadFunction } from "@suss/extractor";
import { hole } from "@suss/values";

import { enclosingFunction, field, rangeOf } from "../ast.js";

import type { Database } from "@suss/datalog";
import type { UnreadFunction } from "@suss/extractor";
import type { PyNode } from "../parser.js";
import type { ValueReader } from "../values/folderEvaluator.js";

const unreadByRun = new WeakMap<Database, UnreadFunction[]>();

export function loopsUnread(db: Database): readonly UnreadFunction[] {
  return unreadByRun.get(db) ?? [];
}

interface ReadAt {
  readonly db: Database;
  readonly file: string;
  readonly node: PyNode;
}

/** What `read` gives, or `otherwise` when suss throws on it, which lists the function around the node. */
export function unlessItThrows<T>(at: ReadAt, otherwise: T, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const known = unreadByRun.get(at.db) ?? [];
    known.push(unreadFunction({ ...placeOf(at), missing: "calls" }, error));
    unreadByRun.set(at.db, known);
    return otherwise;
  }
}

function placeOf({
  file,
  node,
}: ReadAt): Pick<UnreadFunction, "file" | "line" | "name"> {
  const around = enclosingFunction(node);
  return around === null
    ? { file, line: 1, name: path.basename(file) }
    : {
        file,
        line: rangeOf(around).start,
        name: field(around, "name")?.text ?? path.basename(file),
      };
}

/** The same reader, which takes a value that suss throws on as one it can't read. */
export function readerThatGoesOn(
  read: ValueReader,
  { db, file }: Pick<ReadAt, "db" | "file">,
): ValueReader {
  return (node, given) =>
    unlessItThrows({ db, file, node }, hole("value"), () => read(node, given));
}
