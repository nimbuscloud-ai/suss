/**
 * Follows a call that passes the response, or a builder with it, into the
 * function it goes to, and says what the call does with what it was given.
 */

import { IdMap } from "@suss/extractor";

import { joined, literalAt, noKeptValues } from "../builders.js";
import { givenBackBy, isQuiet } from "../terminals.js";
import { argumentsOf } from "../values/expressions.js";
import { readBody } from "./body.js";
import { contextsGiven, handedAsContexts } from "./contexts.js";
import {
  argumentsPassed,
  givenTo,
  handedAt,
  handedTo,
  targetsOf,
} from "./handing.js";
import { isReadAgain, readHelper } from "./helperReads.js";
import { errorsSentAt } from "./passedOn.js";
import { canSend } from "./placing.js";
import { heldByCaller, isRead } from "./state.js";
import { mayTurnContextBack } from "./turnedBack.js";

import type { Closure, Held } from "../builders.js";
import type { GoNode } from "../parser.js";
import type { GoResponseScope } from "../terminals.js";
import type { Handed, Target } from "./handing.js";
import type { Trail } from "./helperReads.js";
import type {
  BodyRead,
  Followed,
  FollowingScope,
  ScopeToRead,
} from "./state.js";

export function followingScope(
  scope: ScopeToRead,
  trail: Trail,
): FollowingScope {
  const known = new IdMap<GoNode, Followed | null>();
  const open = new Set<number>();
  const askedAgain = new Set<number>();
  const follow = (call: GoNode): Followed | null => {
    const found = known.get(call);
    if (found !== undefined) {
      return found;
    }

    // A literal the call is passed can read the name the call's result is given.
    if (open.has(call.id)) {
      askedAgain.add(call.id);
      return null;
    }
    const handed = isQuiet(call, following) ? [] : handedAt(call, following);
    open.add(call.id);
    const followed = followedAt(call, handed, following, trail);
    const givesBack = followed?.read?.results ?? followed?.givenBack ?? [];
    const circular =
      askedAgain.has(call.id) && givesBack.some((held) => held !== null);
    const kept = circular ? unfollowed(call, handed) : followed;
    known.set(call, kept);
    return kept;
  };
  const following: FollowingScope = {
    ...scope,
    kept: noKeptValues(),
    readBack: new Map(),
    hasCaller: trail.frames.length > 0,
    follow,
    resultsOf: (call) => {
      const givenBack = givenBackBy(call, following);
      if (givenBack !== null) {
        return [givenBack];
      }
      const followed = follow(call);
      if (followed === null || !isRead(followed)) {
        return followed?.givenBack ?? null;
      }
      return followed.read.results.map((held) =>
        held === null ? null : heldByCaller(held, followed),
      );
    },
  };
  return following;
}

/** The paths of a helper's body, with the calls in it followed under the same trail. */
function readPaths(scope: ScopeToRead, trail: Trail): BodyRead {
  return readBody(followingScope(scope, trail));
}

/**
 * What a call that hands the response object or a builder on does with
 * it. A call to one function of the run is read there. Any other call may
 * do anything with what it was handed, unless it takes it as a context and
 * no implementation in the run turns that back into the response. It can
 * only run a function literal, so the literal's body says what it does.
 */
function followedAt(
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
  trail: Trail,
): Followed | null {
  if (handed.length === 0) {
    return null;
  }
  const targets = targetsOf(call, scope);
  const [only] = targets;
  if (targets.length === 1 && only !== undefined && only !== null) {
    return followedInto(only, call, handed, scope, trail);
  }
  const { contexts, givenBack } = handedAsContexts(call, handed, scope);
  const isPassedOn = targets.every(
    (target) =>
      target !== null &&
      leavesAlone(followedInto(target, call, contexts, scope, trail)),
  );
  // Until suss can tell which types a service in a field can be, a method it didn't find is judged by its name.
  const isTurnedBack =
    targets.length === 0 &&
    contexts.some(({ position }) => position !== "receiver") &&
    mayTurnContextBack(call, scope);
  if (!isPassedOn || isTurnedBack) {
    return unfollowed(call, handed);
  }
  const rest = handed.filter((one) => !contexts.includes(one));
  const others = rest.filter(({ held }) => held.kind !== "closure");
  const context = joined(contexts.map(({ held }) => held));
  const isLeftAlone = literalsHanded(call, rest, scope).every((one) =>
    leavesAlone(followedLater(call, one, context, trail)),
  );
  if (!isLeftAlone) {
    return { ...unfollowed(call, handed), givenBack };
  }
  return { ...unfollowed(call, others.length === 0 ? [] : rest), givenBack };
}

/** The function literals a call hands over, also those that use nothing from around them, since one can be passed the context. */
function literalsHanded(
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
): Closure[] {
  const kept = handed.flatMap(({ held }) =>
    held.kind === "closure" ? [held] : [],
  );
  const written = argumentsOf(call).flatMap(
    (argument) => literalAt(argument, scope) ?? [],
  );
  const isKept = ({ literal }: Closure) =>
    kept.some((one) => one.literal.id === literal.id);
  return [...kept, ...written.filter((one) => !isKept(one))];
}

/**
 * What a function literal does with the variables it uses from around it,
 * whoever runs it and whenever, and with the context that function may pass
 * it. An error it returns counts as sent, since it can be given back.
 */
function followedLater(
  call: GoNode,
  closure: Closure,
  context: Held | null,
  trail: Trail,
): Followed {
  const { literal, scope: outer } = closure;
  const { run, source, patterns, file, names, functionsOf } = outer;
  const followed = unfollowed(call, []);
  if (isReadAgain(outer, trail.frames)) {
    return followed;
  }
  const scope: ScopeToRead = {
    run,
    source,
    patterns,
    fn: literal,
    file,
    names,
    functionsOf,
    outer,
    given: context === null ? new Map() : contextsGiven(closure, context),
    passed: new Map(),
    errorsSent: outer.errorsSent === "never" ? "never" : "always",
  };
  return { ...followed, read: readHelper(scope, trail, readPaths) };
}

/** A call that suss doesn't read, which may do anything with what it was handed. */
function unfollowed(call: GoNode, handed: readonly Handed[]): Followed {
  return {
    call,
    read: null,
    handed: handed.map(({ held }) => held),
    givenBack: null,
    passed: new Map(),
    from: new Map(),
    copied: new Set(),
  };
}

/** Whether the call sends nothing, changes no builder, and gives back nothing that has the response. */
function leavesAlone(followed: Followed | null): boolean {
  if (followed === null) {
    return true;
  }
  return (
    isRead(followed) &&
    !canSend(followed) &&
    followed.read.results.every((held) => held === null) &&
    followed.read.returned.every(({ ending }) => ending.state.fields.size === 0)
  );
}

/** What a call to a function of the run does with what it was handed. One past the depth may do anything with it. */
function followedInto(
  target: Target,
  call: GoNode,
  handed: readonly Handed[],
  scope: GoResponseScope,
  trail: Trail,
): Followed | null {
  const reaching = handed.flatMap((one) => handedTo(target, one));
  if (reaching.length === 0) {
    return null;
  }
  const given = givenTo(target, call, reaching);
  const { outer } = target;
  const isAgain = outer !== undefined && isReadAgain(outer, trail.frames);
  if (given === null || isAgain) {
    return unfollowed(call, reaching);
  }
  const { run, source, patterns } = scope;
  const passed = argumentsPassed(target, call, scope);
  const errorsSent = errorsSentAt(call, target.fn, scope);
  const read = readHelper(
    {
      run,
      source,
      patterns,
      ...target,
      given: given.given,
      passed,
      errorsSent,
    },
    trail,
    readPaths,
  );
  const { from, copied } = given;
  return { ...unfollowed(call, reaching), read, passed, from, copied };
}
