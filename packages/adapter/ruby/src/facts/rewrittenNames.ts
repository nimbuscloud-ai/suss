/**
 * What a local written more than once has at each place that reads it.
 *
 * The body of each method, block and lambda with such locals is read once,
 * when somebody asks, and so is the file's own. A read that no path gets to, such as one after
 * a `return`, isn't known here, and neither is a name under a syntax error.
 * The caller gives those the key of the whole name, which has every value
 * the name may take.
 */

import {
  type AskedInBodies,
  type AskedVariable,
  type NameWrite,
  ReadsOfNames,
  type WrittenPoints,
} from "@suss/resolution";

import { LAMBDA_TYPE, METHOD_TYPES, statementsOf } from "../ast.js";
import { bodiesOf } from "../body/index.js";
import { KNOWN_CALLS } from "../body/knownCalls.js";
import { collectWrites, contains } from "./locals.js";

import type { Database } from "@suss/datalog";
import type { Body, Variable } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { LocalWrite, NameWrites } from "./locals.js";

/** The locals of a file that have a different value in different places. */
export interface RewrittenNames {
  /** What they're called, to rule another identifier out before anybody reads the bodies. */
  readonly texts: ReadonlySet<string>;
  readonly reads: ReadsOfNames;
  /** The variables behind them, found when somebody asks for the first time. */
  readonly variables: () => VariablesOfNames;
}

export interface VariablesOfNames {
  /** By the key every mention of the name shares. */
  readonly names: ReadonlyMap<string, NameWrites>;
  readonly askedIn: AskedInBodies;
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

export interface NamesOfFile extends KeysOfFile {
  /** Every name the file writes. */
  readonly written: readonly NameWrites[];
  readonly keepsEveryRead: boolean;
}

/** The locals a file writes more than once, or null for a file without any. */
export function rewrittenNamesIn(
  root: RbNode,
  file: NamesOfFile,
): RewrittenNames | null {
  const several = file.written.filter(
    (group) => group.writes.length > 1 && !isConstant(group),
  );
  if (several.length === 0) {
    return null;
  }
  let found: VariablesOfNames | null = null;
  const variables = (): VariablesOfNames => {
    found ??= variablesOf(several, root, file);
    return found;
  };
  const source = root.text;
  const textAt = ({ startIndex, endIndex }: Offsets): string =>
    source.slice(startIndex - root.startIndex, endIndex - root.startIndex);

  const reads = new ReadsOfNames(() => variables().askedIn, {
    path: file.path,
    keyOf: ({ start, end }, use, { name }) => {
      const place = { startIndex: start, endIndex: end };
      const key = file.keyOfNode(place);
      if (textAt(place) === name) {
        return key;
      }
      // A bare `super` reads every parameter at one place, and `=~` writes every group at one.
      return use === "read" ? null : keyOfOneName(key, name);
    },
    known: KNOWN_CALLS,
    keepsEveryRead: file.keepsEveryRead,
  });
  const texts = new Set(several.map((group) => group.name));
  return { texts, reads, variables };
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

/** The variables behind each name. Two blocks that both write `row_id` each have one of their own, and the names share a key. */
function variablesOf(
  groups: readonly NameWrites[],
  root: RbNode,
  file: KeysOfFile,
): VariablesOfNames {
  const bodies = bodiesOf(root, file.path);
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

/** States what each read of the names has. */
export function stateRewrittenReads(
  db: Database,
  { reads, variables }: RewrittenNames,
  file: ValuesOfFile,
): void {
  const { names, given } = variables();
  const written: WrittenPoints = {
    describe: (point) => {
      const write = given.get(point)?.write;
      if (write === undefined) {
        return { isStated: false, placeholder: false, construction: null };
      }
      const { value, placeholder, construction } = file.describe(write);
      return {
        isStated: write.fromParameter || value !== null,
        placeholder,
        construction,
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
  };
  reads.state(db, written, (name) => names.get(name)?.owner === null);
}

/** Whether the first thing a name has is what a caller or a loop gives it. */
export function startsAsParameter({ writes }: NameWrites): boolean {
  return writes.some((write) => write.fromParameter);
}
