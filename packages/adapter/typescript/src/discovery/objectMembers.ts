/**
 * What an object has where the code uses it: what it is written with,
 * what it spreads, and what the project sets on it afterwards.
 *
 * One reader gives the members and the places it couldn't follow, all
 * from the fact layer. So whoever compares a name with the members also
 * knows whether the object may have others.
 */

import { Node } from "ts-morph";

import { laterWritesTo } from "./laterWrites.js";
import {
  functionValueOf,
  literalsSpreadInto,
  objectLiteralOf,
  propertiesOf,
  propertyKeyOf,
  propertyValueOf,
  unreadSpreadsOf,
} from "./resolveValue.js";

import type { ObjectLiteralExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";
import type { LaterWrites } from "./laterWrites.js";

export interface ObjectMember {
  /** What it's set to first, or null for a method and for a write that gives no value. */
  readonly value: Node | null;
  readonly at: Node;
  /** Where the code may give it another value, or change the one it has, when no rule connects the two. */
  readonly changedAt: Node | null;
  /** Whether the code sets it more than once, so that it may not have `value` any more. */
  readonly isSetAgain: boolean;
}

export interface ObjectMembers {
  readonly members: ReadonlyMap<string, ObjectMember>;
  /** Each part suss couldn't follow, which may add members of any name. */
  readonly unread: readonly Node[];
}

/** What the project does later to one of the literals an object is made of. */
interface PartWrites extends LaterWrites {
  readonly part: Node;
}

/** The function a member is set to, or null when a later write may have replaced it. */
export function memberFunctionOf(
  { value, at, isSetAgain }: ObjectMember,
  store: ResolutionStore,
): FunctionRoot | null {
  if (isSetAgain) {
    return null;
  }
  if (Node.isMethodDeclaration(at)) {
    return at;
  }
  return value === null ? null : functionValueOf(value, store);
}

/** The members of several objects, whose later writes are one question. */
export function membersOf(
  objects: readonly ObjectLiteralExpression[],
  store: ResolutionStore,
): ReadonlyMap<ObjectLiteralExpression, ObjectMembers> {
  return membersWithin(objects, store, new Set());
}

function membersWithin(
  objects: readonly ObjectLiteralExpression[],
  store: ResolutionStore,
  within: ReadonlySet<Node>,
): Map<ObjectLiteralExpression, ObjectMembers> {
  const partsOf = new Map(
    objects.map((object) => [object, literalsSpreadInto(object, store)]),
  );
  const parts = [...new Set([...partsOf.values()].flat())];
  const writes = laterWritesTo(parts, store);
  return new Map(
    objects.map((object) => {
      const later = (partsOf.get(object) ?? []).flatMap((part) => {
        const own = writes.get(part);
        return own === undefined ? [] : [{ ...own, part }];
      });
      return [object, membersOfOne(object, later, store, within)];
    }),
  );
}

function membersOfOne(
  object: ObjectLiteralExpression,
  later: readonly PartWrites[],
  store: ResolutionStore,
  within: ReadonlySet<Node>,
): ObjectMembers {
  const inside = new Set(within).add(object);
  const copied = later
    .flatMap((one) => one.copied)
    .map((source) => copiedFrom(source, store, inside));
  const written = membersWritten(object, later, store);
  const added = [
    ...later.flatMap(({ set }) =>
      set.map(({ name, value, at }): [string, ObjectMember] => [
        name,
        {
          value,
          at,
          changedAt: reachedAt(name, null, later),
          isSetAgain: false,
        },
      ]),
    ),
    ...copied.flatMap((one) =>
      [...one.members].map(([name, member]): [string, ObjectMember] => [
        name,
        {
          ...member,
          changedAt: member.changedAt ?? reachedAt(name, null, later),
        },
      ]),
    ),
  ];

  const members = new Map(written.members);
  for (const [name, member] of added) {
    const known = members.get(name);
    members.set(
      name,
      known === undefined
        ? member
        : { ...known, changedAt: member.at, isSetAgain: true },
    );
  }
  return {
    members,
    unread: [
      ...written.unread,
      ...later.flatMap((one) => one.unread),
      ...copied.flatMap((one) => one.unread),
    ],
  };
}

/** What the object is written with, spreads included. */
function membersWritten(
  object: ObjectLiteralExpression,
  later: readonly PartWrites[],
  store: ResolutionStore,
): ObjectMembers {
  const members = new Map<string, ObjectMember>();
  const unread: Node[] = [...unreadSpreadsOf(object, store)];
  for (const property of propertiesOf(object, store)) {
    const name = propertyKeyOf(property, store);
    if (name === null) {
      unread.push(property);
      continue;
    }
    members.set(name, {
      value: propertyValueOf(property),
      at: property,
      changedAt: reachedAt(name, property.getParentOrThrow(), later),
      isSetAgain: false,
    });
  }
  return { members, unread };
}

/**
 * Where a member's value is reached through an object it isn't written
 * into. The rules follow a value off the literal in `writtenIn`, and not
 * off an object that spreads that literal or gets the value later.
 */
function reachedAt(
  name: string,
  writtenIn: Node | null,
  later: readonly PartWrites[],
): Node | null {
  const [first] = later
    .filter(({ part }) => part !== writtenIn)
    .flatMap(({ reached }) => reached.filter((one) => one.name === name));
  return first?.at ?? null;
}

function copiedFrom(
  source: Node,
  store: ResolutionStore,
  within: ReadonlySet<Node>,
): ObjectMembers {
  const object = objectLiteralOf(source, store);
  if (object === null) {
    return { members: new Map(), unread: [source] };
  }
  const none = { members: new Map(), unread: [] };
  return within.has(object)
    ? none
    : (membersWithin([object], store, within).get(object) ?? none);
}
