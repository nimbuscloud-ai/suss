/**
 * What a framework's config file serves beside the routes: the rules in
 * each object it may export, and the paths that the library functions
 * around that object add. A function suss doesn't know may add more, so
 * it gets an entry with its name.
 */

import { factValueOps } from "@suss/recognize/ops";

import { valueWrittenAt } from "./discovery/resolveValue.js";
import { isFunctionRoot } from "./discovery/shared.js";
import { isNotYetPlaceholder } from "./facts/assignments.js";
import { nodeId } from "./facts/extract.js";
import { nodeOfValue, noteValueNode } from "./resolve/callOps.js";
import { factSourceFor } from "./resolve/factSource.js";
import {
  chainFrom,
  type OpenedFile,
  type WrapperUse,
} from "./servedConfigChain.js";
import {
  anyPathEntry,
  type EntryPlace,
  inFile,
  patternEntry,
  requestsOf,
  type Syntax,
} from "./servedPatterns.js";
import { type Rule, rulesIn } from "./servedRules.js";
import { pickedValues } from "./walk/pickedValues.js";
import { returnedValues } from "./walk/returnedValues.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type {
  CallOps,
  ConfigWrapperOption,
  ConfigWrapperPath,
  ServedConfig,
  ValueOps,
} from "@suss/extractor";
import type { Node } from "ts-morph";
import type { ResolutionStore } from "./facts/store.js";

/**
 * The rules the config file's exported object sends requests elsewhere
 * with, any key that moves every route, and what the functions around
 * the object add. A config suss cannot read may do any of these, so it
 * covers every path.
 */
export function configEntries(
  declared: ServedConfig,
  file: string,
  opened: OpenedFile | null,
  syntax: Syntax,
): ServedBesideEntry[] {
  if (opened === null) {
    return [anyPathEntry("config", inFile(file, CONFIG_OBJECT))];
  }
  const { store } = opened;
  const { chain, complete } = chainFrom(declared, opened);
  const read: KeyReader = (name, value) =>
    keyEntries(declared, name, value, file, syntax, store);
  return distinct([
    ...(complete ? [] : [anyPathEntry("config", inFile(file, CONFIG_OBJECT))]),
    ...[...chain.objects].flatMap((one) =>
      objectEntries(declared, valueOpsOf(one, store), read),
    ),
    ...chain.keys.flatMap(({ name, value }) =>
      name === null
        ? [anyPathEntry("config", inFile(file, OTHER_KEY))]
        : read(name, noteValueNode(valueOpsOf(value, store), value)),
    ),
    ...[...chain.wrappers].flatMap(([call, use]) =>
      entriesAddedBy(use, call, syntax),
    ),
    ...[...chain.unknown].map(([name, at]) => wrapperEntry(name, at)),
  ]);
}

const CONFIG_OBJECT = "the object the config file exports";
const OTHER_KEY = "a key the config spreads or computes";

/** What a key of the config says the app serves. */
type KeyReader = (name: string, value: ValueOps) => ServedBesideEntry[];

function keyEntries(
  declared: ServedConfig,
  name: string,
  value: ValueOps,
  file: string,
  syntax: Syntax,
  store: ResolutionStore,
): ServedBesideEntry[] {
  if (declared.unread.includes(name)) {
    return [anyPathEntry("config", inFile(file, name))];
  }
  const rule = declared.rules.find(({ key }) => key === name);
  return rule === undefined
    ? []
    : ruleEntries(value, rule.by, file, syntax, store);
}

/** What the keys written in one config object say it serves. */
function objectEntries(
  declared: ServedConfig,
  config: ValueOps,
  read: KeyReader,
): ServedBesideEntry[] {
  const names = [...declared.unread, ...declared.rules.map(({ key }) => key)];
  return names.flatMap((name) => {
    const value = config.property(name);
    return value === null ? [] : read(name, value);
  });
}

/** Whether an object is written with a spread or a computed key suss can't read, so a key that isn't there may be. */
function mayHaveOtherKeys(object: ValueOps): boolean {
  return (
    object.entries("nothing").some((entry) => entry.key === null) ||
    object.spreadsUnread?.() !== false
  );
}

/** Every rule in the lists the function returns, and one entry for all it returns that suss can't read. */
function ruleEntries(
  rules: ValueOps,
  by: "rewrite" | "redirect",
  file: string,
  syntax: Syntax,
  store: ResolutionStore,
): ServedBesideEntry[] {
  const returned = returnedBy(rules, store);
  const found = rulesIn(
    returned.filter((one) => one !== null),
    store,
    syntax,
  );
  const entries = found.rules.map((rule) => ruleEntry(rule, by, syntax));
  return found.complete && !returned.includes(null)
    ? entries
    : [...entries, anyPathEntry(by, inFile(file, `the rules ${by}s returns`))];
}

const ASKS_MORE = "it asks for more than the path, such as a host or a header";

function ruleEntry(
  rule: Rule,
  by: "rewrite" | "redirect",
  syntax: Syntax,
): ServedBesideEntry {
  const requests = rule.path === null ? null : requestsOf(rule.path, syntax);
  const unread = whyUnread(rule, requests !== null);
  return {
    by,
    ...requests,
    ...placeOf(rule.at, rule.written),
    ...(rule.asksMore ? { mayNotServe: ASKS_MORE } : {}),
    ...(unread === null ? {} : { unreadPath: { why: unread } }),
  };
}

function whyUnread({ partUnread }: Rule, isRead: boolean): string | null {
  if (!isRead) {
    return "suss couldn't read its path";
  }
  return partUnread ? "suss couldn't read all of its path" : null;
}

/** What the function a value comes to returns, with null for whatever isn't in the source. */
function returnedBy(value: ValueOps, store: ResolutionStore): (Node | null)[] {
  const returned = value.function?.()?.returns?.() ?? [];
  if (returned.length > 0) {
    return returned.map(nodeOfValue);
  }
  // The ops have one function or none, so this follows the ones in
  // `dev ? devRules : undefined`, and any a condition assigns.
  const written = nodeOfValue(value);
  return written === null ? [null] : returnedFrom(written, store, new Set());
}

function returnedFrom(
  value: Node,
  store: ResolutionStore,
  asked: Set<Node>,
): (Node | null)[] {
  if (asked.has(value)) {
    return [];
  }
  asked.add(value);
  const ends = store.sourcesOf([value]).get(value) ?? [];
  return ends.flatMap(({ node, leaf }) => {
    const written = node === null ? null : valueWrittenAt(node, leaf.path);
    if (written === null) {
      return [null];
    }
    if (isNotYetPlaceholder(written)) {
      return [];
    }
    if (isFunctionRoot(written)) {
      const returned = returnedValues(written);
      return returned.length === 0 ? [null] : returned;
    }
    const next = pickedValues(written) ?? (written === node ? [] : [written]);
    return next.length === 0
      ? [null]
      : next.flatMap((one) => returnedFrom(one, store, asked));
  });
}

/** What a known wrapper serves, or that it may serve anything where suss can't read one of its options. */
function entriesAddedBy(
  { declared, options, name }: WrapperUse,
  at: Node,
  syntax: Syntax,
): ServedBesideEntry[] {
  const paths = declared.flatMap((one) => one.serves ?? []);
  return paths.flatMap((pieces) => {
    const path = pathFrom(pieces, options);
    if (path === "none") {
      return [];
    }
    return [
      path === "unread"
        ? wrapperEntry(name, at)
        : patternEntry("rewrite", path.text, placeOf(at, path.text), syntax),
    ];
  });
}

function placeOf(at: Node, written: string): EntryPlace {
  return {
    file: at.getSourceFile().getFilePath(),
    line: at.getStartLineNumber(),
    written,
  };
}

/** What an option comes to: text, nothing where the caller leaves it out or gives it no text, or a value suss can't read. */
type Read = { readonly text: string } | "none" | "unread";

function pathFrom(pieces: ConfigWrapperPath, options: CallOps | null): Read {
  let path = "";
  for (const piece of pieces) {
    const read =
      typeof piece === "string" ? { text: piece } : optionRead(piece, options);
    if (typeof read === "string") {
      return read;
    }
    path += read.text;
  }
  return { text: path };
}

function optionRead(
  { argument, option, whenUnset, before = "" }: ConfigWrapperOption,
  options: CallOps | null,
): Read {
  const unset: Read = whenUnset === undefined ? "none" : { text: whenUnset };
  const passed = options?.valueAt(argument) ?? null;
  if (passed === null || passed.nothing?.() === true) {
    return unset;
  }
  const object = passed.object?.() ?? null;
  if (object === null) {
    return "unread";
  }
  const value = object.property(option);
  if (value === null) {
    return mayHaveOtherKeys(object) ? "unread" : unset;
  }
  if (value.nothing?.() === true) {
    return unset;
  }
  const settled = value.evaluated?.() ?? null;
  if (typeof settled === "string") {
    return { text: `${before}${settled}` };
  }
  // `true` where a path goes has the library make one up as the app is
  // built, and no call in the source can be written to that one.
  return settled === null ? "unread" : "none";
}

function wrapperEntry(name: string, at: Node): ServedBesideEntry {
  return { by: "wrapper", ...placeOf(at, name) };
}

function valueOpsOf(node: Node, store: ResolutionStore): ValueOps {
  return factValueOps(
    nodeId(node),
    factSourceFor(store, (value, module) =>
      store.originatesFrom(value, module),
    ),
  );
}

function distinct(entries: readonly ServedBesideEntry[]): ServedBesideEntry[] {
  return [
    ...new Map(entries.map((one) => [JSON.stringify(one), one])).values(),
  ];
}
