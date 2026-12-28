/**
 * Which files Ruby code loads, when it works their paths out as it runs:
 *
 *     Dir[Rails.root.join("config/routes/*.rb")].each { |file| load file }
 *
 * The answer has every file in the folder. It is null when suss can't read
 * which files those are, which is something else than an empty folder.
 */

import path from "node:path";

import { unreadFunction } from "@suss/extractor";
import {
  type Element,
  Evaluator,
  type Expression,
  type FunctionShape,
  type GivenValues,
  itemsOf,
  literalOf,
  TimesRun,
  type Value,
} from "@suss/values";

import {
  BLOCK_TYPES,
  children,
  field,
  stringLiteralValue,
  symbolValue,
} from "./ast.js";
import {
  evaluationContextOf,
  nodeOfResolutionKey,
} from "./values/evaluator.js";
import {
  type FolderSetting,
  fileRead,
  folderRows,
  TAKES_BLOCK,
} from "./values/folderRows.js";
import {
  itemTakenBy,
  LOOP_SCOPES,
  namesIn,
  UNKNOWN_PART,
} from "./values/loopScopes.js";
import { peelValue, rubyLowering } from "./values/lowering.js";
import { rubyRows } from "./values/rows.js";
import { rubyTruthiness } from "./values/truthiness.js";

import type { Database } from "@suss/datalog";
import type { FactSource } from "@suss/extractor";
import type { RbNode } from "./parser.js";

type FileRun = (
  argument: Value,
  places: { readonly startsIn: string; readonly own: string },
) => string | null;

/** The file a call runs, by the name of the method. */
const RUNS_FILE: ReadonlyMap<string, FileRun> = new Map<string, FileRun>([
  ["load", (argument, { startsIn }) => pathIn(argument, startsIn)],
  [
    "require",
    // Any other text is looked up in the load path, where the gems are.
    (argument, { startsIn }) =>
      /^\.{0,2}\//.test(literalOf(argument) ?? "")
        ? withRubyEnding(pathIn(argument, startsIn))
        : null,
  ],
  [
    "require_relative",
    (argument, { own }) => withRubyEnding(pathIn(argument, path.dirname(own))),
  ],
  ["eval", fileRead],
  ["instance_eval", fileRead],
  ["class_eval", fileRead],
]);

/** The file at a path that code writes relative to a folder, or null for a value that isn't a known path. */
export function pathIn(value: Value, from: string): string | null {
  const written = literalOf(value);
  return written === null || fileRead(value) !== null
    ? null
    : path.resolve(from, written);
}

function withRubyEnding(file: string | null): string | null {
  return file === null || file.endsWith(".rb") ? file : `${file}.rb`;
}

/** Reads values in one file with the calls that list a folder, and works out each time that a place in the file runs. */
export interface LoadReader {
  readonly own: string;
  readonly startsIn: string;
  readonly runsByName: ReadonlyMap<string, string>;
  read(node: RbNode, given: GivenValues<RbNode>): Value;
  readonly times: TimesRun<RbNode>;
  /** What `read` gives, or null when suss throws on it, which lists the file as unread in part. */
  unlessItThrows<T>(read: () => T): T | null;
}

export function loadReaderOf(
  db: Database,
  own: string,
  setting: FolderSetting,
): LoadReader {
  const lowering = rubyLowering({
    context: evaluationContextOf(db),
    rows: [...folderRows(setting), ...rubyRows],
  });
  const evaluator = new Evaluator({
    ...lowering,
    expression: (node) =>
      loadExpression(node, own) ?? lowering.expression(node),
    functionOf: (node) => takingItemApart(node, lowering.functionOf(node)),
  });
  const read: LoadReader["read"] = (node, given) =>
    evaluator.evaluate(
      node,
      given.size === 0 ? {} : { given, givenForOneRun: true },
    );
  return {
    own,
    startsIn: setting.startsIn,
    runsByName: setting.runsByName ?? new Map(),
    read,
    times: new TimesRun(LOOP_SCOPES, read, rubyTruthiness),
    unlessItThrows: (readAll) => {
      try {
        return readAll();
      } catch (error) {
        const at = { file: own, line: 1, name: path.basename(own) };
        setting.noteUnread(unreadFunction({ ...at, missing: "calls" }, error));
        return null;
      }
    },
  };
}

/** What the calls in one file load, for the module ops to ask by key. */
export function loadedFilesOf(
  db: Database,
  reader: LoadReader,
): Pick<Required<FactSource>, "filesRunBy"> {
  const { read, times } = reader;
  return {
    filesRunBy: (key, bound) => {
      const call = nodeOfResolutionKey(key, db);
      const run = call === null ? null : runWrittenAt(call);
      const runs =
        run === null
          ? null
          : (RUNS_FILE.get(run.method) ??
            inFolder(reader.runsByName.get(run.method)));
      if (call === null || run === null || runs === null) {
        return null;
      }

      const files = reader.unlessItThrows(() =>
        times
          .of(call)
          .filter((time) => agrees(time, bound))
          .flatMap((time) => {
            const value = read(run.value, time);
            const values = run.isEach ? itemsOf(value) : [value];
            return values?.map((one) => runs(one, reader)) ?? [null];
          }),
      );
      return { files: files === null ? null : allKnown(files) };
    },
  };
}

function inFolder(folder: string | undefined): FileRun | null {
  return folder === undefined
    ? null
    : (name) => withRubyEnding(pathIn(name, folder));
}

/** A method that may run a file, with the value that says which one. */
interface RunWritten {
  readonly method: string;
  readonly value: RbNode;
  /** Whether the value is a list, and the method runs once with each item. */
  readonly isEach: boolean;
}

/** `load(file)`, or `files.each(&method(:load))`, which passes `load` each item. */
function runWrittenAt(call: RbNode): RunWritten | null {
  const method = field(call, "method")?.text ?? "";
  const receiver = field(call, "receiver");
  const [argument] = children(field(call, "arguments"));
  if (argument === undefined) {
    return null;
  }

  if (receiver === null || receiver.text === "Kernel") {
    return { method, value: argument, isEach: false };
  }

  const passed = method === "each" ? methodPassed(argument) : null;
  return passed === null
    ? null
    : { method: passed, value: receiver, isEach: true };
}

/** The method in `&method(:load)`. */
function methodPassed(argument: RbNode): string | null {
  const [value] = argument.type === "block_argument" ? children(argument) : [];
  if (value === undefined || field(value, "method")?.text !== "method") {
    return null;
  }

  const [name] = children(field(value, "arguments"));
  return name === undefined
    ? null
    : (symbolValue(name) ?? stringLiteralValue(name));
}

/** Whether a time gives each loop variable the value that the reader has it at. */
function agrees(
  given: GivenValues<RbNode>,
  bound: ReadonlyMap<string, string>,
): boolean {
  return [...given].every(([node, value]) => {
    const word = node.type === "identifier" ? bound.get(node.text) : undefined;
    return word === undefined || literalOf(value) === word;
  });
}

/** Each file once, or null when suss couldn't read one of them. */
export function allKnown(
  files: readonly (string | null)[],
): readonly string[] | null {
  return files.includes(null)
    ? null
    : [...new Set(files.flatMap((one) => one ?? []))];
}

/** How an expression reads where code lists a folder, or null when it reads as it does anywhere. */
function loadExpression(node: RbNode, own: string): Expression<RbNode> | null {
  const written = peelValue(node);
  const word = OWN_WORDS.get(written.text)?.(own);
  if (word !== undefined) {
    return { kind: "literal", value: word };
  }

  if (BLOCK_TYPES.has(written.type)) {
    return { kind: "function", node: written };
  }

  if (written.type === "element_reference") {
    return listingWritten(written);
  }
  return written.type === "call" ? withBlock(written) : null;
}

/**
 * `pairs.map { |name, prefix| ... }` gives the two names the parts of one
 * pair. A block whose names suss can't match with their parts isn't read.
 */
function takingItemApart(
  node: RbNode,
  shape: FunctionShape<RbNode> | null,
): FunctionShape<RbNode> | null {
  const item = BLOCK_TYPES.has(node.type)
    ? itemTakenBy(field(node, "parameters"))
    : null;
  if (shape === null || item === null || item.type === "identifier") {
    return shape;
  }

  const names = namesIn(item);
  return names.some(({ path: at }) => at.includes(UNKNOWN_PART))
    ? null
    : {
        ...shape,
        parameters: names.map(({ name, path: at }) => ({
          name: name.text,
          default: null,
          position: 0,
          path: at,
        })),
      };
}

/** The words for the file they are written in. */
const OWN_WORDS: ReadonlyMap<string, (own: string) => string> = new Map([
  ["__dir__", (own: string) => path.dirname(own)],
  ["__FILE__", (own: string) => own],
]);

/** `Dir["*.rb"]` calls a method of `Dir`. */
function listingWritten(node: RbNode): Expression<RbNode> | null {
  const [object, ...patterns] = children(node);
  return object === undefined || !/^(?:::)?Dir$/.test(object.text)
    ? null
    : {
        kind: "call",
        callee: {
          receiver: null,
          name: "[]",
          origin: () => ({ module: "Dir", name: "[]" }),
        },
        args: patterns.map(asArgument),
        constructs: false,
      };
}

/** `files.reject { |file| ... }` with its block as the last argument. */
function withBlock(call: RbNode): Expression<RbNode> | null {
  const receiver = field(call, "receiver");
  const name = field(call, "method")?.text ?? "";
  const block = field(call, "block");
  return receiver === null || block === null || !TAKES_BLOCK.has(name)
    ? null
    : {
        kind: "call",
        callee: { receiver, name, origin: () => null },
        args: [...children(field(call, "arguments")), block].map(asArgument),
        constructs: false,
      };
}

function asArgument(node: RbNode): Element<RbNode> {
  return { kind: "value", node };
}
