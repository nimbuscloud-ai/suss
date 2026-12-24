/**
 * The body an adapter makes. It says how to make the steps, and they are
 * made when somebody reads them for the first time. Once the facts of the
 * body are stated, `drop` lets go of them again.
 *
 * An adapter first finds out who declares each name. That pass makes one
 * of these for each function, class and file, and declares its variables.
 */

import { numberParts } from "./numbering.js";

import type { Body, Expression, Parameter, Steps, Variable } from "./body.js";
import type { Offsets } from "./numbering.js";

/** What is only known once the syntax inside is read. */
export interface Contents {
  readonly receiver: Variable | null;
  readonly parameters: readonly Parameter[];
  readonly returnType: Expression | null;
  readonly steps: Steps;
}

export interface BodyOptions
  extends Pick<
    Body,
    "kind" | "startsAt" | "takesListApart" | "starts" | "isAsync"
  > {
  /** The body it's written in, or the path of the file for the body of a file. */
  readonly around: MadeBody | string;
  /**
   * Reads the syntax. It runs again when somebody reads the steps after
   * they were dropped, and has to use the same variables and inner bodies.
   */
  readonly contents: (body: MadeBody) => Contents;
}

export class MadeBody implements Body {
  readonly kind: Body["kind"];
  readonly startsAt: number;
  readonly takesListApart: boolean;
  readonly starts: Body["starts"];
  readonly isAsync: boolean;
  readonly around: MadeBody | null;
  readonly places: FilePlaces;

  private readonly make: BodyOptions["contents"];
  private made: Contents | null = null;
  private ownKey: string | null = null;
  private readonly timesDeclared = new Map<string, number>();
  private readonly temporaries: Variable[] = [];
  private temporariesInUse = 0;

  constructor(options: BodyOptions) {
    this.kind = options.kind;
    this.startsAt = options.startsAt;
    this.takesListApart = options.takesListApart;
    this.starts = options.starts;
    this.isAsync = options.isAsync;
    this.make = options.contents;
    if (typeof options.around === "string") {
      this.around = null;
      this.ownKey = `${options.around}#`;
      this.places = new FilePlaces();
      return;
    }
    this.around = options.around;
    this.places = options.around.places;
  }

  /** The body around it gives it its key, so that one is made first. */
  get key(): string {
    if (this.ownKey === null) {
      this.around?.contents();
    }

    if (this.ownKey === null) {
      throw new Error(
        `The ${this.kind} at ${this.startsAt} isn't a value in the body around it, ${this.around?.key}`,
      );
    }
    return this.ownKey;
  }

  get receiver(): Variable | null {
    return this.contents().receiver;
  }

  get parameters(): readonly Parameter[] {
    return this.contents().parameters;
  }

  get returnType(): Expression | null {
    return this.contents().returnType;
  }

  get steps(): Steps {
    return this.contents().steps;
  }

  /**
   * A variable the source declares here. The adapter calls this once for
   * each, in the order of the source, before anybody reads the steps.
   */
  declare(name: string, isMember = false): Variable {
    const nth = this.timesDeclared.get(name) ?? 0;
    this.timesDeclared.set(name, nth + 1);
    return { name, declaredBy: this, nth, isMember };
  }

  /**
   * A variable nobody wrote, for the steps that `contents` makes. After
   * `drop` the same ones come back in the same order, since an inner body
   * may read one, as for a default that Python works out at the `def`.
   */
  temporary(): Variable {
    const nth = this.temporariesInUse;
    this.temporariesInUse += 1;
    const known = this.temporaries[nth];
    if (known !== undefined) {
      return known;
    }
    const made = { name: null, declaredBy: this, nth, isMember: false };
    this.temporaries.push(made);
    return made;
  }

  /** Lets go of the steps. The keys and the places stay. */
  drop(): void {
    this.made = null;
  }

  private contents(): Contents {
    if (this.made !== null) {
      return this.made;
    }
    // Before the steps, since the key may need the body around it.
    const { key } = this;
    this.temporariesInUse = 0;
    const made = this.make(this);
    this.places.set(
      key,
      this.startsAt,
      numberParts(this, made, (inner, innerKey) => {
        if (inner instanceof MadeBody) {
          inner.isKnownAs(innerKey, this);
        }
      }),
    );
    this.made = made;
    return made;
  }

  /** Throws for a body that is a value twice, or in another body than the one around it, since the order of the reads would then decide its key. */
  private isKnownAs(key: string, usedIn: MadeBody): void {
    if (
      this.around !== usedIn ||
      (this.ownKey !== null && this.ownKey !== key)
    ) {
      throw new Error(
        `The ${this.kind} at ${this.startsAt} can't be ${key}: it's ${this.ownKey ?? "a value"} in ${this.around?.key}`,
      );
    }
    this.ownKey = key;
  }
}

/** Where the steps and expressions of a file are, by key, to print a line. No fact is made from it. */
export class FilePlaces {
  private readonly byBody = new Map<
    string,
    { readonly startsAt: number; readonly offsets: Offsets }
  >();

  set(body: string, startsAt: number, offsets: Offsets): void {
    this.byBody.set(body, { startsAt, offsets });
  }

  /** The offsets in the file of what `keyOfPlace` gave this key to, or null when its body was never made. */
  at(key: string): { readonly start: number; readonly end: number } | null {
    const colon = key.lastIndexOf(":");
    const body = this.byBody.get(key.slice(0, colon));
    const at = Number(key.slice(colon + 1)) * 2;
    const start = body?.offsets[at];
    const end = body?.offsets[at + 1];
    return body === undefined || start === undefined || end === undefined
      ? null
      : { start: body.startsAt + start, end: body.startsAt + end };
  }
}
