/**
 * What a consumer does with a body field that some responses leave out.
 *
 *   page.next?.cursor ?? null
 *
 * has no branch, and works with a page that has a `next` and with one
 * that doesn't. The extractor records whether the code needs each field
 * it reads, and this module asks that for one field.
 */

import { copesWithout, shapeWhereSent } from "@suss/behavioral-ir";
import { ownValue } from "@suss/ir-core";

import { unwrapBodyField } from "../contract/declaredContract.js";

import type {
  BehavioralSummary,
  Transition,
  TypeShape,
} from "@suss/behavioral-ir";

/**
 * From the mildest to the worst: the consumer never reads the field, it
 * goes on without it, it takes whatever is there without a test, or it
 * reads a member off it, which throws when there's nothing.
 */
const WITHOUT_FIELD = ["unread", "copes", "takes", "throws"] as const;

export type WithoutField = (typeof WITHOUT_FIELD)[number];

function readWithDefault(
  object: Extract<TypeShape, { type: "record" }>,
  key: string,
): boolean {
  return (object.readsWithDefault ?? []).some(({ paths }) =>
    paths.some((path) => path.length === 1 && path[0] === key),
  );
}

/** What the code with these reads does when the last field of `path` isn't in the body. */
function readsWithoutField(
  reads: TypeShape,
  path: readonly string[],
): WithoutField {
  const object = shapeWhereSent(reads);
  const [key, ...rest] = path;
  if (object.type !== "record" || key === undefined) {
    return "unread";
  }

  const read = ownValue(object.properties, key);
  if (read === undefined) {
    return "unread";
  }

  if (rest.length > 0) {
    return readsWithoutField(read, rest);
  }

  const nullSafe = read.type === "record" && read.nullSafe === true;
  if (copesWithout(read) || nullSafe || readWithDefault(object, key)) {
    return "copes";
  }

  return read.type === "record" ? "throws" : "takes";
}

/** The worst any of these branches does when a response leaves out the field at `path`. */
export function withoutField(
  consumer: BehavioralSummary,
  branches: readonly Transition[],
  path: readonly string[],
): WithoutField {
  const each = branches.map(({ expectedInput }) =>
    expectedInput === undefined || expectedInput === null
      ? "unread"
      : readsWithoutField(unwrapBodyField(expectedInput, consumer), path),
  );
  return each.reduce<WithoutField>(worseOf, "unread");
}

function worseOf(a: WithoutField, b: WithoutField): WithoutField {
  return WITHOUT_FIELD.indexOf(a) > WITHOUT_FIELD.indexOf(b) ? a : b;
}
