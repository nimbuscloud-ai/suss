/**
 * Whether a decorator on a route's function has the library check the
 * request before it calls the function, as flask-restx's `expect` does:
 *
 *   @api.expect(order, validate=True)
 *
 * A setting suss can't read, or an argument it can't tell the kind of,
 * leaves the answer in doubt with that as the reason.
 */

import { pickedFrom } from "@suss/recognize";
import { factCallOps } from "@suss/recognize/ops";
import { settledConstantOf } from "@suss/values";

import { stripDecorators } from "./ast.js";
import { factSourceOf } from "./factSource.js";
import { writtenValueOf } from "./facts/resolve.js";
import {
  evaluatedValue,
  nodeOfResolutionKey,
  resolutionKeyOf,
} from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { CallOps, ValueOps } from "@suss/extractor";
import type { PyCheckingDecorator } from "./pack.js";
import type { PyNode } from "./parser.js";

/** A check the library makes, and why suss doubts it does. */
export interface RequestCheck {
  readonly form: PyCheckingDecorator;
  readonly doubt?: string;
}

/** Whether something is so, or the source text suss couldn't read that decides it. */
type Answer = "yes" | "no" | { readonly unread: string };

/**
 * The check the library makes before it calls the function, or null when
 * it makes none. The outermost of several such decorators decides, since
 * each replaces what the one under it said.
 */
export function checkBefore(
  definition: PyNode,
  forms: readonly PyCheckingDecorator[],
  facts: Database | undefined,
): RequestCheck | null {
  if (facts === undefined || forms.length === 0 || definition.parent === null) {
    return null;
  }

  for (const decorator of stripDecorators(definition.parent).decorators) {
    const call = decoratorCall(decorator, facts);
    const form =
      call === null
        ? undefined
        : forms.find(
            (one) =>
              one.method === call.method() && call.receiverIsFrom(one.on),
          );
    if (call !== null && form !== undefined) {
      return checkMade(call, form, facts);
    }
  }
  return null;
}

function decoratorCall(decorator: PyNode, facts: Database): CallOps | null {
  const written = decorator.namedChild(0);
  const key = written?.type === "call" ? resolutionKeyOf(written, facts) : null;
  return key === null ? null : factCallOps(key, factSourceOf(facts));
}

function checkMade(
  call: CallOps,
  form: PyCheckingDecorator,
  facts: Database,
): RequestCheck | null {
  const answers = [turnedOn(call, form, facts), hasModel(call, form, facts)];
  if (answers.includes("no")) {
    return null;
  }

  const [unread] = answers.flatMap((one) =>
    typeof one === "string" ? [] : [one.unread],
  );
  return unread === undefined
    ? { form }
    : {
        form,
        doubt: `suss couldn't read \`${unread}\`, which decides whether \`${form.method}\` checks the request`,
      };
}

/** Whether the decorator's own setting turns the check on. */
function turnedOn(
  call: CallOps,
  { keyword }: PyCheckingDecorator,
  facts: Database,
): Answer {
  const passed = pickedFrom(call, [{ keyword }]);
  if (passed === undefined) {
    return call.splats?.().keywords === true ? { unread: keyword } : "no";
  }

  const key = passed.site?.() ?? "";
  const node =
    nodeOfResolutionKey(key, facts) ??
    nodeOfResolutionKey(writtenValueOf(facts, key) ?? "", facts);
  const setting =
    node === null ? undefined : settledConstantOf(evaluatedValue(node, facts));
  if (setting === undefined) {
    return { unread: factSourceOf(facts).textOf(key) };
  }
  return setting ? "yes" : "no";
}

/** Whether the decorator is passed something to check a request against. */
function hasModel(
  call: CallOps,
  { checks, documents }: PyCheckingDecorator,
  facts: Database,
): Answer {
  const each = Array.from({ length: call.positionalCount?.() ?? 0 }).map(
    (_, at): Answer => {
      const value = alone(call.valueAt(at), facts);
      const made = value?.asCall?.({ follow: "namesAndFields" }) ?? null;
      if (value === null || made?.isFrom(documents) === true) {
        return "no";
      }
      return made?.isFrom(checks) === true
        ? "yes"
        : { unread: value.source?.() ?? "" };
    },
  );
  const unpacks = (call.splats?.().positionalFrom ?? null) !== null;
  return (
    each.find((one) => one === "yes") ??
    each.find((one) => one !== "no") ??
    (unpacks
      ? { unread: factSourceOf(facts).textOf(call.site?.() ?? "") }
      : "no")
  );
}

/** The value itself, or the one item of a list. The library checks nothing against a longer list, or against a tuple. */
function alone(value: ValueOps | null, facts: Database): ValueOps | null {
  const listed = value?.listed?.() ?? null;
  if (listed === null) {
    return value;
  }

  const [only, ...more] = listed.entries;
  return more.length === 0 &&
    nodeOfResolutionKey(listed.key, facts)?.type === "list"
    ? (only?.value ?? null)
    : null;
}
