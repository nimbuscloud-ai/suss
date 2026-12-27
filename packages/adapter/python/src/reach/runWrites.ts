/**
 * Whether running a unit may write a name it captures from a function
 * around it, or write through it. A function of the run that writes the
 * name, or through one of its members, counts. So does a place where the
 * run hands on a value whose type a call can change:
 *
 * - a method that changes what it is called on, as in `rows.append(x)`;
 * - `setattr` or `delattr` with the value first;
 * - a call of a function that writes through the parameter the value is
 *   passed as, a method's receiver included, as deep as a run's calls go;
 * - another name set to it, as in `box = cache`, written through;
 * - a call or a method suss can't follow, unless the language or a pack
 *   says it leaves the value alone.
 */

import { calleeOutcomeOf, memberOf, restOfEntry } from "@suss/resolution";

import {
  children,
  FUNCTION_TYPES,
  field,
  parameterIdentifier,
  splatPatternOf,
} from "../ast.js";
import {
  ATTRIBUTE_WRITERS,
  BUILTIN_METHODS_LEAVING_VALUES_ALONE,
  RECEIVER_WRITES,
} from "../facts/languageWords.js";
import {
  pythonProgram,
  resolveCalls,
  settledFunction,
} from "../facts/resolve.js";
import {
  bindsName,
  callArguments,
  memberStart,
  namesSetTo,
  writesName,
  writesThroughName,
} from "../facts/values.js";
import {
  moduleOf,
  nodeOfResolutionKey,
  readsArgumentsOnly,
  resolutionKeyOf,
} from "../values/evaluator.js";
import { heldTypeAt, heldTypeOf } from "../values/heldTypes.js";
import { originOf } from "../values/origin.js";
import { CONSTRUCTOR_METHOD, isClassValue } from "./resolveCallee.js";
import { MOST_FUNCTIONS } from "./unitCalls.js";

import type { Database } from "@suss/datalog";
import type { CallArgument } from "../facts/values.js";
import type { PyNode } from "../parser.js";

/**
 * Whether one of these functions, each run with the unit, may write
 * `name`, which `binding`, a function around them, binds.
 */
export function mayBeWrittenBy(
  run: readonly PyNode[],
  name: string,
  binding: PyNode,
  facts: Database,
): boolean {
  const walk: Walk = { facts, seen: new WeakMap(), followed: 0 };
  const throughValue = heldTypeOf(binding, name)?.immutable !== true;
  return run.some(
    (fn) =>
      !bindsName(fn, name) &&
      (writesName(fn, name) ||
        (throughValue && isWrittenThrough(fn, name, walk))),
  );
}

interface Walk {
  readonly facts: Database;
  /** The names already asked about, by tree, as the function's id and the name. */
  readonly seen: WeakMap<object, Set<string>>;
  followed: number;
}

/** Where a function hands a name's value on. */
type HandOff =
  | { kind: "receiver"; call: PyNode; method: string }
  | { kind: "argument"; call: PyNode; argument: CallArgument };

const HAND_OFF_WRITES: {
  [K in HandOff["kind"]]: (
    handOff: Extract<HandOff, { kind: K }>,
    walk: Walk,
  ) => boolean;
} = {
  receiver: ({ call, method }, walk) =>
    RECEIVER_WRITES.has(method) ||
    (!runsBuiltinMethodLeavingValuesAlone(call) &&
      writesThroughCall(
        call,
        walk,
        (fnKey) => receiverOf(fnKey, walk.facts),
        () => true,
      )),
  argument: ({ call, argument }, walk) =>
    setsAttributeOf(call, argument) ||
    (!runsBuiltinMethodLeavingValuesAlone(call) &&
      writesThroughCall(
        call,
        walk,
        (fnKey, fn) => parameterFor(argument, fnKey, fn, walk.facts),
        () => !readsArgumentsOnly(call, walk.facts),
      )),
};

function isWrittenThrough(fn: PyNode, name: string, walk: Walk): boolean {
  const seen = walk.seen.get(fn.tree) ?? new Set<string>();
  walk.seen.set(fn.tree, seen);
  const key = `${fn.id}#${name}`;
  if (seen.has(key)) {
    return false;
  }

  seen.add(key);
  if (bindsName(fn, name) && heldTypeOf(fn, name)?.immutable === true) {
    return false;
  }

  return (
    writesThroughName(fn, name) ||
    (handOffsIn(fn).get(name) ?? []).some((handOff) =>
      handOffWrites(handOff, walk),
    ) ||
    namesSetTo(fn, name).some((alias) => isWrittenThrough(fn, alias, walk))
  );
}

function handOffWrites(handOff: HandOff, walk: Walk): boolean {
  const writes = HAND_OFF_WRITES[handOff.kind] as (
    one: HandOff,
    walk: Walk,
  ) => boolean;
  return writes(handOff, walk);
}

/**
 * Whether a call runs a method of a builtin type that leaves the value
 * it is called on and its arguments alone, as `", ".join(names)` does.
 * The value it is called on has to say which type it is.
 */
function runsBuiltinMethodLeavingValuesAlone(call: PyNode): boolean {
  const callee = field(call, "function");
  const receiver =
    callee?.type === "attribute" ? field(callee, "object") : null;
  const method = callee === null ? null : field(callee, "attribute");
  const held = receiver === null ? null : heldTypeAt(receiver);
  if (held === null || method === null) {
    return false;
  }

  const types = [...held.types].filter((type) => type !== "None");
  return (
    types.length > 0 &&
    types.every(
      (type) =>
        BUILTIN_METHODS_LEAVING_VALUES_ALONE.get(type)?.has(method.text) ===
        true,
    )
  );
}

/**
 * Whether the function a call settles on writes through the parameter
 * `parameterOf` picks, or a function written inside it does. A call suss
 * can't follow writes what `unread` says.
 */
function writesThroughCall(
  call: PyNode,
  walk: Walk,
  parameterOf: (fnKey: string, fn: PyNode) => string | null,
  unread: () => boolean,
): boolean {
  const followed = calledBy(call, walk.facts);
  if (followed === null) {
    return unread();
  }

  if (followed === NOTHING_RUNS) {
    return false;
  }

  walk.followed += 1;
  if (walk.followed > MOST_FUNCTIONS) {
    return true;
  }

  const parameter = parameterOf(followed.key, followed.node);
  return (
    parameter !== null && writesThroughOwnName(followed.node, parameter, walk)
  );
}

function writesThroughOwnName(fn: PyNode, name: string, walk: Walk): boolean {
  return (
    isWrittenThrough(fn, name, walk) ||
    functionsWrittenIn(fn).some(
      (inner) =>
        !bindsName(inner, name) &&
        (writesName(inner, name) || writesThroughOwnName(inner, name, walk)),
    )
  );
}

/** What a call runs: a function suss follows, nothing at all, or null when suss can't tell. */
type Called = { key: string; node: PyNode } | typeof NOTHING_RUNS | null;

/** Calling a class that writes no `__init__` and has no base runs nothing of the program's. */
const NOTHING_RUNS = "nothing";

function calledBy(call: PyNode, facts: Database): Called {
  const callKey = resolutionKeyOf(call, facts);
  const [row] = callKey === null ? [] : facts.lookup("call", 0, callKey);
  if (row === undefined) {
    return null;
  }

  const callee = String(row[1]);
  resolveCalls(facts, [callee]);
  const key = settledFunction(facts, callee);
  return key === null ? constructorRun(callee, facts) : functionAt(key, facts);
}

/** The `__init__` calling a class runs, its bases' included. */
function constructorRun(callee: string, facts: Database): Called {
  const program = pythonProgram(facts);
  const made = calleeOutcomeOf(facts, callee, program);
  if (made.kind !== "object" || !isClassValue(facts, callee, made.key)) {
    return null;
  }

  const init = memberOf(facts, made.key, CONSTRUCTOR_METHOD, program);
  if (init !== null) {
    return functionAt(init, facts);
  }

  return facts.has("plainClass", [made.key]) ? NOTHING_RUNS : null;
}

function functionAt(key: string, facts: Database): Called {
  const node = nodeOfResolutionKey(key, facts);
  return node === null ? null : { key, node };
}

function receiverOf(fnKey: string, facts: Database): string | null {
  const [row] = facts.lookup("selfReceiver", 0, fnKey);
  return row === undefined ? null : parameterName(String(row[1]), fnKey);
}

/** The parameter an argument fills, `*args` or `**kwargs` when none other does. */
function parameterFor(
  argument: CallArgument,
  fnKey: string,
  fn: PyNode,
  facts: Database,
): string | null {
  const [relation, label, splat] =
    argument.kind === "positional"
      ? ["paramOf", String(argument.position), "list_splat_pattern"]
      : ["paramNamed", argument.name, "dictionary_splat_pattern"];
  const row = facts
    .lookup(relation, 0, fnKey)
    .find((one) => String(one[1]) === label);
  return row === undefined || restOfEntry(String(row[2])) !== null
    ? splatParameter(fn, splat)
    : parameterName(String(row[2]), fnKey);
}

function parameterName(paramKey: string, fnKey: string): string {
  return paramKey.slice(fnKey.length + 1);
}

function splatParameter(fn: PyNode, type: string): string | null {
  const splat = children(field(fn, "parameters"))
    .map(splatPatternOf)
    .find((pattern) => pattern?.type === type);
  return splat == null ? null : (parameterIdentifier(splat)?.text ?? null);
}

/** `setattr(cache, "hits", 1)` writes through `cache`. */
function setsAttributeOf(call: PyNode, argument: CallArgument): boolean {
  const callee = field(call, "function");
  const origin = callee === null ? null : originOf(callee, moduleOf(callee));
  return (
    argument.kind === "positional" &&
    argument.position === 0 &&
    origin?.module === "builtins" &&
    ATTRIBUTE_WRITERS.has(origin.name)
  );
}

const handOffsByTree = new WeakMap<
  object,
  Map<number, Map<string, HandOff[]>>
>();

/** Where a function's own statements hand on the value of each name, by the name its chain starts at. */
function handOffsIn(fn: PyNode): Map<string, HandOff[]> {
  const byFunction =
    handOffsByTree.get(fn.tree) ?? new Map<number, Map<string, HandOff[]>>();
  handOffsByTree.set(fn.tree, byFunction);
  const known = byFunction.get(fn.id);
  if (known !== undefined) {
    return known;
  }

  const found = new Map<string, HandOff[]>();
  const add = (start: PyNode | null, handOff: HandOff): void => {
    if (start?.type === "identifier") {
      found.set(start.text, [...(found.get(start.text) ?? []), handOff]);
    }
  };
  for (const call of ownNodes(fn).filter((node) => node.type === "call")) {
    const callee = field(call, "function");
    const receiver =
      callee?.type === "attribute" ? field(callee, "object") : null;
    const method = callee === null ? null : field(callee, "attribute");
    if (receiver !== null && method !== null) {
      add(memberStart(receiver), {
        kind: "receiver",
        call,
        method: method.text,
      });
    }

    for (const argument of callArguments(call)) {
      add(memberStart(argument.node), { kind: "argument", call, argument });
    }
  }
  byFunction.set(fn.id, found);
  return found;
}

/** The functions written directly inside this one. */
function functionsWrittenIn(fn: PyNode): PyNode[] {
  return ownNodes(fn, true).filter((node) => FUNCTION_TYPES.has(node.type));
}

/** The nodes of a function's body, leaving out what functions and classes written in it contain. */
function ownNodes(fn: PyNode, withInnerFunctions = false): PyNode[] {
  const found: PyNode[] = [];
  const visit = (node: PyNode): void => {
    const inner =
      FUNCTION_TYPES.has(node.type) || node.type === "class_definition";
    if (!inner || withInnerFunctions) {
      found.push(node);
    }

    if (!inner) {
      children(node).forEach(visit);
    }
  };
  const body = field(fn, "body");
  if (body !== null) {
    visit(body);
  }
  return found;
}
