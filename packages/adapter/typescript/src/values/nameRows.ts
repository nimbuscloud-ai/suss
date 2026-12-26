/**
 * The string, regular expression and array methods that code takes a file's
 * name apart with, or picks names from a list with:
 *
 *     fs.readdirSync(routes)
 *       .filter((file) => /\.js$/.test(file))
 *       .map((file) => file.replace(/\.js$/, ""))
 *
 * They run on names that are known in full. The rows that every value is
 * read with leave them out, since a file's name is only worth taking apart
 * where something loads the file.
 */

import {
  constant,
  constantOf,
  hole,
  itemsOf,
  literalOf,
  numbersOf,
  onList,
  onText,
  type Row,
  recordField,
  returnedForEach,
  sequence,
  text,
  textAt,
  textsOf,
  type Value,
  withText,
} from "@suss/values";

import { javascriptTruthiness } from "./truthiness.js";

/** The operator the lowering writes for `name[0]`. */
export const ITEM_AT = "item at";

const REGEX = "\u0000regex";

const unread = hole("value");

/** A regular expression, which the engine has no value for. */
export function regexLiteral(written: string): string {
  return REGEX + written;
}

export function regexOf(value: Value | undefined): RegExp | null {
  const written = value === undefined ? null : literalOf(value);
  if (written?.startsWith(REGEX) !== true) {
    return null;
  }
  const body = written.slice(REGEX.length);
  const end = body.lastIndexOf("/");
  try {
    return new RegExp(body.slice(1, end), body.slice(end + 1));
  } catch {
    return null;
  }
}

function replaced(
  receiver: string,
  args: readonly Value[],
  all: boolean,
): Value | null {
  const by = textAt(args, 1);
  const wanted = regexOf(args[0]) ?? textAt(args, 0);
  if (wanted === null || by === null) {
    return null;
  }
  return text(
    all && typeof wanted === "string"
      ? receiver.replaceAll(wanted, by)
      : receiver.replace(wanted, by),
  );
}

const textRows: Row[] = [
  withText("endsWith", (receiver, other) => receiver.endsWith(other)),
  withText("startsWith", (receiver, other) => receiver.startsWith(other)),
  withText("includes", (receiver, other) => receiver.includes(other)),
  withText("indexOf", (receiver, other) => receiver.indexOf(other)),
  withText("lastIndexOf", (receiver, other) => receiver.lastIndexOf(other)),
  onText("replace", (receiver, { args }) => replaced(receiver, args, false)),
  onText("replaceAll", (receiver, { args }) => replaced(receiver, args, true)),
  onText("trim", (receiver) => text(receiver.trim())),
  onText("slice", (receiver, { args }) => {
    const numbers = numbersOf(args);
    return numbers === null ? null : text(receiver.slice(...numbers));
  }),
  onText("substring", (receiver, { args }) => {
    const [start, end] = numbersOf(args) ?? [];
    return start === undefined ? null : text(receiver.substring(start, end));
  }),
  onText("charAt", (receiver, { args }) => {
    const [at] = numbersOf(args) ?? [];
    return at === undefined ? null : text(receiver.charAt(at));
  }),
  onText("split", (receiver, { args }) => {
    const by = regexOf(args[0]) ?? textAt(args, 0);
    return by === null ? null : sequence(receiver.split(by).map(text));
  }),
  onText("match", (receiver, { args }) => {
    const pattern = regexOf(args[0]);
    if (pattern === null) {
      return null;
    }
    const found = receiver.match(pattern);
    return found === null
      ? constant(null)
      : sequence([...found].map((one) => text(one ?? "")));
  }),
  onText("test", (_receiver, { receiver, args }) => {
    const pattern = regexOf(receiver ?? undefined);
    const tested = textAt(args, 0);
    return pattern === null || tested === null
      ? null
      : constant(pattern.test(tested));
  }),
];

/** The place of a text in a list of them, or null when one isn't settled. */
function placeIn(
  items: readonly Value[],
  args: readonly Value[],
): number | null {
  const wanted = textAt(args, 0);
  const texts = textsOf(items);
  return wanted === null || texts === null ? null : texts.indexOf(wanted);
}

const listRows: Row[] = [
  ...["sort", "reverse", "toSorted", "toReversed"].map((method) =>
    onList(method, (items) => sequence(items)),
  ),
  onList("map", (items, input) => {
    const results = returnedForEach(items, input);
    return results === null ? null : sequence(results);
  }),
  onList("filter", (items, input) => {
    const kept = returnedForEach(items, input)?.map((one) =>
      javascriptTruthiness(input.contentOf(one)),
    );
    return kept === undefined || kept.includes(null)
      ? null
      : sequence(items.filter((_, at) => kept[at] === true));
  }),
  onList("slice", (items, { args }) => {
    const numbers = numbersOf(args);
    return numbers === null ? null : sequence(items.slice(...numbers));
  }),
  onList("includes", (items, { args }) => {
    const place = placeIn(items, args);
    return place === null ? null : constant(place !== -1);
  }),
  onList("indexOf", (items, { args }) => {
    const place = placeIn(items, args);
    return place === null ? null : constant(place);
  }),
  onList("pop", (items) => items.at(-1) ?? constant(undefined)),
  onList("shift", (items) => items[0] ?? constant(undefined)),
  onList("at", (items, { args }) => {
    const [at] = numbersOf(args) ?? [];
    return at === undefined ? null : (items.at(at) ?? constant(undefined));
  }),
];

/** `name[0]` of a text or a list, which the engine has for a list alone. */
const itemRow: Row = {
  kind: "operator",
  operator: ITEM_AT,
  arity: 2,
  apply: ([of = unread, position = unread], contentOf) => {
    const content = contentOf(of);
    const at = Number(constantOf(position));
    const written = literalOf(content);
    if (written !== null) {
      const letter = written[at];
      return letter === undefined ? constant(undefined) : text(letter);
    }

    const items = itemsOf(content);
    return items === null
      ? (recordField(content, String(at)) ?? unread)
      : (items[at] ?? constant(undefined));
  },
};

export const nameRows: readonly Row[] = [...textRows, ...listRows, itemRow];
