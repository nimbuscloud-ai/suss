/**
 * Makers of rows for values that are settled, such as the names a folder
 * listing gives. Each takes a function on plain text, on the items of a
 * list or on a call's arguments, and the row gives an unread value when
 * what it needs isn't settled or the function gives null.
 *
 * The rows every value is read with keep what is known of a text that is
 * only partly read. These don't, so they are for code whose values matter
 * only when they are known in full.
 */

import { itemsOf } from "./timesRun.js";
import {
  constant,
  constantOf,
  force,
  hole,
  literalOf,
  text,
  type Value,
} from "./value.js";

import type { CallInput, Row } from "./language.js";

const unread = hole("value");

/** What a record has under a name, whether or not suss read all of the record. */
export function recordField(
  value: Value | undefined,
  name: string,
): Value | undefined {
  const content = value === undefined ? undefined : force(value);
  return content?.kind === "record"
    ? content.fields.get(name)?.value
    : undefined;
}

export function recordText(
  value: Value | undefined,
  name: string,
): string | null {
  const field = recordField(value, name);
  return field === undefined ? null : literalOf(field);
}

/** The text of each value, or null when one isn't settled. */
export function textsOf(values: readonly Value[]): string[] | null {
  const texts = values.map((value) => literalOf(value));
  return texts.includes(null) ? null : texts.map((one) => one ?? "");
}

export function textAt(
  args: readonly Value[],
  position: number,
): string | null {
  const argument = args[position];
  return argument === undefined ? null : literalOf(argument);
}

/** The numbers a method takes a part by, or null when one isn't settled. */
export function numbersOf(args: readonly Value[]): number[] | null {
  const numbers = args.map((one) => constantOf(one));
  return numbers.every((one) => typeof one === "number") ? numbers : null;
}

/** What the function that a call is given at `position` returns for each item, or null when it can't be run. */
export function returnedForEach(
  items: readonly Value[],
  { returnedBy }: CallInput,
  position = 0,
): Value[] | null {
  const results = items.map(
    (item, at) => returnedBy?.(position, [item, constant(at)]) ?? null,
  );
  return results.includes(null) ? null : results.map((one) => one ?? unread);
}

/** A method of a text. */
export function onText(
  method: string,
  apply: (receiver: string, input: CallInput) => Value | null,
): Row {
  return {
    kind: "method",
    method,
    on: "string",
    apply: (input) => {
      const receiver =
        input.receiver === null ? null : literalOf(input.receiver);
      return {
        result: (receiver === null ? null : apply(receiver, input)) ?? unread,
      };
    },
  };
}

/** A method of a text that takes another one, such as a test for how it ends. */
export function withText(
  method: string,
  apply: (receiver: string, other: string) => string | number | boolean,
): Row {
  return onText(method, (receiver, { args }) => {
    const other = textAt(args, 0);
    const result = other === null ? null : apply(receiver, other);
    if (result === null) {
      return null;
    }
    return typeof result === "string" ? text(result) : constant(result);
  });
}

/** A method of a list whose length is settled. */
export function onList(
  method: string,
  apply: (items: readonly Value[], input: CallInput) => Value | null,
): Row {
  return {
    kind: "method",
    method,
    on: "sequence",
    apply: (input) => {
      const items = itemsOf(input.receiver ?? unread);
      return {
        result: (items === null ? null : apply(items, input)) ?? unread,
      };
    },
  };
}

/** A method of a record, given the record. */
export function onRecord(
  method: string,
  apply: (receiver: Value, input: CallInput) => Value | null,
): Row {
  return {
    kind: "method",
    method,
    on: "record",
    apply: (input) => ({
      result:
        (input.receiver === null ? null : apply(input.receiver, input)) ??
        unread,
    }),
  };
}

/** A function of a module, or with `constructs` a class of it. It keeps no argument, so it gets the content of each. */
export function onCall(
  module: string,
  name: string,
  apply: (args: readonly Value[], input: CallInput) => Value | null,
  constructs = false,
): Row {
  return {
    kind: "callee",
    origin: { module, name },
    constructs,
    apply: (input) => ({
      result:
        apply(
          input.args.map((one) => input.contentOf(one)),
          input,
        ) ?? unread,
    }),
  };
}
