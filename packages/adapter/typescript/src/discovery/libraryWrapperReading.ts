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

import { type CallExpression, Node } from "ts-morph";

import { libraryOutcomes } from "@suss/extractor";
import {
  fieldValueOf,
  force,
  isUndefined,
  writtenLiteralOf,
} from "@suss/values";

import { createVersionReader, runsOneOf } from "../declaredVersion.js";
import { isModuleItself } from "../facts/moduleLoads.js";
import { boundValue, passedFor } from "./boundExpression.js";
import {
  couldNameAValue,
  functionValueOf,
  libraryConstantOf,
  objectLiteralOf,
  propertyOf,
  writtenNodeOf,
} from "./resolveValue.js";
import { oneLineOf, toFunctionRoot } from "./shared.js";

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

/** The listing of a pack whose framework has no names of its own for statuses. */
export function listingOf(
  wrappers: readonly LibraryWrapper[] = [],
): LibraryListing {
  return { wrappers, constants: { modules: [], values: {} } };
}

/** A wrapper the pack lists, where the code applies it. */
export interface KnownWrapper {
  module: string;
  name: string;
  /** What a summary calls it: its name, or `passport.authenticate` for one the code writes that way. */
  calledAs: string;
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
  // A class or a builder is called by its export, `ParseFilePipeBuilder`.
  const isOneCall =
    Node.isCallExpression(node) &&
    first.method === undefined &&
    isDotted(applied);
  const calledAs =
    name === WHOLE_MODULE || name === ANY || isOneCall
      ? oneLineOf(applied)
      : name;
  return { module, name, calledAs, entries, reading, outcomes };
}

/** Whether it's written as names with dots between them, `passport.authenticate`. */
function isDotted(node: Node): boolean {
  return (
    Node.isPropertyAccessExpression(node) &&
    (Node.isIdentifier(node.getExpression()) || isDotted(node.getExpression()))
  );
}

const versionReaders = new WeakMap<ResolutionStore, VersionReader>();

/** One reader for a run, since a run has one store. */
function versionReaderOf(
  node: Node,
  resolution: ResolutionStore,
): VersionReader {
  const reader =
    versionReaders.get(resolution) ?? createVersionReader(node.getProject());
  versionReaders.set(resolution, reader);
  return reader;
}

/** The entries for an export, or for the method that ends a chain of calls that starts from one. */
function entriesFor(
  applied: Node,
  wrappers: readonly LibraryWrapper[],
  resolution: ResolutionStore,
): readonly LibraryWrapper[] {
  const exported = importedEntries(
    applied,
    wrappers.filter((entry) => entry.method === undefined),
    resolution,
  );
  if (exported.length > 0 || !Node.isPropertyAccessExpression(applied)) {
    return exported;
  }
  const method = applied.getName();
  const built = wrappers.filter(
    (entry) => entry.method === method || entry.method === ANY,
  );
  return built.length === 0
    ? []
    : startOfChain(applied.getExpression(), built, resolution, new Set());
}

/** How a pack says that an entry is for every export of a module, or for every method of what a call gives. */
const ANY = "*";

/** The entries for what a chain starts from: `multer` in `multer(options).single("photo")`, also through a variable. `passed` ends the walk when a variable is made from itself. */
function startOfChain(
  written: Node,
  entries: readonly LibraryWrapper[],
  resolution: ResolutionStore,
  passed: Set<Node>,
): readonly LibraryWrapper[] {
  if (passed.has(written)) {
    return [];
  }
  passed.add(written);
  const node = couldNameAValue(written)
    ? (writtenNodeOf(written, resolution) ?? written)
    : written;
  if (!Node.isNewExpression(node) && !Node.isCallExpression(node)) {
    return [];
  }

  const callee = node.getExpression();
  const found = importedEntries(callee, entries, resolution);
  return found.length > 0 || !Node.isPropertyAccessExpression(callee)
    ? found
    : startOfChain(callee.getExpression(), entries, resolution, passed);
}

/** The entries for the export this is an import of, or is a member of for a module listed whole: `Sentry.Handlers.errorHandler`. */
function importedEntries(
  exported: Node,
  entries: readonly LibraryWrapper[],
  resolution: ResolutionStore,
): readonly LibraryWrapper[] {
  const found = entriesImported(exported, entries, resolution);
  if (found.length > 0 || !Node.isPropertyAccessExpression(exported)) {
    return found;
  }
  const memberOf = exported.getExpression();
  return isDotted(memberOf)
    ? entriesImported(
        memberOf,
        entries.filter(({ name }) => name === ANY),
        resolution,
      )
    : [];
}

function entriesImported(
  exported: Node,
  entries: readonly LibraryWrapper[],
  resolution: ResolutionStore,
): readonly LibraryWrapper[] {
  const modules = [...new Set(entries.map((entry) => entry.module))];
  // Most middleware comes from none of them, which takes one question.
  if (
    modules.length === 0 ||
    resolution.importedAsOf(exported, modules).length === 0
  ) {
    return [];
  }
  const byModule = new Map(
    modules.map((module) => [
      module,
      new Set(
        resolution
          .importedAsOf(exported, [module])
          .map((name) => (isModuleItself(name) ? WHOLE_MODULE : name)),
      ),
    ]),
  );
  return entries.filter(({ module, name }) => {
    const names = byModule.get(module) ?? new Set();
    return name === ANY ? names.size > 0 : names.has(name);
  });
}

/** What a pack calls the module itself, whether the code imports it as a default, a namespace or with `require`. */
const WHOLE_MODULE = "default";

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

  if (OBJECT_OR_LIST.has(force(value).kind)) {
    return { is: "passed", text };
  }
  return node !== null && functionValueOf(node, resolution) !== null
    ? { is: "passed", text, isFunction: true }
    : { is: "unread", text };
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
