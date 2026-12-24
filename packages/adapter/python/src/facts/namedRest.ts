/** Which keyword arguments a function reads out of its `**options`. */

import {
  children,
  field,
  fields,
  parameterIdentifier,
  splatPatternOf,
  stringLiteralValue,
} from "../ast.js";
import { RECEIVER_WRITES } from "./languageWords.js";

import type { PyNode } from "../parser.js";

/** A read of one entry under a name the source writes out. */
export interface NamedEntryRead {
  /** The name the dictionary is read off. */
  readonly dictionary: PyNode;
  readonly name: string;
  /** What the read comes to when the caller leaves the argument out. */
  readonly fallback: PyNode | null;
  /** `options.pop("url")` takes the entry out, so `**options` no longer passes it on. */
  readonly takesOut: boolean;
}

export interface NamedRestUse {
  readonly names: ReadonlySet<string>;
  /** Whether the dictionary still has every argument it arrived with. */
  readonly keepsAll: boolean;
}

/** The name of a function's `**options`, or null when it has none. */
export function namedRestName(fn: PyNode): string | null {
  const patterns = children(field(fn, "parameters")).map(splatPatternOf);
  const rest = patterns.find((one) => one?.type === "dictionary_splat_pattern");
  return rest == null ? null : (parameterIdentifier(rest)?.text ?? null);
}

/** What `options["url"]`, `options.get("url")` or `options.pop("url")` reads, or null for any other expression. */
export function namedEntryRead(node: PyNode): NamedEntryRead | null {
  return READS[node.type]?.(node) ?? null;
}

const READS: Record<string, (node: PyNode) => NamedEntryRead | null> = {
  subscript: subscriptRead,
  call: methodRead,
};

function subscriptRead(subscript: PyNode): NamedEntryRead | null {
  const [key, ...more] = fields(subscript, "subscript");
  return more.length > 0 || isWritten(subscript)
    ? null
    : entryRead(field(subscript, "value"), key);
}

/** The methods that read one entry, and whether the entry stays. */
const ENTRY_METHODS: Record<string, { readonly takesOut: boolean }> = {
  get: { takesOut: false },
  pop: { takesOut: true },
};

function methodRead(call: PyNode): NamedEntryRead | null {
  const callee = field(call, "function");
  if (callee?.type !== "attribute") {
    return null;
  }
  const method = ENTRY_METHODS[field(callee, "attribute")?.text ?? ""];
  const [key, fallback = null] = children(field(call, "arguments"));
  const read = entryRead(field(callee, "object"), key);
  return method === undefined || read === null
    ? null
    : { ...read, ...method, fallback };
}

/** A caller can only write a keyword that is a name. */
const KEYWORD = /^[A-Za-z_]\w*$/;

function entryRead(
  dictionary: PyNode | null,
  key: PyNode | undefined,
): NamedEntryRead | null {
  const name = key === undefined ? null : stringLiteralValue(key);
  return dictionary?.type === "identifier" &&
    name !== null &&
    KEYWORD.test(name)
    ? { dictionary, name, fallback: null, takesOut: false }
    : null;
}

/**
 * What a function does with its `**options`, from every mention of the
 * name. Null when one of them changes the dictionary, other than by
 * taking out an entry it then uses.
 */
export function namedRestUse(mentions: readonly PyNode[]): NamedRestUse | null {
  const reads = mentions.map(readAround);
  if (mentions.some((mention, at) => !reads[at] && isChanged(mention))) {
    return null;
  }
  const found = reads.filter((read) => read !== null);
  return {
    names: new Set(found.map(({ name }) => name)),
    keepsAll: !found.some(({ takesOut }) => takesOut),
  };
}

function readAround(mention: PyNode): NamedEntryRead | null {
  const { parent } = mention;
  const read = parent?.type === "attribute" ? parent.parent : parent;
  const found = read == null ? null : namedEntryRead(read);
  return found?.dictionary.id === mention.id ? found : null;
}

function isChanged(mention: PyNode): boolean {
  const { parent } = mention;
  if (parent?.type === "attribute") {
    return RECEIVER_WRITES.has(field(parent, "attribute")?.text ?? "");
  }
  return isWritten(parent?.type === "subscript" ? parent : mention);
}

const isLeftSide = (writer: PyNode, target: PyNode): boolean =>
  field(writer, "left")?.id === target.id;

const always = (): boolean => true;

const WRITERS: Record<string, (writer: PyNode, target: PyNode) => boolean> = {
  assignment: isLeftSide,
  augmented_assignment: isLeftSide,
  delete_statement: always,
  pattern_list: always,
  tuple_pattern: always,
  list_pattern: always,
};

function isWritten(target: PyNode): boolean {
  const { parent } = target;
  const around = parent?.type === "expression_list" ? parent.parent : parent;
  return around != null && (WRITERS[around.type]?.(around, target) ?? false);
}
