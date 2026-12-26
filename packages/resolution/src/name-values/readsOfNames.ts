/**
 * What each read of a file's rewritten names has, for an adapter whose
 * facts have a key for every read.
 *
 * Reads that every path gives the same thing share one key, so one fact
 * does for all of them. A read of what a caller passed has the key of the
 * parameter, as a read of a parameter that's never written again does.
 */

import { type KnownCalls, statementsOfBody } from "./fromBody.js";
import { type NamePoints, type Point, pointsOf } from "./points.js";
import { NameValues, type WrittenPoints } from "./stated.js";

import type { Database } from "@suss/datalog";
import type { Body, Place, Variable } from "../body/body.js";

/** A variable whose reads a caller asks about. */
export interface AskedVariable {
  /** Different for each variable, also for two with the same key. */
  readonly id: string;
  /** The key the facts give its name. */
  readonly key: string;
}

export type AskedInBodies = ReadonlyMap<
  Body,
  ReadonlyMap<Variable, AskedVariable>
>;

/** How a language keys the places of a file. */
export interface PlacesOfFile {
  readonly path: string;
  /** The key of a read or a write, or null for one to leave out. */
  readonly keyOf: (
    place: Place,
    use: "read" | "write",
    variable: Variable,
  ) => string | null;
  readonly known: Partial<KnownCalls>;
  /** Whether every read keeps a key of its own, for a reader that wants to show the step through the name. */
  readonly keepsEveryRead: boolean;
}

interface Found {
  readonly points: NamePoints;
  /** The key of the name behind each read. */
  readonly nameOf: ReadonlyMap<string, string>;
  /** The key the facts have for each read. */
  readonly keyOf: ReadonlyMap<string, string>;
}

export class ReadsOfNames {
  private found: Found | null = null;

  /** The bodies are read when somebody asks about a read for the first time. */
  constructor(
    private readonly askedIn: () => AskedInBodies,
    private readonly file: PlacesOfFile,
  ) {}

  /** Where each read got its value, whatever key the facts have for it. */
  get points(): NamePoints {
    return this.all().points;
  }

  /** The key the facts have for a read, or null when it's no read of these names or no path gets to it. */
  keyOf(read: string): string | null {
    return this.all().keyOf.get(read) ?? null;
  }

  /** The key of the name behind a read. */
  nameOf(read: string): string | null {
    return this.all().nameOf.get(read) ?? null;
  }

  /**
   * States what the reads have. `readsName` leads from a read to its name,
   * for a caller that wants to know what a module exports the name as, so
   * only the module's own names need it.
   */
  state(
    db: Database,
    written: WrittenPoints,
    isOfModule: (name: string) => boolean,
  ): void {
    const { points, nameOf, keyOf } = this.all();
    const values = new NameValues(points, written);
    for (const [read, key] of keyOf) {
      if (read !== key) {
        continue;
      }
      values.stateRead(db, read, read);
      const name = nameOf.get(read);
      if (name !== undefined && isOfModule(name)) {
        db.add("readsName", [read, name]);
      }
    }
  }

  private all(): Found {
    this.found ??= this.find();
    return this.found;
  }

  private find(): Found {
    const reads = new Map<string, Point | null>();
    const joins = new Map<Point, readonly Point[]>();
    const nameOf = new Map<string, string>();
    const keyOf = new Map<string, string>();
    for (const [index, [body, asked]] of [...this.askedIn()].entries()) {
      const statements = statementsOfBody(
        body,
        {
          nameOf: (variable) => asked.get(variable)?.id ?? null,
          keyOf: (place, use, variable) => {
            const key = this.file.keyOf(place, use, variable);
            const name = asked.get(variable)?.key;
            if (use === "read" && key !== null && name !== undefined) {
              nameOf.set(key, name);
            }
            return key;
          },
        },
        this.file.known,
      );
      const points = pointsOf(statements, `${this.file.path}:join${index}.`);
      points.joins.forEach((inputs, join) => joins.set(join, inputs));

      // What a parameter starts with has the id of the variable as its key.
      const keyOfPoint = new Map<Point, string>(
        [...asked.values()].map(({ id, key }) => [id, key]),
      );
      for (const [read, point] of points.reads) {
        const isAlone = point === null || this.file.keepsEveryRead;
        const key = isAlone ? read : (keyOfPoint.get(point) ?? read);
        reads.set(read, point);
        keyOf.set(read, key);
        if (point !== null) {
          keyOfPoint.set(point, key);
        }
      }
    }
    return { points: { reads, joins }, nameOf, keyOf };
  }
}
