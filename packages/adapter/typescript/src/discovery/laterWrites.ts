/**
 * What the project does to an object or a list after writing it out.
 *
 * `{ a }` is what an object starts with. `resolvers.Query.b = own`,
 * `Object.assign(resolvers, more)` and a function it's passed to may add
 * to it, in any file that can reach it. The rules say where the object
 * goes, and this reads what each of those places does with it. A place
 * suss can't follow is listed too, since the object may have more there.
 */

import { Node, SyntaxKind } from "ts-morph";

import { factKeyOf, globalNameOf, nodeId } from "../facts/extract.js";
import {
  ARRAY_RECEIVER_WRITES,
  LANGUAGE_CALLS_READING_ARGUMENTS,
  OBJECT_ASSIGN,
} from "../facts/languageWords.js";
import { inTestFile } from "../testCode.js";
import { leavesArgumentsAlone } from "../values/argumentsLeftAlone.js";
import { isAssignedTo } from "../walk/nameWrites.js";
import { forEachDescendantOfKinds } from "../walk/rawDescent.js";
import { climbSyntax, climbValue, peelValue } from "../walk/unwrap.js";
import { stringValueOf } from "./resolveValue.js";
import { settledUsesOf } from "./settledUses.js";

import type { HeldUses } from "@suss/resolution";
import type {
  ElementAccessExpression,
  PropertyAccessExpression,
  SourceFile,
} from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

/** A property set on an object, with the value when the write is a plain `=`. */
export interface PropertySet {
  readonly name: string;
  readonly value: Node | null;
  readonly at: Node;
}

export interface LaterWrites {
  readonly set: readonly PropertySet[];
  /** Where a property's own value may be changed: written into, as in `resolvers.Query.b = own`, or passed on. */
  readonly reached: readonly { readonly name: string; readonly at: Node }[];
  /** Each object that `Object.assign` copies onto it. */
  readonly copied: readonly Node[];
  /** Where something suss can't follow may add to it. */
  readonly unread: readonly Node[];
}

type Written = Partial<LaterWrites>;

/** What happens to each of these literals later, asked of the store as one question. */
export function laterWritesTo(
  literals: readonly Node[],
  store: ResolutionStore,
): ReadonlyMap<Node, LaterWrites> {
  const uses = usesWithWrites(literals, store);
  return new Map(
    literals.map((literal) => {
      const own = uses.get(nodeId(literal));
      const writes = own === undefined ? [] : writesTo(literal, own, store);
      return [
        literal,
        {
          set: writes.flatMap(({ set = [] }) => set),
          reached: writes.flatMap(({ reached = [] }) => reached),
          copied: writes.flatMap(({ copied = [] }) => copied),
          unread: writes.flatMap(({ unread = [] }) => unread),
        },
      ];
    }),
  );
}

/**
 * Where each literal goes. No fact says what a write is made through
 * until something asks, so this states it in each file that can reach the
 * literal or is given it, and asks again until no other file turns up.
 */
function usesWithWrites(
  literals: readonly Node[],
  store: ResolutionStore,
): ReadonlyMap<string, HeldUses> {
  const { nodeOf } = store.factAccess();
  const keys = literals.map(nodeId);
  const read = new Set<SourceFile>();
  stateWritesIn(
    [...filesOf(literals)].flatMap((file) => store.readPossibleCallersOf(file)),
    read,
    store,
  );
  for (;;) {
    const uses = settledUsesOf(keys, store, { takenOut: true });
    const places = [...uses.values()].flatMap((one) =>
      one.places.flatMap((key) => nodeOf(key) ?? []),
    );
    if (!stateWritesIn(filesOf(places), read, store)) {
      return uses;
    }
  }
}

function filesOf(nodes: readonly Node[]): ReadonlySet<SourceFile> {
  return new Set(nodes.map((node) => node.getSourceFile()));
}

/** States what each write in these files is made through, and says whether a file not in `read` had one. */
function stateWritesIn(
  files: Iterable<SourceFile>,
  read: Set<SourceFile>,
  store: ResolutionStore,
): boolean {
  const written = [...files].flatMap((file) => {
    if (read.has(file)) {
      return [];
    }
    read.add(file);
    return objectsWrittenTo(file);
  });
  const { state } = store.factAccess();
  for (const object of written) {
    state(object);
  }
  return written.length > 0;
}

const MEMBER_ACCESS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.PropertyAccessExpression,
  SyntaxKind.ElementAccessExpression,
]);

/** `resolvers.Query` for the write `resolvers.Query.b = own`. */
function objectsWrittenTo(file: SourceFile): Node[] {
  const found: Node[] = [];
  forEachDescendantOfKinds(file, MEMBER_ACCESS, (access) => {
    if (isMemberAccess(access) && isAssignedTo(climbSyntax(access))) {
      found.push(factKeyOf(access.getExpression()));
    }
    return false;
  });
  return found;
}

type MemberAccess = PropertyAccessExpression | ElementAccessExpression;

function isMemberAccess(node: Node | undefined): node is MemberAccess {
  return (
    Node.isPropertyAccessExpression(node) ||
    Node.isElementAccessExpression(node)
  );
}

function writesTo(
  literal: Node,
  uses: HeldUses,
  store: ResolutionStore,
): Written[] {
  const places = new Set(nodesSeenBy(literal, uses.places, store));
  const passedTo = uses.arguments.filter(
    (key) => !uses.into.has(key) && !uses.taken.has(key),
  );
  const changedBy = uses.calls
    .filter(({ method }) => ARRAY_RECEIVER_WRITES.has(method))
    .map(({ call }) => call);
  return [
    ...[...places].map((place) => writeThrough(place, store)),
    ...nodesSeenBy(literal, passedTo, store).map((call) =>
      writeByCall(call, places, store),
    ),
    {
      reached: uses.partsPassed.flatMap(({ read, member }) =>
        nodesSeenBy(literal, [read], store).map((at) => ({ name: member, at })),
      ),
      unread: nodesSeenBy(literal, changedBy, store),
    },
  ];
}

/** The code at these keys, without a test's, since a test that sets a field to a mock changes nothing in the app. */
function nodesSeenBy(
  literal: Node,
  keys: readonly string[],
  store: ResolutionStore,
): Node[] {
  const { nodeOf } = store.factAccess();
  return keys
    .flatMap((key) => nodeOf(key) ?? [])
    .filter((node) => !inTestFile(node) || inTestFile(literal));
}

/** The write in `place.name = value`, `place[key] = value` or `place.name.other = value`. */
function writeThrough(place: Node, store: ResolutionStore): Written {
  const access = memberReadOff(climbValue(place));
  const target = access === null ? null : writtenAtOrBelow(access);
  if (access === null || target === null) {
    return {};
  }

  const name = nameWritten(access, store);
  if (name === null) {
    return { unread: [access] };
  }
  if (target !== access) {
    return { reached: [{ name, at: target }] };
  }
  const assignment = climbSyntax(access).getParent();
  const value = Node.isBinaryExpression(assignment)
    ? assignment.getRight()
    : null;
  return { set: [{ name, value, at: access }] };
}

/** `resolvers.Query` for the `resolvers` in it. */
function memberReadOff(object: Node): MemberAccess | null {
  const access = object.getParent();
  return isMemberAccess(access) && access.getExpression() === object
    ? access
    : null;
}

/** The access itself or a longer one that starts with it, whichever the code writes to. */
function writtenAtOrBelow(access: MemberAccess): MemberAccess | null {
  for (
    let target: MemberAccess | null = access;
    target !== null;
    target = memberReadOff(climbSyntax(target))
  ) {
    if (isAssignedTo(climbSyntax(target))) {
      return target;
    }
  }
  return null;
}

function nameWritten(
  access: MemberAccess,
  store: ResolutionStore,
): string | null {
  if (Node.isPropertyAccessExpression(access)) {
    return access.getName();
  }
  const key = access.getArgumentExpression();
  return key === undefined ? null : stringValueOf(key, store);
}

/** What a call that suss has no function for may do to an argument in `places`. */
function writeByCall(
  call: Node,
  places: ReadonlySet<Node>,
  store: ResolutionStore,
): Written {
  const written = { unread: [call] };
  if (!Node.isCallExpression(call)) {
    return written;
  }
  const global = globalNameOf(peelValue(call.getExpression()));
  if (global === OBJECT_ASSIGN.name) {
    const target = call.getArguments()[OBJECT_ASSIGN.argument];
    return target !== undefined && places.has(peelValue(target))
      ? { copied: call.getArguments().slice(OBJECT_ASSIGN.argument + 1) }
      : {};
  }
  const onlyReads =
    (global !== null && LANGUAGE_CALLS_READING_ARGUMENTS.has(global)) ||
    leavesArgumentsAlone(call, store);
  return onlyReads ? {} : written;
}
