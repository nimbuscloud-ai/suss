/**
 * Reads the attributes on a Rust item, with each `cfg_attr` opened out
 * into the attributes it adds, and says which builds the item's `cfg`s
 * leave it in.
 *
 * suss doesn't know which platform or features an app is built for, so a
 * predicate such as `unix` or `feature = "x"` could be true or false.
 * `test` is settled: Cargo compiles a crate once without it, for a normal
 * build, and once with it, for tests. Each `cfg` is worked out for both.
 * Two spellings of one option are one option, so `unix` and
 * `not(target_family = "unix")` can't both be true, and neither can two
 * values of a key a target has one of, such as `target_os`.
 */

import type { RustNode } from "./parser.js";

export const COMMENTS: ReadonlySet<string> = new Set([
  "line_comment",
  "block_comment",
]);

export type CfgPredicate =
  | { readonly kind: "all"; readonly of: readonly CfgPredicate[] }
  | { readonly kind: "any"; readonly of: readonly CfgPredicate[] }
  | { readonly kind: "not"; readonly of: CfgPredicate }
  | { readonly kind: "literal"; readonly value: boolean }
  | { readonly kind: "option"; readonly text: string };

/** Which of the two builds Cargo makes of a crate something can be in. */
export interface Builds {
  readonly normal: boolean;
  readonly test: boolean;
}

export const EVERY_BUILD: Builds = { normal: true, test: true };

const PREDICATE_TEXTS = new WeakMap<CfgPredicate, string>();

/** A predicate written out, once for each predicate read. */
function predicateText(predicate: CfgPredicate): string {
  const known = PREDICATE_TEXTS.get(predicate);
  if (known !== undefined) {
    return known;
  }
  const text = JSON.stringify(predicate);
  PREDICATE_TEXTS.set(predicate, text);
  return text;
}

/** The builds worked out so far, since one file asks about the same few lists of `cfg`s again and again. */
const BUILDS = new Map<string, Builds>();

/** How many are kept before the list is started again. */
const MOST_BUILDS_KEPT = 50_000;

/** The builds in `within` where every predicate could be true. */
export function buildsUnder(
  predicates: readonly CfgPredicate[],
  within: Builds,
): Builds {
  if (predicates.length === 0) {
    return within;
  }
  const unique = [...new Set(predicates.map(predicateText))];
  const key = `${within.normal},${within.test},${unique.join(",")}`;
  const known = BUILDS.get(key);
  if (known !== undefined) {
    return known;
  }
  const all: CfgPredicate = {
    kind: "all",
    of: unique.map((one) => JSON.parse(one) as CfgPredicate),
  };
  const options = [...optionsIn(all)].filter((option) => option !== "test");
  const builds = {
    normal: within.normal && couldBeTrue(all, options, false),
    test: within.test && couldBeTrue(all, options, true),
  };
  if (BUILDS.size >= MOST_BUILDS_KEPT) {
    BUILDS.clear();
  }
  BUILDS.set(key, builds);
  return builds;
}

export function inNoBuild(builds: Builds): boolean {
  return !builds.normal && !builds.test;
}

/** Whether one build could have every predicate true. */
export function couldAllBeTrue(predicates: readonly CfgPredicate[]): boolean {
  return !inNoBuild(buildsUnder(predicates, EVERY_BUILD));
}

/** Past this many options, each is read as able to take either value whatever the others are. */
const MOST_OPTIONS_TRIED = 12;

/** Whether some value of each option makes the predicate true, with `test` given. */
function couldBeTrue(
  predicate: CfgPredicate,
  options: readonly string[],
  test: boolean,
): boolean {
  if (options.length > MOST_OPTIONS_TRIED) {
    return settle(predicate, new Map([["test", test]])) !== false;
  }

  for (let set = 0; set < 2 ** options.length; set += 1) {
    const on = options.filter((_, index) => ((set >> index) & 1) === 1);
    if (!targetCouldBe(on)) {
      continue;
    }

    const values = new Map(
      options.map((option) => [option, on.includes(option)]),
    );
    values.set("test", test);
    if (settle(predicate, values) === true) {
      return true;
    }
  }
  return false;
}

/** The keys a target has one value of, such as `target_os`. A feature or a target family can have several. */
const ONE_VALUE_KEYS: ReadonlySet<string> = new Set([
  "target_os",
  "target_arch",
  "target_env",
  "target_abi",
  "target_vendor",
  "target_endian",
  "target_pointer_width",
  "panic",
]);

/** Whether a target could have every one of these options true. No target is both `unix` and `windows`. */
function targetCouldBe(on: readonly string[]): boolean {
  if (on.includes("unix") && on.includes("windows")) {
    return false;
  }
  const keys = on
    .map((option) => option.split("=")[0] ?? option)
    .filter((key) => ONE_VALUE_KEYS.has(key));
  return new Set(keys).size === keys.length;
}

const INNER_PREDICATES: {
  readonly [K in CfgPredicate["kind"]]: (
    predicate: Extract<CfgPredicate, { kind: K }>,
  ) => readonly CfgPredicate[];
} = {
  all: ({ of }) => of,
  any: ({ of }) => of,
  not: ({ of }) => [of],
  literal: () => [],
  option: () => [],
};

/** Each option a predicate reads, in the spelling `optionKey` gives it. */
function optionsIn(
  predicate: CfgPredicate,
  found = new Set<string>(),
): Set<string> {
  if (predicate.kind === "option") {
    found.add(optionKey(predicate.text));
  }
  const inner = INNER_PREDICATES[predicate.kind] as (
    predicate: CfgPredicate,
  ) => readonly CfgPredicate[];
  for (const one of inner(predicate)) {
    optionsIn(one, found);
  }
  return found;
}

/** rustc sets `unix` and `windows` exactly where it sets those families. */
const FAMILY_SHORTHANDS: ReadonlyMap<string, string> = new Map([
  ['target_family="unix"', "unix"],
  ['target_family="windows"', "windows"],
]);

const OPTION_KEYS = new Map<string, string>();

/** One spelling for each option: `feature = "x"` and `feature="x"` are one, and so are `unix` and `target_family = "unix"`. */
function optionKey(text: string): string {
  const known = OPTION_KEYS.get(text);
  if (known !== undefined) {
    return known;
  }
  const compact = text.replace(/\s+/g, "");
  const key = FAMILY_SHORTHANDS.get(compact) ?? compact;
  OPTION_KEYS.set(text, key);
  return key;
}

/** The options known to be on or off, in the spelling `optionKey` gives them. An option not listed could be either. */
type OptionValues = ReadonlyMap<string, boolean>;

type ValueReaders = {
  readonly [K in CfgPredicate["kind"]]: (
    predicate: Extract<CfgPredicate, { kind: K }>,
    options: OptionValues,
  ) => boolean | null;
};

const VALUE_READERS: ValueReaders = {
  all: ({ of }, options) => {
    const values = of.map((predicate) => settle(predicate, options));
    if (values.includes(false)) {
      return false;
    }
    return values.includes(null) ? null : true;
  },

  any: ({ of }, options) => {
    const values = of.map((predicate) => settle(predicate, options));
    if (values.includes(true)) {
      return true;
    }
    return values.includes(null) ? null : false;
  },

  not: ({ of }, options) => {
    const value = settle(of, options);
    return value === null ? null : !value;
  },
  literal: ({ value }) => value,
  option: ({ text }, options) => options.get(optionKey(text)) ?? null,
};

/** Null when it depends on an option `options` leaves open. */
function settle(
  predicate: CfgPredicate,
  options: OptionValues,
): boolean | null {
  const read = VALUE_READERS[predicate.kind] as (
    predicate: CfgPredicate,
    options: OptionValues,
  ) => boolean | null;
  return read(predicate, options);
}

/** A predicate as a `cfg` or `cfg_attr` writes it. */
export interface WrittenCfg {
  readonly predicate: CfgPredicate;
  readonly text: string;
}

export interface ItemAttribute {
  /** Such as `path`, `cfg` or `tokio::test`. */
  readonly name: string;
  /** The tokens inside its `(..)`, split at the commas. */
  readonly args: readonly (readonly RustNode[])[];
  /** The value after `=`. */
  readonly value: RustNode | null;
  /** The predicates of the `cfg_attr`s around it, which all have to be true for the attribute to be there. */
  readonly when: readonly WrittenCfg[];
}

/** The attributes of `attribute_item` and `inner_attribute_item` nodes. */
export function attributesOf(items: readonly RustNode[]): ItemAttribute[] {
  return items.flatMap((item) => {
    const attribute = item.namedChildren.find(
      (child) => child.type === "attribute",
    );
    return attribute === undefined ? [] : openOut(attribute.children, []);
  });
}

/** An attribute's own tokens and one written inside `cfg_attr(..)` have the same parts in the same order. */
function openOut(
  tokens: readonly RustNode[],
  when: readonly WrittenCfg[],
): ItemAttribute[] {
  const end = tokens.findIndex(
    (token) => token.type === "token_tree" || token.type === "=",
  );
  const path = end === -1 ? tokens : tokens.slice(0, end);
  const after = tokens[end];
  const args = after?.type === "token_tree" ? argumentsIn(after) : [];
  const name = path.map((token) => token.text).join("");
  if (name !== "cfg_attr") {
    const value = after?.type === "=" ? (tokens[end + 1] ?? null) : null;
    return [{ name, args, value, when }];
  }

  const [predicate, ...added] = args;
  if (predicate === undefined) {
    return [];
  }
  const under = [...when, writtenCfg(predicate)];
  return added.flatMap((attribute) => openOut(attribute, under));
}

/** The comma-separated groups inside a `(..)` token tree. */
function argumentsIn(tree: RustNode): RustNode[][] {
  const groups: RustNode[][] = [[]];
  for (const token of tree.children.slice(1, -1)) {
    if (token.type === ",") {
      groups.push([]);
      continue;
    }

    if (!COMMENTS.has(token.type)) {
      groups[groups.length - 1]?.push(token);
    }
  }
  return groups.filter((group) => group.length > 0);
}

function writtenCfg(tokens: readonly RustNode[]): WrittenCfg {
  return { predicate: predicateOf(tokens), text: textOf(tokens) };
}

function textOf(tokens: readonly RustNode[]): string {
  const [first] = tokens;
  const last = tokens[tokens.length - 1];
  return first === undefined || last === undefined
    ? ""
    : first.tree.source.slice(first.startIndex, last.endIndex);
}

type Combine = (of: readonly CfgPredicate[]) => CfgPredicate | null;

const COMBINATORS = new Map<string, Combine>([
  ["all", (of) => ({ kind: "all", of })],
  ["any", (of) => ({ kind: "any", of })],
  ["not", ([of]) => (of === undefined ? null : { kind: "not", of })],
]);

function predicateOf(tokens: readonly RustNode[]): CfgPredicate {
  const [head, inner] = tokens;
  if (tokens.length === 1 && head?.type === "boolean_literal") {
    return { kind: "literal", value: head.text === "true" };
  }

  const combine = COMBINATORS.get(head?.text ?? "");
  const combined =
    tokens.length === 2 && inner?.type === "token_tree"
      ? combine?.(argumentsIn(inner).map(predicateOf))
      : null;
  return combined ?? { kind: "option", text: textOf(tokens) };
}

/** What an item's `cfg` attributes require. `cfg_attr(a, cfg(b))` requires `b` only where `a` is true. */
export function cfgPredicates(
  attributes: readonly ItemAttribute[],
): CfgPredicate[] {
  return attributes.flatMap(({ name, args, when }): CfgPredicate[] => {
    const [written] = args;
    if (name !== "cfg" || written === undefined) {
      return [];
    }
    const predicate = predicateOf(written);
    return when.length === 0
      ? [predicate]
      : [{ kind: "any", of: [noneAdded(when), predicate] }];
  });
}

/** The text of each `cfg` an item always has, such as `feature = "private"`. */
export function cfgTexts(attributes: readonly ItemAttribute[]): string[] {
  return attributes.flatMap(({ name, args, when }) =>
    name === "cfg" && when.length === 0 && args[0] !== undefined
      ? [textOf(args[0])]
      : [],
  );
}

/** A `cfg_attr` doesn't add its attributes where one of the predicates around it is false. */
function noneAdded(when: readonly WrittenCfg[]): CfgPredicate {
  return {
    kind: "not",
    of: { kind: "all", of: when.map(({ predicate }) => predicate) },
  };
}

/** One place a module's items, or the files of its own modules, can be. */
export interface ModPlace {
  /** A `path` attribute's value, or null for the place the module's name gives. */
  readonly path: string | null;
  /** True in the builds where this is the place. */
  readonly predicates: readonly CfgPredicate[];
  /** The text of the `cfg_attr` predicates the `path` is under. */
  readonly cfg: readonly string[];
}

/**
 * rustc takes the first `path` an item has. One under a `cfg_attr` is
 * there in some builds, and the ones after it count in the others, down to
 * the place the module's name gives.
 */
export function modPlaces(attributes: readonly ItemAttribute[]): ModPlace[] {
  const places: ModPlace[] = [];
  const earlier: CfgPredicate[] = [];
  for (const { name, value, when } of attributes) {
    const path = name === "path" ? stringValue(value) : null;
    if (path === null) {
      continue;
    }

    places.push({
      path,
      predicates: [...earlier, ...when.map(({ predicate }) => predicate)],
      cfg: when.map(({ text }) => text),
    });
    if (when.length === 0) {
      return places;
    }
    earlier.push(noneAdded(when));
  }
  return [...places, { path: null, predicates: earlier, cfg: [] }];
}

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["\\\\", "\\"],
  ['\\"', '"'],
  ["\\'", "'"],
]);

/** The text of a string literal, with the escapes a file path can have read back. */
function stringValue(literal: RustNode | null): string | null {
  if (
    literal?.type !== "string_literal" &&
    literal?.type !== "raw_string_literal"
  ) {
    return null;
  }
  return literal.namedChildren
    .map((part) => ESCAPES.get(part.text) ?? part.text)
    .join("");
}

/** `#[test]` and the test attributes of async runtimes, such as `#[tokio::test]`, compile a function only for tests. */
export function isTestAttribute({ name, when }: ItemAttribute): boolean {
  return when.length === 0 && (name === "test" || name.endsWith("::test"));
}

/** The attribute items immediately before a node among its siblings, with comments allowed between them. */
export function outerAttributeItems(node: RustNode): RustNode[] {
  const siblings = node.parent?.children ?? [];
  const found: RustNode[] = [];
  for (let index = siblings.indexOf(node) - 1; index >= 0; index--) {
    const sibling = siblings[index];
    if (sibling === undefined || COMMENTS.has(sibling.type)) {
      continue;
    }

    if (sibling.type !== "attribute_item") {
      break;
    }
    found.unshift(sibling);
  }
  return found;
}
