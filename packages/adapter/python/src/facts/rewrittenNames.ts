/**
 * What a name written more than once has at each place that reads it.
 *
 * The caller says which names a file writes and where. The body of each
 * function with such names is read once. A read that no path gets to, such
 * as one after a `return`, isn't known here, and neither is a name that a
 * class body has for itself or one under a syntax error. The caller gives
 * those the key of the whole name, which has every value the name may take.
 */

import {
  keyOfWrite,
  type NamePoints,
  NameValues,
  pointsOf,
  statementsOfBody,
  type WrittenPoint,
} from "@suss/resolution";

import { bodiesIn } from "../body/index.js";
import { KNOWN_CALLS } from "../body/knownCalls.js";

import type { Database } from "@suss/datalog";
import type { Body, Variable } from "@suss/resolution/body";
import type { FileScopes, Scope } from "../body/index.js";
import type { PyNode } from "../parser.js";

/** One write to a name in a scope, before its value is keyed. */
export interface RawWrite {
  /** The expression written, or null when the write states no value of its own. */
  value: PyNode | null;
  /** A value the source never writes out, such as the argument a parameter receives. */
  given: string | null;
  /** The node whose position orders this write among the scope's others. */
  at: PyNode;
  /** The name in the source that gets the value. */
  target: PyNode;
  /** Whether the write is a direct statement of the scope's own statement list. */
  direct: boolean;
  /** The call a `with` opened, when this write is the `as` target of one. */
  entered?: PyNode;
  /** The list an unpacked target takes one entry of, and which entry the name gets. */
  taken?: { list: PyNode; entry: number };
}

/** A name with the function or module it belongs to, and the places that write it. */
export interface WrittenName {
  /** The key the facts give the name. */
  readonly key: string;
  readonly name: string;
  /** The function it is a local of, or null for the module's. */
  readonly owner: PyNode | null;
  /** The name in the parameter list, when the name starts as what a caller passes. */
  readonly parameter: PyNode | null;
  /** The writes after that, without the ones a comprehension makes. */
  readonly writes: readonly RawWrite[];
  /** What each comprehension in the scope writes to a variable of its own with this name, which the facts give the same key. */
  readonly inComprehensions: readonly RawWrite[];
}

/** What the caller knows about the names of a file. */
export interface NamesOfFile {
  readonly path: string;
  /** Every import statement. */
  readonly imports: readonly PyNode[];
  readonly written: readonly WrittenName[];
  /** The key of the node with these offsets. */
  readonly keyAt: (at: Pick<PyNode, "startIndex" | "endIndex">) => string;
}

/** The names of a file that have a different value in different places. */
export interface RewrittenNames {
  /** By the name's key. */
  readonly names: ReadonlyMap<string, WrittenName>;
  /** The text of each of them, to rule another identifier out early. */
  readonly texts: ReadonlySet<string>;
  readonly points: NamePoints;
  /** The key of the name behind each read, by the read's key. */
  readonly nameOfRead: ReadonlyMap<string, string>;
}

/** Reads the bodies with names they write more than once, or gives null for a file without any. */
export function rewrittenNamesIn(
  root: PyNode,
  file: NamesOfFile,
): RewrittenNames | null {
  const several = file.written.filter(hasSeveralValues);
  const imported = several.length === 0 ? null : importedNamesIn(file.imports);
  const names = new Map(
    several
      .filter((one) => imported?.has(one.name) !== true)
      .filter((one) => !isOutsideEveryBody(one))
      .map((one) => [one.key, one]),
  );
  if (names.size === 0) {
    return null;
  }

  const reads = new Map<string, string | null>();
  const joins = new Map<string, readonly string[]>();
  const nameOfRead = new Map<string, string>();
  const askedIn = askedInEachBody(names.values(), bodiesIn(file.path, root));
  for (const [index, [body, asked]] of [...askedIn].entries()) {
    const statements = statementsOfBody(
      body,
      {
        nameOf: (variable) => asked.get(variable)?.id ?? null,
        keyOf: ({ start, end }, use, variable) => {
          const key = file.keyAt({ startIndex: start, endIndex: end });
          const name = asked.get(variable)?.key;
          if (use === "read" && name !== undefined) {
            nameOfRead.set(key, name);
          }
          return key;
        },
      },
      KNOWN_CALLS,
    );
    const points = pointsOf(statements, `${file.path}:join${index}.`);
    points.reads.forEach((point, read) => reads.set(read, point));
    points.joins.forEach((inputs, join) => joins.set(join, inputs));
  }
  const texts = new Set([...names.values()].map((one) => one.name));
  return { names, texts, points: { reads, joins }, nameOfRead };
}

interface AskedVariable {
  /** Different for each variable, also for two with the same key. */
  readonly id: string;
  /** The key the facts give its name. */
  readonly key: string;
}

function askedInEachBody(
  names: Iterable<WrittenName>,
  bodies: FileScopes,
): Map<Body, Map<Variable, AskedVariable>> {
  const askedIn = new Map<Body, Map<Variable, AskedVariable>>();
  const ask = ({ body, names }: Scope, name: string, one: AskedVariable) => {
    const variable = names.get(name);
    if (variable !== undefined) {
      const asked = askedIn.get(body) ?? new Map<Variable, AskedVariable>();
      askedIn.set(body, asked.set(variable, one));
    }
  };
  for (const { key, name, owner, inComprehensions } of names) {
    const scope = owner === null ? bodies.file : bodies.of(owner);
    ask(scope, name, { id: key, key });
    for (const { at } of inComprehensions) {
      if (at.parent !== null) {
        const id = `${key}@${at.parent.startIndex}`;
        ask(bodies.of(at.parent), name, { id, key });
      }
    }
  }
  return askedIn;
}

/** How the caller keys and describes what a write gives. */
export interface ValuesOfFile {
  readonly keyOfNode: (node: PyNode) => string;
  readonly keyOfValue: (value: PyNode) => string;
  /** The text of a value built where it is written, or null for any other. */
  readonly constructionOf: (value: PyNode) => string | null;
  /** The key of the argument that a name takes out of `*args`, or null for any other write. */
  readonly keyTakenBy: (write: RawWrite) => string | null;
}

/** States what each read of the names has, under the read's own key. */
export function stateRewrittenReads(
  db: Database,
  { names, points, nameOfRead }: RewrittenNames,
  file: ValuesOfFile,
): void {
  const given = new Map<string, Given>();
  for (const { key, parameter, writes, inComprehensions } of names.values()) {
    if (parameter !== null) {
      given.set(key, { of: "caller", key });
    }
    for (const write of [...writes, ...inComprehensions]) {
      const taken = file.keyTakenBy(write);
      given.set(
        file.keyOfNode(write.target),
        taken === null
          ? { of: "write", write }
          : { of: "argument", key: taken },
      );
      if (write.entered !== undefined) {
        const opened = keyOfWrite(file.keyOfNode(write.target));
        db.add("entersAs", [opened, file.keyOfValue(write.entered)]);
      }
    }
  }
  const values = new NameValues(points, {
    describe: (point) => describeGiven(given.get(point), file),
    valueOf: (point) => keyOfGiven(point, given.get(point), file),
  });
  for (const read of points.reads.keys()) {
    values.stateRead(db, read, read);
    db.add("readsName", [read, nameOfRead.get(read) as string]);
  }
}

/** What writes a name that gets an element, which other facts describe. */
const LOOPS: ReadonlySet<string> = new Set(["for_statement", "for_in_clause"]);

type Given =
  | { readonly of: "caller" | "argument"; readonly key: string }
  | { readonly of: "write"; readonly write: RawWrite };

function describeGiven(
  given: Given | undefined,
  { constructionOf }: ValuesOfFile,
): WrittenPoint {
  const plain = { isStated: true, placeholder: false, construction: null };
  if (given === undefined) {
    return { ...plain, isStated: false };
  }
  if (given.of !== "write") {
    return { ...plain, isPassed: true };
  }
  if (given.write.entered !== undefined) {
    return plain;
  }
  const { value, at } = given.write;
  return value === null
    ? { ...plain, isStated: false, hasFacts: LOOPS.has(at.type) }
    : {
        ...plain,
        placeholder: value.type === "none",
        construction: constructionOf(value),
      };
}

/** A name a `with` opened is keyed by its write, since only a pack knows what the object gives. */
function keyOfGiven(
  point: string,
  given: Given | undefined,
  { keyOfValue }: ValuesOfFile,
): string {
  if (given !== undefined && given.of !== "write") {
    return given.key;
  }
  const value = given?.write.value ?? null;
  return value === null ? keyOfWrite(point) : keyOfValue(value);
}

/** Whether the facts under the name's one key mix values that different reads have. */
const hasSeveralValues = ({
  writes,
  parameter,
  inComprehensions,
}: WrittenName): boolean =>
  writes.length + inComprehensions.length + (parameter === null ? 0 : 1) > 1;

/** What no body has in it: syntax the parser couldn't place, and the bound of a type parameter. */
const IN_NO_BODY: ReadonlySet<string> = new Set(["ERROR", "type_parameter"]);

const isOutsideEveryBody = ({
  owner,
  writes,
  inComprehensions,
}: WrittenName): boolean =>
  [owner, ...[...writes, ...inComprehensions].map(({ target }) => target)].some(
    (one) => {
      for (let at = one; at !== null; at = at.parent) {
        if (IN_NO_BODY.has(at.type)) {
          return true;
        }
      }
      return false;
    },
  );

/**
 * The names a file imports, in a function or not. An import gives a name a
 * value without a write the caller lists, so such a name is left out.
 */
function importedNamesIn(imports: readonly PyNode[]): ReadonlySet<string> {
  return new Set(
    imports
      .flatMap((one) => one.descendantsOfType("identifier"))
      .map((one) => one.text),
  );
}
