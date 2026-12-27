/**
 * The subscripts that run a method of the project. `settings["PORT"]`
 * calls the `__getitem__` of settings' class, when that is a class the
 * project writes the method on. On anything else a subscript takes an
 * entry out, and a body that does that makes no call.
 *
 * `Settings["PORT"]`, on the class itself, runs `__class_getitem__` or a
 * method of the metaclass, so it is left out. So is a write, which runs
 * `__setitem__`.
 */

import {
  answersFor,
  couldBeSettled,
  hasMemberNamed,
  memberOf,
  settlingFacts,
} from "@suss/resolution";

import { field } from "./ast.js";
import { SUBSCRIPT_METHOD } from "./facts/languageWords.js";
import {
  pythonProgram,
  resolveCalls,
  settleWrittenValues,
  writtenValuesOf,
} from "./facts/resolve.js";
import { resolutionKeyOf } from "./values/evaluator.js";
import { isWritten } from "./values/nameWrites.js";

import type { Database } from "@suss/datalog";
import type { PyNode } from "./parser.js";

/** A subscript that runs a method, the key of the object it is written on, and the key of that object's class. */
export interface SubscriptCall {
  readonly call: PyNode;
  readonly object: string;
  readonly cls: string;
}

/** The ones among these subscripts that run a method, asked about together. */
export function subscriptCalls(
  subscripts: readonly PyNode[],
  facts: Database | undefined,
): SubscriptCall[] {
  if (
    facts === undefined ||
    subscripts.length === 0 ||
    !hasMemberNamed(facts, SUBSCRIPT_METHOD)
  ) {
    return [];
  }

  const asked = subscripts.flatMap((call) => {
    const object = objectRead(call, facts);
    return object === null ? [] : [{ call, object }];
  });
  const objects = [...new Set(asked.map(({ object }) => object))];
  if (objects.length === 0) {
    return [];
  }
  resolveCalls(facts, objects);
  settleWrittenValues(facts, objects);

  const classes = new Map(
    objects.map((object) => [object, classRead(object, facts)]),
  );
  return asked.flatMap(({ call, object }) => {
    const cls = classes.get(object) ?? null;
    return cls === null ? [] : [{ call, object, cls }];
  });
}

/** The key of what a subscript reads an entry of, or null when it writes the entry, or when no fact is about the object. */
function objectRead(subscript: PyNode, facts: Database): string | null {
  const readsTheEntry =
    !isWritten(subscript) || subscript.parent?.type === "augmented_assignment";
  const object = readsTheEntry ? field(subscript, "value") : null;
  const key = object === null ? null : resolutionKeyOf(object, facts);
  return key !== null && hasKnownSource(key, facts) ? key : null;
}

const SETTLING_FACTS = settlingFacts();

/** Whether a fact says what this is: a value it's given, a type, or the module it's imported from. */
function hasKnownSource(key: string, facts: Database): boolean {
  return (
    couldBeSettled(facts, key, SETTLING_FACTS) ||
    facts.lookup("instanceOf", 0, key).length > 0 ||
    facts.lookup("imports", 0, key).length > 0
  );
}

/** The one class this is an instance of, when the class or a base of it has the method. */
function classRead(object: string, facts: Database): string | null {
  const classes = new Set(answersFor(facts, "wantedObjectOf", object));
  const [cls] = classes;
  if (
    cls === undefined ||
    classes.size > 1 ||
    writtenValuesOf(facts, object).includes(cls)
  ) {
    return null;
  }
  const method = memberOf(facts, cls, SUBSCRIPT_METHOD, pythonProgram(facts));
  return method !== null && facts.has("func", [method]) ? cls : null;
}
