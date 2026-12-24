/**
 * hookCalls.ts: a call in a hook that can end the request out of sight.
 *
 *     app.addHook("onRequest", async (request) => {
 *       await request.jwtVerify();
 *     });
 *
 * A package put `jwtVerify` on the request, and it throws a 401 that
 * nothing in the project spells. The same goes for a package's function
 * the request or the reply is passed to. Both values are followed into
 * the project's own helpers. Any other call in a hook is left alone.
 */

import path from "node:path";

import { type CallExpression, type NewExpression, Node } from "ts-morph";

import { nodeId } from "../facts/extract.js";
import { askedOnce, createAnswersPerRun } from "../readOnce.js";
import { changesResponse } from "./appHooks.js";
import { settledUsesOf } from "./settledUses.js";

import type { UnfollowedCall } from "@suss/behavioral-ir";
import type { RouteHook } from "@suss/extractor";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

export interface HookCalls {
  /** The first such call, as a stop for each route the hook runs for. */
  unfollowed: UnfollowedCall | null;
  /** The files the request and the reply were followed into, which can each change the answer. */
  files: readonly string[];
}

const NOTHING: HookCalls = { unfollowed: null, files: [] };

/** Kept by the parameters as well, since one function can run for two events that pass it different ones. */
const known = createAnswersPerRun<
  FunctionRoot,
  Map<NonNullable<RouteHook["values"]>, () => HookCalls>
>();

/** What `target` calls out of sight when it runs for `hook`. One function is asked about once, however many routes set it. */
export function hookCallsOf(
  target: FunctionRoot,
  hook: RouteHook,
  resolution: ResolutionStore | undefined,
): HookCalls {
  if (
    resolution === undefined ||
    hook.values === undefined ||
    !changesResponse(hook)
  ) {
    return NOTHING;
  }

  const { values } = hook;
  const byValues = known.of(resolution, target, () => new Map());
  return askedOnce(byValues, values, () =>
    readHookCalls(target, values, resolution),
  );
}

function readHookCalls(
  target: FunctionRoot,
  values: NonNullable<RouteHook["values"]>,
  resolution: ResolutionStore,
): HookCalls {
  const parameters = target.getParameters();
  const ownMethods = new Map(
    values.flatMap(({ parameter, methods }) => {
      const node = parameters[parameter];
      return node === undefined
        ? []
        : [[nodeId(node), new Set(methods)] as const];
    }),
  );
  if (ownMethods.size === 0) {
    return NOTHING;
  }

  const { nodeOf } = resolution.factAccess();
  const uses = settledUsesOf([...ownMethods.keys()], resolution);
  const reached = new Set<string>();
  const outOfSight: (CallExpression | NewExpression)[] = [];
  for (const [key, one] of uses) {
    const added = one.calls.filter(
      ({ method }) => ownMethods.get(key)?.has(method) !== true,
    );
    const passed = one.arguments.filter((call) => !one.into.has(call));
    const calls = [...one.calls.map(({ call }) => call), ...one.arguments];
    for (const call of calls) {
      const file = nodeOf(call)?.getSourceFile().getFilePath();
      if (file !== undefined) {
        reached.add(file);
      }
    }

    for (const call of [...added.map((each) => each.call), ...passed]) {
      const node = nodeOf(call);
      if (Node.isCallExpression(node) || Node.isNewExpression(node)) {
        outOfSight.push(node);
      }
    }
  }

  const [first] = outOfSight.sort(bySourcePosition);
  return {
    unfollowed: first === undefined ? null : stopAt(first),
    files: [...reached].sort(),
  };
}

function bySourcePosition(one: Node, other: Node): number {
  const file = one.getSourceFile().getFilePath();
  const otherFile = other.getSourceFile().getFilePath();
  if (file !== otherFile) {
    return file < otherFile ? -1 : 1;
  }
  return one.getStart() - other.getStart();
}

function stopAt(call: CallExpression | NewExpression): UnfollowedCall {
  const written = call.getExpression().getText().split("\n")[0] ?? "";
  const file = path.basename(call.getSourceFile().getFilePath());
  return {
    callee: written.slice(0, 80),
    reason: "callInHook",
    at: `${file}:${call.getStartLineNumber()}`,
  };
}
