/**
 * What a local written more than once has at each place that reads it.
 *
 * The body of each method, block and lambda with such locals is read once,
 * and so is the file's own. A read that no path gets to, such as one after
 * a `return`, isn't known here, and neither is a name under a syntax error.
 * The caller gives those the key of the whole name, which has every value
 * the name may take.
 */

import {
  type NamePoints,
  NameValues,
  type NameWrite,
  pointsOf,
  statementsOfBody,
} from "@suss/resolution";

import { LAMBDA_TYPE, METHOD_TYPES, statementsOf } from "../ast.js";
import { bodiesIn } from "../body/index.js";
import { KNOWN_CALLS } from "../body/knownCalls.js";
import { collectWrites, contains } from "./locals.js";

import type { Database } from "@suss/datalog";
import type { Body, Variable } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { LocalWrite, NameWrites } from "./locals.js";

/** The locals of a file that have a different value in different places. */
export interface RewrittenNames {
  /** By the key every mention of the name shares. */
  readonly names: ReadonlyMap<string, NameWrites>;
  /** The text of each of them, to rule another identifier out early. */
  readonly texts: ReadonlySet<string>;
  readonly points: NamePoints;
  /** The key of the name behind each read, by the read's key. */
  readonly nameOfRead: ReadonlyMap<string, string>;
  /** What gives a value at each point: a parameter by its variable, and any other write by its place. */
  readonly given: ReadonlyMap<string, Given>;
}

export interface Given {
  readonly write: LocalWrite;
  /** The key of its name. */
  readonly key: string;
}

type Offsets = Pick<RbNode, "startIndex" | "endIndex">;

/** How the caller keys what is in a file. */
export interface KeysOfFile {
  readonly path: string;
  readonly keyOfNode: (node: Offsets) => string;
  readonly keyOfName: (group: NameWrites) => string;
}

/** Reads the bodies with locals they write more than once, or gives null for a file without any. `written` is every name the file writes. */
export function rewrittenNamesIn(
  root: RbNode,
  written: readonly NameWrites[],
  file: KeysOfFile,
): RewrittenNames | null {
  const several = written.filter(
    (group) => group.writes.length > 1 && !isConstant(group),
  );
  if (several.length === 0) {
    return null;
  }
  const { names, askedIn, given } = variablesOf(several, root, file);
  const textAt = ({ startIndex, endIndex }: Offsets): string =>
    source.slice(startIndex - root.startIndex, endIndex - root.startIndex);
  const source = root.text;

  const reads = new Map<string, string | null>();
  const joins = new Map<string, readonly string[]>();
  const nameOfRead = new Map<string, string>();
  for (const [index, [body, asked]] of [...askedIn].entries()) {
    const statements = statementsOfBody(
      body,
      {
        nameOf: (variable) => asked.get(variable)?.id ?? null,
        keyOf: ({ start, end }, use, variable) => {
          const place = { startIndex: start, endIndex: end };
          const key = file.keyOfNode(place);
          // A bare `super` reads every parameter at one place, and `=~` writes every group at one.
          if (textAt(place) !== variable.name) {
            return keyOfOneName(key, variable.name);
          }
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
    points.reads.forEach((point, read) => {
      if (nameOfRead.has(read)) {
        reads.set(read, point);
      }
    });
    points.joins.forEach((inputs, join) => joins.set(join, inputs));
  }
  const texts = new Set([...names.values()].map((group) => group.name));
  return { names, texts, points: { reads, joins }, nameOfRead, given };
}

const keyOfOneName = (key: string, name: string | null): string =>
  `${key}#${name}`;

/** Every name that the file, a method or a lambda in it writes. */
export function writtenNamesIn(root: RbNode): NameWrites[] {
  const definitions = root.descendantsOfType([...METHOD_TYPES, LAMBDA_TYPE]);
  return [null, ...definitions].flatMap((definition) => {
    const body = definition === null ? root : statementsOf(definition);
    return body === null ? [] : collectWrites(definition, body);
  });
}

const isConstant = ({ writes }: NameWrites): boolean =>
  writes.some(({ target }) => target.type === "constant");

interface AskedVariable {
  readonly id: string;
  /** The key of its name, which two blocks that both write `row_id` share. */
  readonly key: string;
}

interface VariablesOfNames extends Pick<RewrittenNames, "names" | "given"> {
  readonly askedIn: ReadonlyMap<Body, ReadonlyMap<Variable, AskedVariable>>;
}

/** The variables behind each name. In Ruby each of those two blocks has a `row_id` of its own. */
function variablesOf(
  groups: readonly NameWrites[],
  root: RbNode,
  file: KeysOfFile,
): VariablesOfNames {
  const bodies = bodiesIn(file.path, root);
  // What the parser couldn't place is in no body.
  const errors = root.descendantsOfType("ERROR");
  const names = new Map<string, NameWrites>();
  const askedIn = new Map<Body, Map<Variable, AskedVariable>>();
  const given = new Map<string, Given>();
  for (const group of groups) {
    const { name, writes } = group;
    const variables = writes.map(({ target }) => {
      const { startIndex, endIndex, type } = target;
      const at = type === "binary" ? endIndex : startIndex;
      return errors.some((error) => contains(error, target))
        ? null
        : bodies.local(name, bodies.around(target), at);
    });
    if (variables.includes(null)) {
      continue;
    }
    const key = file.keyOfName(group);
    names.set(key, group);
    for (const [index, write] of writes.entries()) {
      const variable = variables[index] as Variable;
      const { declaredBy } = variable;
      if (typeof declaredBy === "string") {
        continue;
      }
      const asked = askedIn.get(declaredBy) ?? new Map();
      askedIn.set(declaredBy, asked);
      const id =
        asked.get(variable)?.id ?? `${key} ${variables.indexOf(variable)}`;
      asked.set(variable, { id, key });
      given.set(keyOfWrite(write, file), { write, key });
      if (write.fromParameter) {
        given.set(id, { write, key });
      }
    }
  }
  return { names, askedIn, given };
}

/** Two groups of one regular expression are written at the same node, so their key has the name too. */
function keyOfWrite(
  { target, name }: LocalWrite,
  { keyOfNode }: KeysOfFile,
): string {
  const key = keyOfNode(target);
  return target.type === "binary" ? keyOfOneName(key, name) : key;
}

/** How the caller keys and describes what a write gives. */
export interface ValuesOfFile extends KeysOfFile {
  readonly keyOfValue: (value: RbNode) => string;
  /** The value is null for a write that doesn't say what the name gets. */
  readonly describe: (
    write: LocalWrite,
  ) => Pick<NameWrite, "value" | "placeholder" | "construction">;
}

/** States what each read of the names has, under the read's own key. */
export function stateRewrittenReads(
  db: Database,
  { points, nameOfRead, given }: RewrittenNames,
  file: ValuesOfFile,
): void {
  const values = new NameValues(points, {
    describe: (point) => {
      const write = given.get(point)?.write;
      if (write === undefined) {
        return { isStated: false, placeholder: false, construction: null };
      }
      const { value, placeholder, construction } = file.describe(write);
      // An entry of `*args` is an argument, and the source writes no expression for it either.
      const isArgument = write.value === null && value !== null;
      return {
        isStated: write.fromParameter || value !== null,
        placeholder,
        construction,
        isPassed: write.fromParameter || isArgument,
      };
    },
    // What a parameter gets is on the name's own key, where the callers and the loops state it.
    valueOf: (point) => {
      const { write, key } = given.get(point) ?? { write: null, key: point };
      if (write === null || write.fromParameter) {
        return key;
      }
      return write.value === null
        ? (file.describe(write).value ?? key)
        : file.keyOfValue(write.value);
    },
  });
  for (const read of points.reads.keys()) {
    values.stateRead(db, read, read);
    db.add("readsName", [read, nameOfRead.get(read) as string]);
  }
}

/** Whether the first thing a name has is what a caller or a loop gives it. */
export function startsAsParameter({ writes }: NameWrites): boolean {
  return writes.some((write) => write.fromParameter);
}
