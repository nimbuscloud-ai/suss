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
import {
  fromStoredNames,
  type NamesRead,
  type StoredNames,
  toStoredNames,
} from "./storedNames.js";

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
  /** Every key starts with it. */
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

export class ReadsOfNames {
  private read: NamesRead | null = null;
  private keys: ReadonlyMap<string, string> | null = null;
  private names: ReadonlySet<string> | null = null;

  /**
   * The bodies are read when somebody asks about a read for the first time,
   * and never when `stored` has what an earlier run found in the same text.
   */
  constructor(
    private readonly askedIn: () => AskedInBodies,
    private readonly file: PlacesOfFile,
    private readonly stored: StoredNames | null,
  ) {}

  /** Where each read got its value, whatever key the facts have for it. */
  get points(): NamePoints {
    return this.all().points;
  }

  /** The key the facts have for a read, or null when it's no read of these names or no path gets to it. */
  keyOf(read: string): string | null {
    return this.keyOfEach().get(read) ?? null;
  }

  /** The key of the name behind a read. */
  nameOf(read: string): string | null {
    return this.all().variableOf.get(read)?.key ?? null;
  }

  /** Whether a name with this key was asked about, also when nothing reads it. */
  hasName(key: string): boolean {
    this.names ??= new Set(this.all().variables.map((one) => one.key));
    return this.names.has(key);
  }

  /** What the next run needs, so that it doesn't have to read the bodies again. */
  toStore(): StoredNames {
    return this.stored ?? toStoredNames(this.all(), this.file.path);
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
    const values = new NameValues(this.points, written);
    for (const [read, key] of this.keyOfEach()) {
      if (read !== key) {
        continue;
      }
      values.stateRead(db, read, read);
      const name = this.nameOf(read);
      if (name !== null && isOfModule(name)) {
        db.add("readsName", [read, name]);
      }
    }
  }

  private all(): NamesRead {
    this.read ??=
      this.stored === null
        ? this.readBodies()
        : fromStoredNames(this.stored, this.file.path);
    return this.read;
  }

  private keyOfEach(): ReadonlyMap<string, string> {
    this.keys ??= this.keyed(this.all());
    return this.keys;
  }

  private keyed({ variables, points }: NamesRead): ReadonlyMap<string, string> {
    const keyOf = new Map<string, string>();
    // What a parameter starts with has the id of the variable as its point.
    const keyOfPoint = new Map<Point, string>(
      variables.map(({ id, key }) => [id, key]),
    );
    for (const [read, point] of points.reads) {
      const isAlone = point === null || this.file.keepsEveryRead;
      const key = isAlone ? read : (keyOfPoint.get(point) ?? read);
      keyOf.set(read, key);
      if (point !== null) {
        keyOfPoint.set(point, key);
      }
    }
    return keyOf;
  }

  private readBodies(): NamesRead {
    const variables: AskedVariable[] = [];
    const reads = new Map<string, Point | null>();
    const joins = new Map<Point, readonly Point[]>();
    const variableOf = new Map<string, AskedVariable>();
    for (const [index, [body, asked]] of [...this.askedIn()].entries()) {
      variables.push(...asked.values());
      const statements = statementsOfBody(
        body,
        {
          nameOf: (variable) => asked.get(variable)?.id ?? null,
          keyOf: (place, use, variable) => {
            const key = this.file.keyOf(place, use, variable);
            const one = asked.get(variable);
            if (use === "read" && key !== null && one !== undefined) {
              variableOf.set(key, one);
            }
            return key;
          },
        },
        this.file.known,
      );
      const points = pointsOf(statements, `${this.file.path}:join${index}.`);
      points.joins.forEach((inputs, join) => joins.set(join, inputs));
      points.reads.forEach((point, read) => reads.set(read, point));
    }
    return { variables, points: { reads, joins }, variableOf };
  }
}
