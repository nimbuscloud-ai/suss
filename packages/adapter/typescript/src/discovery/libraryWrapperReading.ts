/**
 * What a library's own guard, pipe or middleware sends where the code
 * applies it.
 *
 * A pack lists `ParseIntPipe` with the status it sends and the options
 * that change it. This finds the export behind `new ParseIntPipe({
 * errorHttpStatusCode: 422 })`, reads what the code passes for each of
 * those options, and looks up which version of the library the project
 * declares.
 */

import { type CallExpression, type NewExpression, Node } from "ts-morph";

import { libraryOutcomes } from "@suss/extractor";
import {
  fieldValueOf,
  force,
  isUndefined,
  writtenLiteralOf,
} from "@suss/values";

import { createVersionReader, runsOneOf } from "../declaredVersion.js";
import { boundValue, passedFor } from "./boundExpression.js";
import {
  couldNameAValue,
  functionValueOf,
  libraryConstantOf,
  objectLiteralOf,
  propertyOf,
  writtenNodeOf,
} from "./resolveValue.js";
import { toFunctionRoot } from "./shared.js";

import type { LibraryOutcomes } from "@suss/behavioral-ir";
import type {
  ArgumentPlace,
  LibraryStatusConstants,
  LibraryWrapper,
  LibraryWrapperReading,
  PassedValue,
} from "@suss/extractor";
import type { Value } from "@suss/values";
import type { VersionReader } from "../declaredVersion.js";
import type { ResolutionStore } from "../facts/store.js";
import type { BoundExpression } from "./boundExpression.js";

/** What a pack says about the wrappers that come with its libraries. */
export interface LibraryListing {
  wrappers: readonly LibraryWrapper[];
  /** What a library calls its statuses, `HttpStatus.CONFLICT`. */
  constants: LibraryStatusConstants;
}

/** A wrapper the pack lists, where the code applies it. */
export interface KnownWrapper {
  module: string;
  name: string;
  /** Every entry the pack has for it, one for each range of versions. */
  entries: readonly LibraryWrapper[];
  reading: LibraryWrapperReading;
  /** What it sends here. Null when the project declares a version the pack doesn't list. */
  outcomes: LibraryOutcomes | null;
}

/** The listed wrapper this is or makes, or null for anything else. */
export function knownWrapperOf(
  { node, calls }: BoundExpression,
  { wrappers, constants }: LibraryListing,
  resolution: ResolutionStore,
): KnownWrapper | null {
  const made =
    Node.isNewExpression(node) || Node.isCallExpression(node) ? node : null;
  const applied = made?.getExpression() ?? node;
  const entries = entriesFor(applied, wrappers, resolution);
  const [first] = entries;
  if (first === undefined) {
    return null;
  }

  const args = made?.getArguments() ?? [];
  const versionOf = versionReaderOf(node, resolution);
  const from = node.getSourceFile().getDirectoryPath();
  const reading: LibraryWrapperReading = {
    runs: ({ library, versions }) =>
      runsOneOf(versionOf(from, library), versions),
    argument: (place) =>
      passedAt({ args, calls }, place, constants, resolution),
  };
  const { module, name } = first;
  const outcomes = libraryOutcomes(entries, reading);
  return { module, name, entries, reading, outcomes };
}

const versionReaders = new WeakMap<ResolutionStore, VersionReader>();

/** One reader for a run, since a run has one store. */
function versionReaderOf(
  node: Node,
  resolution: ResolutionStore,
): VersionReader {
  const reader =
    versionReaders.get(resolution) ??
    createVersionReader(node.getProject().getFileSystem());
  versionReaders.set(resolution, reader);
  return reader;
}

/** The entries for an export, or for the method that ends a builder's chain. */
function entriesFor(
  applied: Node,
  wrappers: readonly LibraryWrapper[],
  resolution: ResolutionStore,
): readonly LibraryWrapper[] {
  const built = builtBy(applied, wrappers, resolution);
  const exported = built?.builder ?? applied;
  const byModule = new Map<string, readonly string[]>();
  return wrappers.filter((entry) => {
    if (entry.method !== built?.method) {
      return false;
    }
    const importedAs =
      byModule.get(entry.module) ??
      resolution.importedAsOf(exported, [entry.module]);
    byModule.set(entry.module, importedAs);
    return importedAs.includes(entry.name);
  });
}

/** The builder's class and the method, for one of the methods the pack lists: `Builder` and `build` in `new Builder().add(...).build`. */
function builtBy(
  applied: Node,
  wrappers: readonly LibraryWrapper[],
  resolution: ResolutionStore,
): { builder: Node; method: string } | null {
  if (!Node.isPropertyAccessExpression(applied)) {
    return null;
  }
  const method = applied.getName();
  const builder = wrappers.some((entry) => entry.method === method)
    ? startOfChain(applied.getExpression(), resolution, new Set())
    : null;
  return builder === null ? null : { builder: builder.getExpression(), method };
}

/** `new Builder()` in `new Builder().add(...).limit(...)`, also through a variable. `passed` ends the walk when a variable is made from itself. */
function startOfChain(
  written: Node,
  resolution: ResolutionStore,
  passed: Set<Node>,
): NewExpression | null {
  if (passed.has(written)) {
    return null;
  }
  passed.add(written);
  const node = couldNameAValue(written)
    ? (writtenNodeOf(written, resolution) ?? written)
    : written;
  if (Node.isNewExpression(node)) {
    return node;
  }

  const callee = Node.isCallExpression(node) ? node.getExpression() : node;
  return callee !== node && Node.isPropertyAccessExpression(callee)
    ? startOfChain(callee.getExpression(), resolution, passed)
    : null;
}

const ABSENT: PassedValue = { is: "absent" };

interface CallArguments {
  args: readonly Node[];
  /** The calls that give the parameters in them their values. */
  calls: readonly CallExpression[];
}

/** A value the code passes, with where it's written when suss can point at it. */
interface Passed {
  value: Value;
  node: Node | null;
  text: string;
}

/** What the code passes at one place, or in one option of the object there. */
function passedAt(
  { args, calls }: CallArguments,
  { at, property = [] }: ArgumentPlace,
  constants: LibraryStatusConstants,
  resolution: ResolutionStore,
): PassedValue {
  const spread = args.slice(0, at + 1).find(Node.isSpreadElement);
  if (spread !== undefined) {
    return { is: "unread", text: spread.getText() };
  }

  const written = args[at];
  const argument =
    written === undefined
      ? null
      : passedFor({ node: written, calls }, resolution);
  if (argument === null) {
    return ABSENT;
  }

  let passed: Passed = {
    value: boundValue(argument, resolution),
    node: argument.node,
    text: shortTextOf(argument.node, property[0] ?? `argument ${at + 1}`),
  };
  for (const key of property) {
    const field = fieldValueOf(passed.value, key);
    if (field.kind === "absent") {
      return ABSENT;
    }

    if (field.kind === "unread" || field.orAbsent) {
      return { is: "unread", text: passed.text };
    }
    const object =
      passed.node === null ? null : objectLiteralOf(passed.node, resolution);
    const node = object === null ? null : propertyOf(object, key, resolution);
    const text = node === null ? passed.text : shortTextOf(node, key);
    passed = { value: field.value, node, text };
  }
  return settled(passed, constants, resolution);
}

/**
 * A value that is there. One suss can't settle may be undefined when the
 * code runs, unless it's a function, an object or a list.
 */
function settled(
  { value, node, text }: Passed,
  constants: LibraryStatusConstants,
  resolution: ResolutionStore,
): PassedValue {
  if (isUndefined(value)) {
    return ABSENT;
  }

  const literal = writtenLiteralOf(value);
  if (literal !== undefined) {
    return { is: "constant", value: literal };
  }

  const status =
    node === null ? null : libraryConstantOf(node, constants, resolution);
  if (status !== null) {
    return { is: "constant", value: status };
  }

  const surelyThere =
    OBJECT_OR_LIST.has(force(value).kind) ||
    (node !== null && functionValueOf(node, resolution) !== null);
  return { is: surelyThere ? "passed" : "unread", text };
}

const OBJECT_OR_LIST: ReadonlySet<Value["kind"]> = new Set([
  "record",
  "sequence",
  "unbounded",
]);

/** The source of a value, or what it's passed as for a function, an object or anything longer than a line. */
function shortTextOf(node: Node, passedAs: string): string {
  const text = node.getText();
  return Node.isObjectLiteralExpression(node) ||
    toFunctionRoot(node) !== null ||
    text.includes("\n")
    ? passedAs
    : text;
}
