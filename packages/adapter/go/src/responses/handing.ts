/**
 * What a call hands to the function it goes to: the response, a builder or
 * a function literal, as an argument, as a method's receiver or as the
 * function called. A function is read under ids of its own, so one
 * reading serves every caller, and `GivenTo` says which is which.
 */

import { heldAt, literalAt, ownerOf, receiverIn } from "../builders.js";
import { receiverTypeName } from "../facts/items.js";
import { valueKeyOf } from "../facts/names.js";
import { bodyReadingIn } from "../paths/bodyPaths.js";
import { parameterKey, parameterSlots } from "../terminals.js";
import { argumentsOf } from "../values/expressions.js";
import { peelParens } from "../values/nodes.js";
import { everyWrittenAs } from "../values/resolve.js";
import { buildersIn } from "./builderSteps.js";

import type { Builder, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoResponseScope, PassedArgument } from "../terminals.js";

/** Something a call hands over, and how: the argument at a position, the receiver of a method, or the function called. */
export interface Handed {
  readonly position: number | "receiver" | "callee";
  readonly held: Held;
}

/** A function a call goes to, and the scope around it when it is a literal. */
export type Target = Pick<
  GoResponseScope,
  "fn" | "file" | "names" | "functionsOf"
> & {
  readonly outer?: GoResponseScope;
};

/** What a call hands over. A method of the response object itself hands over nothing, since a pack lists the ones that send. */
export function handedAt(call: GoNode, scope: GoResponseScope): Handed[] {
  const callee = call.childForFieldName("function");
  if (callee === null) {
    return [];
  }
  const written = argumentsOf(call);
  const [only] = written;
  // `f(g())` passes every result of `g`, one for each parameter of `f`.
  const results =
    written.length === 1 && only?.type === "call_expression"
      ? (scope.resultsOf?.(only) ?? [])
      : [];
  const each =
    results.length > 1
      ? results
      : written.map((argument) => heldAt(argument, scope));
  const passed = each.flatMap((held, position): Handed[] =>
    held === null ? [] : [{ position, held }],
  );
  return [...calledOn(callee, scope), ...passed];
}

/** What a callee keeps itself: a method's receiver, or the names a function literal uses. */
function calledOn(callee: GoNode, scope: GoResponseScope): Handed[] {
  if (callee.type !== "selector_expression") {
    const held = heldAt(callee, scope);
    return held === null ? [] : [{ position: "callee", held }];
  }
  const operand = callee.childForFieldName("operand");
  const method = callee.childForFieldName("field")?.text ?? "";
  const held = operand === null ? null : heldAt(operand, scope);
  const isReceiver =
    held?.kind === "lost" ||
    (held?.kind === "builder" && ownerOf(held, method) === null);
  return held !== null && isReceiver ? [{ position: "receiver", held }] : [];
}

/** The functions of the run a call can go to, null for one suss can't read. A call through an interface can go to several. */
export function targetsOf(
  call: GoNode,
  scope: GoResponseScope,
): (Target | null)[] {
  const callee = call.childForFieldName("function");
  const literal = callee === null ? null : literalAt(callee, scope);
  if (literal !== null) {
    // The literal is read where it was written, so the names it uses are the ones there.
    const { file, names, functionsOf } = literal.scope;
    const outer = literal.scope;
    return [{ fn: literal.literal, file, names, functionsOf, outer }];
  }
  const functions = scope.functionsOf(call);
  if (callee !== null && functions.length > 0 && isMadeByCall(callee, scope)) {
    return [null];
  }
  return functions.map(({ fn, names: { path: file } }) => {
    const reading = bodyReadingIn(scope.run, file);
    if (reading?.functionsOf === undefined) {
      return null;
    }
    const { names, functionsOf } = reading;
    return { fn, file, names, functionsOf };
  });
}

/**
 * Whether the function called is what another call gave back, as in
 * `auth(create)(w, r)`. The rules follow `auth(create)` to `create`, since
 * that is the handler a route is registered with. What runs is the
 * function `auth` wraps around it, which can respond by itself.
 */
function isMadeByCall(callee: GoNode, { run, names }: GoResponseScope) {
  const written = peelParens(callee);
  return (
    written.type === "call_expression" ||
    everyWrittenAs(run.db, valueKeyOf(names, written)).some(
      (key) => run.db.lookup("call", 0, key).length > 0,
    )
  );
}

/** What the function gets of something handed to the call. A method promoted from an embedded struct without the response gets nothing. */
export function handedTo(target: Target, { position, held }: Handed): Handed[] {
  if (position !== "receiver" || held.kind !== "builder") {
    return [{ position, held }];
  }
  const receiver = receiverIn(held, receiverTypeName(target.fn) ?? "");
  return receiver === null ? [] : [{ position, held: receiver }];
}

/** What a function's parameters and receiver are given, and where each builder came from. */
export interface GivenTo {
  readonly given: Map<string, Held>;
  /** The caller's id for each builder, by the id the function reads it under. */
  readonly from: Map<string, string>;
  /** The ones the function gets a copy of. */
  readonly copied: Set<string>;
}

const VARIADIC = "variadic_parameter_declaration";

/** The name a method gives its receiver, or null for one written without a name. */
export function receiverNameOf(method: GoNode): GoNode | null {
  const receiver = method.childForFieldName("receiver")?.namedChildren[0];
  return receiver?.childForFieldName("name") ?? null;
}

/** The name a function gives something handed to it, null for a parameter without one, or undefined when it goes into a list. */
function nameGiven(
  { fn }: Target,
  position: Handed["position"],
): GoNode | null | undefined {
  if (position === "callee") {
    return null;
  }

  if (position === "receiver") {
    return receiverNameOf(fn);
  }
  const slots = parameterSlots(fn);
  const isListed = isVariadic(fn) && position >= slots.length - 1;
  return isListed ? undefined : (slots[position] ?? null);
}

function isVariadic(fn: GoNode): boolean {
  return (
    fn.childForFieldName("parameters")?.namedChildren.at(-1)?.type === VARIADIC
  );
}

/** Whether each argument written goes to the parameter at its position. It doesn't in `f(g())`, or in `(*B).With(b, 500)`, whose first argument is the receiver. */
function passesInOrder({ fn }: Target, call: GoNode): boolean {
  const written = argumentsOf(call);
  const slots = parameterSlots(fn);
  return (
    written.length === slots.length ||
    (isVariadic(fn) && written.length >= slots.length - 1)
  );
}

/**
 * What the function is given at each parameter. Null when something goes
 * where the reader doesn't follow it. A parameter written without a name
 * can't be used, so nothing is there.
 */
export function givenTo(
  target: Target,
  call: GoNode,
  handed: readonly Handed[],
): GivenTo | null {
  if (!passesInOrder(target, call)) {
    return null;
  }
  const { fn, file } = target;
  const to: GivenTo = { given: new Map(), from: new Map(), copied: new Set() };
  // A literal reads the builders around it under the caller's ids, so a function that gets both reads them that way too.
  const byLiterals = new Set(
    handed.flatMap(({ held }) =>
      held.kind === "closure" ? buildersIn(held) : [],
    ),
  );
  for (const { position, held } of handed) {
    const name = nameGiven(target, position);
    if (held.kind === "lost" || name === undefined) {
      return null;
    }
    const key = parameterKey(file, fn, name);
    if (key === null) {
      continue;
    }

    if (held.kind !== "builder") {
      to.given.set(key, held);
      continue;
    }
    const type = name?.parent?.childForFieldName("type");
    const shared =
      type?.type === "pointer_type" ||
      (position !== "receiver" && held.pointer);
    to.given.set(
      key,
      builderGiven(held, `given:${key}`, shared, { to, byLiterals }),
    );
  }
  return to;
}

interface Giving {
  readonly to: GivenTo;
  /** The builders a function literal the call hands over uses, by their ids in the caller. */
  readonly byLiterals: ReadonlySet<string>;
}

/** A builder under the id a function reads it by. When it isn't shared the function gets a copy, whose nested builders are still the caller's. */
function builderGiven(
  held: Builder,
  id: string,
  shared: boolean,
  giving: Giving,
): Builder {
  const { to, byLiterals } = giving;
  const own = byLiterals.has(held.id) ? held.id : id;
  const under = shared ? (idGivenFor(held.id, to) ?? own) : id;
  to.from.set(under, held.id);
  if (!shared) {
    to.copied.add(under);
  }
  const keeps = [...held.keeps].map(
    ([field, inner]) =>
      [
        field,
        inner.kind === "builder"
          ? builderGiven(inner, `${id}.${field}`, true, giving)
          : inner,
      ] as const,
  );
  return { ...held, id: under, pointer: shared, keeps: new Map(keeps) };
}

/** The id the function already reads the caller's builder by, when it was given the same one twice. */
function idGivenFor(callerId: string, to: GivenTo): string | undefined {
  return [...to.from].find(
    ([given, from]) => from === callerId && !to.copied.has(given),
  )?.[0];
}

/** Each named parameter of the function, with the argument the call passed for it. A variadic parameter is a list, which no one argument is. */
export function argumentsPassed(
  target: Target,
  call: GoNode,
  scope: GoResponseScope,
): Map<string, PassedArgument> {
  const written = argumentsOf(call);
  const slots = parameterSlots(target.fn);
  const single = isVariadic(target.fn) ? slots.slice(0, -1) : slots;
  const passed = new Map<string, PassedArgument>();
  single.forEach((name, position) => {
    const key = parameterKey(target.file, target.fn, name);
    const node = written[position];
    if (key !== null && node !== undefined) {
      passed.set(key, { node, scope });
    }
  });
  return passed;
}
