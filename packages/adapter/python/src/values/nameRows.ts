/**
 * The string and list methods, slices and builtins that code takes a file's
 * name apart with, or picks names from a list with:
 *
 *     names = [f[:-3] for f in os.listdir(folder) if f.endswith(".py")]
 *
 * They run on names that are known in full. The rows that every value is
 * read with leave them out, since a file's name is only worth taking apart
 * where something loads the file.
 */

import {
  constant,
  constantOf,
  force,
  hole,
  itemsOf,
  literalOf,
  numbersOf,
  onCall,
  onList,
  onRecord,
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

import { pythonTruthiness } from "./truthiness.js";

/** The operators the lowering writes for `name[0]`, for each form of a slice and for a comprehension. */
export const ITEM_AT = "[n]";
export const SLICE = "[n:n]";
export const SLICE_FROM = "[n:]";
export const SLICE_TO = "[:n]";

/** The operator for what a name at a position takes in `name, ending = os.path.splitext(file)`. */
export function itemAt(position: number): string {
  return `[${position}]`;
}

/** The positions that have such an operator, which is more than any tuple of a file's name has. */
const POSITIONS = [0, 1, 2, 3, 4];

/** The callee the lowering gives a comprehension, whose arguments are the list, the item it makes and each `if`. */
export const COMPREHENSION = { module: "comprehension", name: "each" } as const;

const unread = hole("value");

/** The texts a method takes as one argument, which may be a tuple of them. */
function anyOf(args: readonly Value[], contentOf: (one: Value) => Value) {
  const [one] = args;
  const content = one === undefined ? unread : contentOf(one);
  return textsOf(itemsOf(content) ?? [content]);
}

function testsText(
  method: string,
  apply: (receiver: string, other: string) => boolean,
): Row {
  return onText(method, (receiver, { args, contentOf }) => {
    const others = anyOf(args, contentOf);
    return others === null
      ? null
      : constant(others.some((other) => apply(receiver, other)));
  });
}

/** `split` and `rsplit` with a separator, and how many times to split when the call says so. */
function splitText(method: string, fromTheEnd: boolean): Row {
  return onText(method, (receiver, { args, named }) => {
    const by = textAt(args, 0);
    const most = args[1] ?? named?.get("maxsplit");
    const times = most === undefined ? -1 : constantOf(most);
    if (by === null || by === "" || typeof times !== "number") {
      return null;
    }

    const parts = receiver.split(by);
    if (times < 0 || parts.length <= times + 1) {
      return sequence(parts.map(text));
    }

    const cut = fromTheEnd ? parts.length - times : times;
    const kept = fromTheEnd
      ? [parts.slice(0, cut).join(by), ...parts.slice(cut)]
      : [...parts.slice(0, cut), parts.slice(cut).join(by)];
    return sequence(kept.map(text));
  });
}

/** `partition` and `rpartition`: what is before the separator, the separator, and what is after it. */
function partsAround(
  method: string,
  find: (receiver: string, by: string) => number,
  missing: (receiver: string) => string[],
): Row {
  return onText(method, (receiver, { args }) => {
    const by = textAt(args, 0);
    if (by === null) {
      return null;
    }
    const at = find(receiver, by);
    const parts =
      at === -1
        ? missing(receiver)
        : [receiver.slice(0, at), by, receiver.slice(at + by.length)];
    return sequence(parts.map(text));
  });
}

/** `strip`, `lstrip` and `rstrip`, which take a set of letters rather than an ending. */
function strippedText(method: string, start: boolean, end: boolean): Row {
  return onText(method, (receiver, { args }) => {
    const letters = args.length === 0 ? " \t\n\r" : textAt(args, 0);
    if (letters === null) {
      return null;
    }

    let from = 0;
    let to = receiver.length;
    while (start && from < to && letters.includes(receiver[from] ?? "")) {
      from += 1;
    }
    while (end && to > from && letters.includes(receiver[to - 1] ?? "")) {
      to -= 1;
    }
    return text(receiver.slice(from, to));
  });
}

const textRows: Row[] = [
  testsText("endswith", (receiver, other) => receiver.endsWith(other)),
  testsText("startswith", (receiver, other) => receiver.startsWith(other)),
  withText("removesuffix", (receiver, other) =>
    other !== "" && receiver.endsWith(other)
      ? receiver.slice(0, -other.length)
      : receiver,
  ),
  withText("removeprefix", (receiver, other) =>
    receiver.startsWith(other) ? receiver.slice(other.length) : receiver,
  ),
  withText("find", (receiver, other) => receiver.indexOf(other)),
  onText("replace", (receiver, { args }) => {
    const [wanted, by] = textsOf(args) ?? [];
    return wanted === undefined || by === undefined
      ? null
      : text(receiver.replaceAll(wanted, () => by));
  }),
  splitText("split", false),
  splitText("rsplit", true),
  partsAround(
    "partition",
    (receiver, by) => receiver.indexOf(by),
    (receiver) => [receiver, "", ""],
  ),
  partsAround(
    "rpartition",
    (receiver, by) => receiver.lastIndexOf(by),
    (receiver) => ["", "", receiver],
  ),
  strippedText("strip", true, true),
  strippedText("lstrip", true, false),
  strippedText("rstrip", false, true),
];

/** The letter of a text, or the item of a list or a tuple, at a position that counts from the end when it's negative. */
function partAt(of: Value, position: number): Value {
  const written = literalOf(of);
  if (written !== null) {
    const letter = written.at(position);
    return letter === undefined ? unread : text(letter);
  }

  const items = itemsOf(of);
  return items === null
    ? (recordField(of, String(position)) ?? unread)
    : (items.at(position) ?? unread);
}

function sliced(of: Value, numbers: readonly number[] | null): Value {
  if (numbers === null) {
    return unread;
  }

  const written = literalOf(of);
  if (written !== null) {
    return text(written.slice(...numbers));
  }
  const items = itemsOf(of);
  return items === null ? unread : sequence(items.slice(...numbers));
}

const partRows: Row[] = [
  {
    kind: "operator",
    operator: ITEM_AT,
    arity: 2,
    apply: ([of = unread, position = unread], contentOf) => {
      const at = constantOf(position);
      return typeof at === "number" ? partAt(contentOf(of), at) : unread;
    },
  },
  ...POSITIONS.map(
    (position): Row => ({
      kind: "operator",
      operator: itemAt(position),
      arity: 1,
      apply: ([of = unread], contentOf) => partAt(contentOf(of), position),
    }),
  ),
  {
    kind: "operator",
    operator: SLICE,
    arity: 3,
    apply: ([of = unread, ...ends], contentOf) =>
      sliced(contentOf(of), numbersOf(ends)),
  },
  {
    kind: "operator",
    operator: SLICE_FROM,
    arity: 2,
    apply: ([of = unread, start = unread], contentOf) =>
      sliced(contentOf(of), numbersOf([start])),
  },
  {
    kind: "operator",
    operator: SLICE_TO,
    arity: 2,
    apply: ([of = unread, end = unread], contentOf) =>
      sliced(contentOf(of), numbersOf([constant(0), end])),
  },
];

/** Whether a text or a list has something in it, or null when either side isn't settled. */
function isIn(wanted: Value, content: Value): boolean | null {
  const looked = literalOf(wanted);
  if (looked === null) {
    return null;
  }

  const written = literalOf(content);
  if (written !== null) {
    return written.includes(looked);
  }
  const texts = textsOf(itemsOf(content) ?? [unread]);
  return texts === null ? null : texts.includes(looked);
}

const membershipRows: Row[] = [true, false].map((isWanted) => ({
  kind: "operator",
  operator: isWanted ? "in" : "not in",
  arity: 2,
  apply: ([wanted = unread, inside = unread], contentOf) => {
    const found = isIn(wanted, contentOf(inside));
    return found === null ? unread : constant(found === isWanted);
  },
}));

/** Which items every condition lets through, or null when one can't be read. */
function letThrough(
  items: readonly Value[],
  conditions: readonly (readonly Value[] | null)[],
  contentOf: (one: Value) => Value,
): boolean[] | null {
  const kept = items.map((_, at) =>
    conditions.map((results) =>
      results === null
        ? null
        : pythonTruthiness(contentOf(results[at] ?? unread)),
    ),
  );
  return kept.some((all) => all.includes(null))
    ? null
    : kept.map((all) => all.every((one) => one === true));
}

const comprehensionRow = onCall(
  COMPREHENSION.module,
  COMPREHENSION.name,
  (args, input) => {
    const items = itemsOf(args[0] ?? unread);
    if (items === null) {
      return null;
    }

    const made = returnedForEach(items, input, 1);
    const conditions = args
      .slice(2)
      .map((_, at) => returnedForEach(items, input, at + 2));
    const kept = letThrough(items, conditions, input.contentOf);
    return made === null || kept === null
      ? null
      : sequence(made.filter((_, at) => kept[at] === true));
  },
);

/** The pairs of a dict suss read whole. */
function pairsOf(value: Value): [string, Value][] | null {
  const content = force(value);
  return content.kind === "record" && !content.open
    ? [...content.fields].map(([key, item]) => [key, item.value])
    : null;
}

const listRows: Row[] = [
  comprehensionRow,
  onList("copy", (items) => sequence(items)),
  onCall("builtins", "sorted", ([list = unread]) =>
    itemsOf(list) === null ? null : list,
  ),
  onCall("builtins", "enumerate", ([list = unread]) => {
    const items = itemsOf(list);
    return items === null
      ? null
      : sequence(items.map((item, at) => sequence([constant(at), item])));
  }),
  onRecord("items", (value) => {
    const pairs = pairsOf(value);
    return pairs === null
      ? null
      : sequence(pairs.map(([key, one]) => sequence([text(key), one])));
  }),
  onRecord("keys", (value) => {
    const pairs = pairsOf(value);
    return pairs === null ? null : sequence(pairs.map(([key]) => text(key)));
  }),
  onRecord("values", (value) => {
    const pairs = pairsOf(value);
    return pairs === null ? null : sequence(pairs.map(([, one]) => one));
  }),
];

export const nameRows: readonly Row[] = [
  ...textRows,
  ...partRows,
  ...membershipRows,
  ...listRows,
];
