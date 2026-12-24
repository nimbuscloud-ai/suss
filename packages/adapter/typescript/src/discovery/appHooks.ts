/**
 * appHooks.ts: a call that registers a function for one of a framework's
 * events, as Fastify's `app.addHook("preHandler", requireUser)` does.
 *
 * The pack lists the events and how to read a function for each. This
 * reads the event and the function out of one call, and says when either
 * is missing and the function may change what a route sends.
 */

import { functionValueOf, stringValueOf } from "./resolveValue.js";

import type {
  HookEvents,
  RouteHook,
  WrapperMethodRegistration,
} from "@suss/extractor";
import type { CallExpression, Node } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

export type HookCall =
  | {
      kind: "read";
      hook: RouteHook;
      /** Where the event comes among the ones the pack lists. */
      stage: number;
      target: FunctionRoot;
    }
  | {
      kind: "unread";
      /** The callee and the event as the source writes them, `app.addHook("preHandler")`. */
      written: string;
    };

/** What the call registers, or null when it can't change what a route sends and there's nothing to read. */
export function hookCallOf(
  call: CallExpression,
  wraps: WrapperMethodRegistration,
  events: HookEvents,
  resolution: ResolutionStore | undefined,
): HookCall | null {
  const args = call.getArguments();
  const eventArg = args[events.eventPosition] as Node | undefined;
  const targetArg = args[wraps.targetPosition] as Node | undefined;
  if (eventArg === undefined || targetArg === undefined) {
    return null;
  }

  const unread: HookCall = {
    kind: "unread",
    written: `${call.getExpression().getText()}(${eventArg.getText()})`,
  };
  const event = stringValueOf(eventArg, resolution);
  if (event === null) {
    return unread;
  }

  const stage = events.hooks.findIndex((hook) => hook.option === event);
  const hook = events.hooks[stage];
  if (hook === undefined) {
    return null;
  }

  const target = functionValueOf(targetArg, resolution);
  if (target !== null) {
    return { kind: "read", hook, stage, target };
  }
  return changesResponse(hook) ? unread : null;
}

/** Whether a function run for this event can send a response, or throw one. */
export function changesResponse(hook: RouteHook): boolean {
  return hook.terminals.some((terminal) => terminal.kind !== "delegate");
}
