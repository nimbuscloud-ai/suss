/**
 * Which arguments the entries of `*args` and `**options` are, when the
 * method reads them or passes them on.
 */

import { children, field, NodeMap, symbolValue } from "../ast.js";
import {
  COLLECTION_CHANGES,
  HASH_ENTRY_METHODS,
  UNNAMED_KEYWORDS,
  UNNAMED_REST,
} from "./languageWords.js";
import { ownerOfName, parametersOf } from "./locals.js";

import type { RbNode, RbTree } from "../parser.js";

/** A method's `*args` or `**options`, by the method and the name. */
export interface RestOwner {
  readonly method: RbNode;
  readonly name: string;
}

/** The arguments that pass more than one value by position. */
export const SPREADS_LIST: ReadonlySet<string> = new Set([
  "splat_argument",
  "forward_argument",
]);

const SPREADS_KEYWORDS: ReadonlySet<string> = new Set([
  "hash_splat_argument",
  "forward_argument",
]);

type NameOfParameter = Record<string, (param: RbNode) => string>;

const REST_NAMES: NameOfParameter = {
  splat_parameter: (param) => field(param, "name")?.text ?? UNNAMED_REST,
  forward_parameter: () => UNNAMED_REST,
};

const NAMED_REST_NAMES: NameOfParameter = {
  hash_splat_parameter: (param) =>
    field(param, "name")?.text ?? UNNAMED_KEYWORDS,
  forward_parameter: () => UNNAMED_KEYWORDS,
};

/** What a parameter that takes any number of arguments is called, `*` when the source gives it no name. Null for another parameter. */
export function restNameIn(param: RbNode): string | null {
  return REST_NAMES[param.type]?.(param) ?? null;
}

/** What a parameter that takes any keyword is called, `**` when the source gives it no name. Null for another parameter. */
export function namedRestNameIn(param: RbNode): string | null {
  return NAMED_REST_NAMES[param.type]?.(param) ?? null;
}

function nameAmongParameters(
  method: RbNode,
  nameIn: (param: RbNode) => string | null,
): string | null {
  const names = parametersOf(method).map(nameIn);
  return names.find((name) => name !== null) ?? null;
}

/**
 * The rest parameter that a name refers to, or null for any other name.
 * Null as well when the method changes the list, since its entries are
 * then no longer the arguments it was passed.
 */
export function restParameterBehind(
  name: RbNode | null | undefined,
  enclosing: RbNode | null,
): RestOwner | null {
  const owner = parameterBehind(name, enclosing, restNameIn);
  return owner !== null && keepsItsEntries(owner.method, owner.name)
    ? owner
    : null;
}

function parameterBehind(
  name: RbNode | null | undefined,
  enclosing: RbNode | null,
  nameIn: (param: RbNode) => string | null,
): RestOwner | null {
  if (name?.type !== "identifier" || enclosing === null) {
    return null;
  }
  const method = ownerOfName(name, name.text, enclosing);
  return method !== null && nameAmongParameters(method, nameIn) === name.text
    ? { method, name: name.text }
    : null;
}

/** The rest parameter that `*args`, `*` or `...` in a call passes on. */
export function restParameterSpreadBy(
  argument: RbNode,
  enclosing: RbNode | null,
): RestOwner | null {
  if (!SPREADS_LIST.has(argument.type) || enclosing === null) {
    return null;
  }
  const [list] = children(argument);
  return list === undefined
    ? unnamedOwner(enclosing, restNameIn, UNNAMED_REST)
    : restParameterBehind(list, enclosing);
}

function unnamedOwner(
  method: RbNode,
  nameIn: (param: RbNode) => string | null,
  name: string,
): RestOwner | null {
  return nameAmongParameters(method, nameIn) === name ? { method, name } : null;
}

/** The hash whose entries `**options`, `**` or `...` in a call passes under their names. Null for another argument. */
export function hashSpreadBy(
  argument: RbNode,
  enclosing: RbNode | null,
): RbNode | RestOwner | null {
  if (!SPREADS_KEYWORDS.has(argument.type)) {
    return null;
  }
  const [hash] = children(argument);
  return hash === undefined && enclosing !== null
    ? unnamedOwner(enclosing, namedRestNameIn, UNNAMED_KEYWORDS)
    : (hash ?? null);
}

/** A read of one keyword argument out of `**options`. */
export interface NamedEntryRead extends RestOwner {
  readonly entry: string;
  /** What the read comes to when the caller leaves the argument out. */
  readonly fallback: RbNode | null;
}

/** The argument that `options[:url]`, `options.fetch(:url)` or `options.delete(:url)` is, or null for any other expression. */
export function namedEntryRead(
  node: RbNode,
  enclosing: RbNode | null,
): NamedEntryRead | null {
  const read = hashReadAt(node);
  const owner =
    read === null
      ? null
      : parameterBehind(read.hash, enclosing, namedRestNameIn);
  return read !== null &&
    owner !== null &&
    namedRestUse(owner.method, owner.name)?.names.has(read.entry) === true
    ? { ...owner, entry: read.entry, fallback: read.fallback }
    : null;
}

interface HashRead {
  readonly hash: RbNode | null;
  readonly entry: string;
  readonly fallback: RbNode | null;
  readonly takesOut: boolean;
}

function hashReadAt(node: RbNode): HashRead | null {
  return HASH_READS[node.type]?.(node) ?? null;
}

const HASH_READS: Record<string, (node: RbNode) => HashRead | null> = {
  element_reference: (node) => {
    const hash = field(node, "object");
    const [key, ...more] = children(node).filter(({ id }) => id !== hash?.id);
    const entry = key === undefined ? null : symbolValue(key);
    return entry === null || more.length > 0 || isWrittenElement(node)
      ? null
      : { hash, entry, fallback: null, takesOut: false };
  },
  call: (node) => {
    const name = field(node, "method")?.text ?? "";
    const method = Object.hasOwn(HASH_ENTRY_METHODS, name)
      ? HASH_ENTRY_METHODS[name]
      : undefined;
    const [key, second = null] = children(field(node, "arguments"));
    const entry = key === undefined ? null : symbolValue(key);
    const goesDeeper = name === "dig" && second !== null;
    return method === undefined || entry === null || goesDeeper
      ? null
      : { hash: field(node, "receiver"), entry, fallback: second, ...method };
  },
};

interface NamedRestUse {
  /** The keyword arguments the method reads. */
  readonly names: ReadonlySet<string>;
  /** Whether the hash still has every argument it arrived with. */
  readonly keepsAll: boolean;
}

/**
 * What was read about each method's rest parameters, by their names, for as
 * long as its file's tree is kept. Every mention of one asks, and the first
 * answer takes a walk over the method.
 */
type RememberedByName<Read> = WeakMap<RbTree, NodeMap<Map<string, Read>>>;

const namedRestUses: RememberedByName<NamedRestUse | null> = new WeakMap();
const keptLists: RememberedByName<boolean> = new WeakMap();

function rememberedFor<Read>(
  byTree: RememberedByName<Read>,
  method: RbNode,
  name: string,
  read: () => Read,
): Read {
  const byMethod = byTree.get(method.tree) ?? new NodeMap<Map<string, Read>>();
  byTree.set(method.tree, byMethod);
  const byName = byMethod.get(method) ?? new Map<string, Read>();
  byMethod.set(method, byName);
  const known = byName.get(name);
  if (known !== undefined) {
    return known;
  }
  const found = read();
  byName.set(name, found);
  return found;
}

/**
 * What a method does with its `**options`, or null when it changes the
 * hash, other than by taking out an entry it then uses.
 */
export function namedRestUse(
  method: RbNode,
  name: string,
): NamedRestUse | null {
  return rememberedFor(namedRestUses, method, name, () =>
    readNamedRest(method, name),
  );
}

function readNamedRest(method: RbNode, name: string): NamedRestUse | null {
  const mentions = mentionsOf(method, name);
  const reads = mentions.map(readAround);
  if (mentions.some((mention, at) => !reads[at] && isChanged(mention))) {
    return null;
  }
  const declared = new Set(
    parametersOf(method).map((param) => field(param, "name")?.text),
  );
  const found = reads.filter((read) => read !== null);
  const names = found.map(({ entry }) => entry);
  return {
    // A caller's `url:` goes to the parameter `url:` when there is one.
    names: new Set(names.filter((one) => !declared.has(one))),
    keepsAll: !found.some(({ takesOut }) => takesOut),
  };
}

function readAround(mention: RbNode): HashRead | null {
  const read = mention.parent === null ? null : hashReadAt(mention.parent);
  return read?.hash?.id === mention.id ? read : null;
}

/**
 * Whether nothing in the method changes the list, as `args.shift` and
 * `args[0] = url` do. It goes by the name alone, so a block's variable of
 * the same name counts too, and then suss leaves the entries unread.
 */
export function keepsItsEntries(method: RbNode, name: string): boolean {
  return rememberedFor(
    keptLists,
    method,
    name,
    () => !mentionsOf(method, name).some(isChanged),
  );
}

function mentionsOf(method: RbNode, name: string): RbNode[] {
  const body = field(method, "body");
  const identifiers = body?.descendantsOfType("identifier") ?? [];
  return identifiers.filter((mention) => mention.text === name);
}

function isChanged(mention: RbNode): boolean {
  const { parent } = mention;
  return parent !== null && (CHANGES[parent.type]?.(parent, mention) ?? false);
}

const isWritten = (parent: RbNode, written: RbNode): boolean =>
  field(parent, "left")?.id === written.id;

const always = (): boolean => true;

const CHANGES: Record<string, (parent: RbNode, list: RbNode) => boolean> = {
  assignment: isWritten,
  operator_assignment: isWritten,
  left_assignment_list: always,
  destructured_left_assignment: always,
  rest_assignment: always,
  exception_variable: always,
  for: (parent, list) => field(parent, "pattern")?.id === list.id,
  binary: (parent, list) =>
    field(parent, "operator")?.text === "<<" && isWritten(parent, list),
  call: (parent, list) => {
    const method = field(parent, "method")?.text ?? "";
    return (
      field(parent, "receiver")?.id === list.id &&
      (COLLECTION_CHANGES.has(method) || method.endsWith("!"))
    );
  },
  element_reference: (parent, list) =>
    field(parent, "object")?.id === list.id && isWrittenElement(parent),
};

const WRITES_ELEMENT: ReadonlySet<string> = new Set([
  "assignment",
  "operator_assignment",
]);

/** `options[:url] = url` and `options[:url] ||= url`. */
function isWrittenElement(element: RbNode): boolean {
  const { parent } = element;
  return (
    parent !== null &&
    (parent.type === "left_assignment_list" ||
      (WRITES_ELEMENT.has(parent.type) && isWritten(parent, element)))
  );
}
