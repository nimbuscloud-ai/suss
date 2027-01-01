/**
 * wrapperAnswers.ts: what a file's units were told about the middleware
 * around them, for the cache.
 *
 * Another file can add middleware to an app without touching a file
 * whose routes run behind it. So the walk stores what the wrapper index
 * said about each unit, and the next run asks its own index the same
 * question before it serves the file.
 */

import { Node } from "ts-morph";

import { nodeId } from "../facts/extract.js";
import { fileOfOffsetKey, spanOfOffsetKey } from "../walk/nodeKeys.js";

import type { Project } from "ts-morph";
import type { RegisteredUnit, WrapperIndex } from "./wrapperIndex.js";

export interface WrapperAnswer {
  /** The routable the unit was registered on. */
  subject: string;
  /** The call that registered it, left out when the walk had none. */
  call?: string;
  /**
   * Which router that is when one function makes several, and the prefix
   * the unit is served under. A router mounted twice has different
   * middleware in front of it at each place.
   */
  onRouter?: NonNullable<RegisteredUnit["onRouter"]>;
  /** The route's own hooks, when the framework runs them event by event among the app's. */
  ownHooks?: Pick<RegisteredUnit, "routeWrappers" | "routeWrapperStages">;
  /** What the index said, left out when nothing wraps the unit. */
  said?: string;
}

/** Null for a unit that wasn't registered on anything, which no middleware reaches. */
export function wrapperAnswerFor(
  unit: RegisteredUnit,
  index: WrapperIndex,
): WrapperAnswer | null {
  const {
    registrationSubjectId: subject,
    registeredBy,
    announcedAt,
    onRouter,
  } = unit;
  if (subject === undefined) {
    return null;
  }

  const callNode = registeredBy?.call ?? announcedAt;
  const ownHooks = ownHooksOf(unit);
  const asked: RegisteredUnit = {
    registrationSubjectId: subject,
    ...(registeredBy === undefined ? {} : { registeredBy }),
    ...(announcedAt === undefined ? {} : { announcedAt }),
    ...(onRouter === undefined ? {} : { onRouter }),
    ...ownHooks,
  };
  const said = saidAbout(asked, subject, index);
  return {
    subject,
    ...(callNode === undefined ? {} : { call: nodeId(callNode) }),
    ...(onRouter === undefined ? {} : { onRouter }),
    ...(ownHooks === undefined ? {} : { ownHooks }),
    ...(said === undefined ? {} : { said }),
  };
}

/** Undefined for middleware the route lists, which always runs inside the app's and changes only with the route's file. */
function ownHooksOf({
  routeWrappers,
  routeWrapperStages,
}: RegisteredUnit): WrapperAnswer["ownHooks"] {
  return routeWrappers === undefined || routeWrapperStages === undefined
    ? undefined
    : { routeWrappers, routeWrapperStages };
}

/** Whether this run's index says the same about every unit of a file that hasn't changed. */
export function wrapperAnswersAgree(
  stored: readonly WrapperAnswer[],
  index: WrapperIndex,
  project: Project,
): boolean {
  return stored.every(({ subject, call, onRouter, ownHooks, said }) => {
    const written = call === undefined ? undefined : callAt(call, project);
    const unit: RegisteredUnit = {
      registrationSubjectId: subject,
      ...(written === undefined
        ? {}
        : { registeredBy: { call: written, as: "lastArgument" } }),
      ...(onRouter === undefined ? {} : { onRouter }),
      ...ownHooks,
    };
    return saidAbout(unit, subject, index) === said;
  });
}

function saidAbout(
  unit: RegisteredUnit,
  subject: string,
  index: WrapperIndex,
): string | undefined {
  const around = index.wrappersFor(unit);
  const unfollowed = index.unfollowedFor(subject);
  const routeOrder = index.routeOrderFor?.(unit);
  return around.length + unfollowed.length === 0 && routeOrder === undefined
    ? undefined
    : JSON.stringify(
        routeOrder === undefined
          ? [around, unfollowed]
          : [around, unfollowed, routeOrder],
      );
}

function callAt(id: string, project: Project) {
  const file = fileOfOffsetKey(id);
  const span = spanOfOffsetKey(id);
  if (file === null || span === null) {
    return undefined;
  }
  let node: Node | undefined = project
    .getSourceFile(file)
    ?.getDescendantAtPos(span.start);
  while (node !== undefined && node.getStart() === span.start) {
    if (Node.isCallExpression(node) && node.getEnd() === span.end) {
      return node;
    }
    node = node.getParent();
  }
  return undefined;
}
