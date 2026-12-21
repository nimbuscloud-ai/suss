/**
 * How the exit and spawn readers read a name written in a function: as
 * the run's facts for the file say. A reading with no facts, `NO_NAMES`,
 * reads every name as unknown, for a caller that lowers a body on its
 * own. The reading is data and these are plain functions, so a call to
 * one can be followed to its body.
 */

import { askResolution } from "@suss/resolution";

import { nodeKey } from "../facts/keys.js";

import type { Database } from "@suss/datalog";
import type { RustNode } from "../parser.js";

/** A module and a name in it that a name in the source comes from. */
export interface NameOrigin {
  readonly module: string;
  readonly name: string;
}

/** The run's facts, and the file the names are read in. */
export interface NameReading {
  readonly db: Database | null;
  readonly file: string;
}

export const NO_NAMES: NameReading = { db: null, file: "" };

/** The modules and names a name comes from, through `use` declarations and type aliases. */
export function originsOf(
  reading: NameReading,
  name: RustNode,
): readonly NameOrigin[] {
  if (reading.db === null) {
    return [];
  }
  const key = nodeKey(reading.file, name);
  askResolution(reading.db, [key], "wantedNameOrigin");
  return reading.db.lookup("wantedComesFrom", 0, key).map((row) => ({
    module: String(row[1]),
    name: String(row[2]),
  }));
}

/** The last segment of a path as written: `spawn` for `tokio::spawn`. */
export function lastSegmentOf(name: RustNode): string {
  return name.text.split("::").at(-1)?.trim() ?? "";
}

/** Whether a name refers to something the project declares. */
export function isDeclared(reading: NameReading, name: RustNode): boolean {
  return (
    reading.db !== null &&
    reading.db.lookup("binds", 0, nodeKey(reading.file, name)).length > 0
  );
}
