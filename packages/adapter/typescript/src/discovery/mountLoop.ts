/**
 * A mount call written inside a loop over a list of routers, taken entry
 * by entry: `routes.forEach((r) => app.use(r.path, r.route))` is one
 * mount per entry of `routes`, each with that entry's own prefix and
 * router.
 *
 * The mount scan asks what each argument is for one entry through an
 * `ArgumentReader`, and a mount outside a loop has one reader that gives
 * every argument as it is written. A list that isn't written out in full
 * gives none, since a missing entry is a mount nobody would hear about.
 */

import { Node } from "ts-morph";

import { type LoopedRead, loopedReadOf } from "@suss/resolution";

import { valuesOfEachWrite } from "../facts/assignments.js";
import { globalNameOf, nodeId } from "../facts/extract.js";
import { localOf } from "../facts/localReads.js";
import { peelSyntax, peelValue } from "../walk/unwrap.js";
import { folderReadersOf } from "./folderMounts.js";
import { changeToList, changeToLocal, type ListChange } from "./listChanges.js";
import {
  arrayElementsOf,
  arrayLiteralOf,
  objectLiteralOf,
  propertiesOf,
  propertyNameOf,
  propertyOf,
  propertyValueOf,
  stringReadOf,
} from "./resolveValue.js";

import type { CallExpression, Expression, VariableDeclaration } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

/** What the arguments of a mount call are, for one time the call runs. */
export interface ArgumentReader {
  /** The string an argument comes to, and whether it is only a default. */
  text(argument: Node): { text: string | null; defaulted: boolean };
  /** The expression an argument is here, or the argument itself when nothing says. */
  value(argument: Node): Node;
}

/** The readers for a mount call, and the parts of the list they were read from. */
export interface MountReaders {
  readers: readonly ArgumentReader[];
  /** Reads each argument as it is written, whether or not the call is in a loop. */
  asWritten: ArgumentReader;
  /** The literals the list is written with, by node id, when the call is in a loop over one. */
  listedIn: readonly string[];
  /** What may change the list before the loop runs. */
  changedAt?: ListChange;
}

/** The values a list is written with, and what may change them before they are read. */
export interface ListedValues {
  values: Node[];
  changedAt: ListChange | null;
}

/** One entry of a list: an element, or a key and its value from an object's entries. */
interface ListEntry {
  key: string | null;
  value: Node;
}

interface ReadList {
  entries: ListEntry[];
  literals: Node[];
  /** What may change the list, or null when nothing does. */
  changedAt: ListChange | null;
}

/** `open` has the lists and names being read, which stops one that spreads itself. */
interface ListRead {
  resolution: ResolutionStore;
  open: Set<Node>;
}

/** How each way of listing an object's contents makes its entries. */
const OBJECT_LISTINGS: Readonly<Record<string, "entries" | "values">> = {
  "Object.entries": "entries",
  "Object.values": "values",
};

/**
 * One reader per entry for a call inside a loop over a list written out
 * in the project, and otherwise one that reads the call as it is written.
 * `parts` are the expressions that may read off the entry, for a call
 * with some of them inside an argument, as `{ prefix: r.prefix }` has.
 */
export function mountReadersOf(
  call: CallExpression,
  resolution: ResolutionStore | undefined,
  parts: readonly Node[] = call.getArguments(),
): MountReaders {
  const asWritten = writtenReader(resolution);
  const outsideALoop: MountReaders = {
    readers: [asWritten],
    asWritten,
    listedIn: [],
  };
  if (resolution === undefined) {
    return outsideALoop;
  }

  const overAFolder = folderReadersOf(call, parts, resolution);
  if (overAFolder !== null) {
    return { ...outsideALoop, readers: overAFolder };
  }

  const reads = new Map<Node, LoopedRead>();
  for (const part of parts) {
    collectLoopedReads(part, resolution, reads);
  }
  const lists = new Set([...reads.values()].map((read) => read.over));
  const [over] = lists;
  if (over === undefined || lists.size > 1) {
    return outsideALoop;
  }

  const collection = resolution.factAccess().nodeOf(over);
  const list =
    collection === undefined
      ? null
      : readList(collection, { resolution, open: new Set() });
  if (list === null || list.entries.length === 0) {
    return outsideALoop;
  }
  return {
    readers: list.entries.map((entry) => entryReader(entry, reads, resolution)),
    asWritten,
    listedIn: list.literals.map(nodeId),
    ...(list.changedAt === null ? {} : { changedAt: list.changedAt }),
  };
}

/**
 * Every value in a list written out in full, with what it spreads in, or
 * null when part of it isn't written. An empty list that something may
 * add to gives null too, since nothing says what its values are.
 */
export function listedValuesOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): ListedValues | null {
  const list =
    resolution === undefined
      ? null
      : readList(value, { resolution, open: new Set() });
  if (
    list === null ||
    (list.changedAt !== null && list.entries.length === 0) ||
    list.entries.some((entry) => entry.key !== null)
  ) {
    return null;
  }
  return {
    values: list.entries.map((entry) => entry.value),
    changedAt: list.changedAt,
  };
}

function writtenReader(
  resolution: ResolutionStore | undefined,
): ArgumentReader {
  return {
    text: (argument) => stringReadOf(argument, resolution),
    value: (argument) => argument,
  };
}

/** Notes each part of an argument that reads off a loop's element, such as `r.path` in `/api${r.path}`. */
function collectLoopedReads(
  argument: Node,
  resolution: ResolutionStore,
  reads: Map<Node, LoopedRead>,
): void {
  const written = peelValue(argument);
  const pieces = joinedPieces(written);
  if (pieces !== null) {
    for (const piece of pieces) {
      if (typeof piece !== "string") {
        collectLoopedReads(piece, resolution, reads);
      }
    }
    return;
  }
  if (
    !Node.isIdentifier(written) &&
    !Node.isPropertyAccessExpression(written) &&
    !Node.isElementAccessExpression(written)
  ) {
    return;
  }

  const access = resolution.factAccess();
  access.state(written);
  const read = loopedReadOf(access.db, nodeId(written));
  if (read !== null) {
    reads.set(written, read);
  }
}

/** The pieces a template or a `+` joins into one string, or null for any other expression. */
function joinedPieces(value: Node): (string | Node)[] | null {
  if (Node.isTemplateExpression(value)) {
    return [
      value.getHead().getLiteralText(),
      ...value
        .getTemplateSpans()
        .flatMap((span) => [
          span.getExpression(),
          span.getLiteral().getLiteralText(),
        ]),
    ];
  }
  if (
    Node.isBinaryExpression(value) &&
    value.getOperatorToken().getText() === "+"
  ) {
    return [value.getLeft(), value.getRight()];
  }
  return null;
}

function entryReader(
  entry: ListEntry,
  reads: ReadonlyMap<Node, LoopedRead>,
  resolution: ResolutionStore,
): ArgumentReader {
  const text = (
    argument: Node,
  ): { text: string | null; defaulted: boolean } => {
    const written = peelValue(argument);
    const read = reads.get(written);
    if (read !== undefined) {
      const part = partOf(entry, read.path, resolution);
      return part === null || typeof part === "string"
        ? { text: part, defaulted: false }
        : stringReadOf(part, resolution);
    }

    const pieces = joinedPieces(written);
    if (pieces === null) {
      return stringReadOf(argument, resolution);
    }
    const texts = pieces.map((piece) =>
      typeof piece === "string"
        ? { text: piece, defaulted: false }
        : text(piece),
    );
    return {
      text: texts.some((one) => one.text === null)
        ? null
        : texts.map((one) => one.text).join(""),
      defaulted: texts.some((one) => one.defaulted),
    };
  };

  return {
    text,
    value: (argument) => {
      const read = reads.get(peelValue(argument));
      const part =
        read === undefined ? null : partOf(entry, read.path, resolution);
      return part === null || typeof part === "string" ? argument : part;
    },
  };
}

/** What an entry has under a path of keys: the text of its own key, an expression, or null. */
function partOf(
  entry: ListEntry,
  path: readonly string[],
  resolution: ResolutionStore,
): string | Node | null {
  if (entry.key === null) {
    return valueUnder(entry.value, path, resolution);
  }
  const [half, ...rest] = path;
  if (half === "0" && rest.length === 0) {
    return entry.key;
  }
  return half === "1" ? valueUnder(entry.value, rest, resolution) : null;
}

function valueUnder(
  value: Node,
  path: readonly string[],
  resolution: ResolutionStore,
): Node | null {
  let at: Node | null = value;
  for (const key of path) {
    if (at === null) {
      return null;
    }
    const object = objectLiteralOf(at, resolution);
    at =
      object === null
        ? (arrayElementsOf(at, resolution)?.[Number(key)] ?? null)
        : propertyOf(object, key, resolution);
  }
  return at;
}

/** Every entry of the collection a loop goes over, or null when any of them isn't written out. */
function readList(collection: Node, reading: ListRead): ReadList | null {
  const { resolution } = reading;
  const written = peelValue(collection);
  const listing = Node.isCallExpression(written)
    ? OBJECT_LISTINGS[globalNameOf(peelValue(written.getExpression())) ?? ""]
    : undefined;
  if (Node.isCallExpression(written) && listing !== undefined) {
    const [of] = written.getArguments();
    return of === undefined ? null : objectList(of, listing, reading);
  }

  const local = localOf(peelSyntax(collection));
  if (local !== null && Node.isVariableDeclaration(local)) {
    const values = valuesOfEachWrite(local);
    if (values.length > 1) {
      return listWrittenAgain(local, values, reading);
    }
  }

  const array = arrayLiteralOf(collection, resolution);
  if (array === null || reading.open.has(array)) {
    return null;
  }
  reading.open.add(array);
  const list: ReadList = {
    entries: [],
    literals: [array],
    changedAt: changeToList(array, collection),
  };
  for (const element of arrayElementsOf(array, resolution) ?? []) {
    if (!Node.isSpreadElement(element)) {
      const literal =
        objectLiteralOf(element, resolution) ??
        arrayLiteralOf(element, resolution);
      list.entries.push({ key: null, value: element });
      list.literals.push(...(literal === null ? [] : [literal]));
      continue;
    }

    const spread = readList(element.getExpression(), reading);
    if (spread === null) {
      return null;
    }
    list.entries.push(...spread.entries);
    list.literals.push(...spread.literals);
    list.changedAt ??= spread.changedAt;
  }
  reading.open.delete(array);
  return list;
}

/**
 * The entries of every list a name is set to, when it is set more than
 * once. `routes = [...routes, extra]` spreads the name
 * into its own next value, and that spread adds nothing new.
 */
function listWrittenAgain(
  local: VariableDeclaration,
  values: readonly (Expression | null)[],
  reading: ListRead,
): ReadList | null {
  const list: ReadList = { entries: [], literals: [], changedAt: null };
  if (reading.open.has(local)) {
    return list;
  }
  reading.open.add(local);
  list.changedAt = changeToLocal(local, local.getNameNode());
  for (const value of values) {
    const read = value === null ? null : readList(value, reading);
    list.entries.push(...(read?.entries ?? []));
    list.literals.push(...(read?.literals ?? []));
  }
  reading.open.delete(local);
  return list;
}

function objectList(
  value: Node,
  listing: "entries" | "values",
  { resolution }: ListRead,
): ReadList | null {
  const object = objectLiteralOf(value, resolution);
  if (
    object === null ||
    object.getProperties().some((one) => Node.isSpreadAssignment(one))
  ) {
    return null;
  }

  const entries: ListEntry[] = [];
  for (const property of propertiesOf(object, resolution)) {
    const key = propertyNameOf(property);
    const held = propertyValueOf(property);
    if (key === null || held === null) {
      return null;
    }
    entries.push({ key: listing === "entries" ? key : null, value: held });
  }
  return {
    entries,
    literals: [object],
    changedAt: changeToList(object, value),
  };
}
