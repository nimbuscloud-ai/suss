/**
 * A mount call in a loop over the files of a folder, taken file by file:
 *
 *     for (const file of fs.readdirSync(routes)) {
 *       const { default: router } = await import(path.join(routes, file));
 *       app.use(`/${path.parse(file).name}`, router);
 *     }
 *
 * is one mount per file, each with that file's router and with the prefix
 * its name gives. The loop over a list that is written out is read beside
 * this, and both give the mount scan the same readers.
 */

import { Node } from "ts-morph";

import { literalOf } from "@suss/values";

import { sourceFileFor } from "../bootstrap/sourceFileLookup.js";
import {
  type FolderLoads,
  folderLoadsIn,
  projectFileOf,
} from "../facts/folderLoads.js";
import { exportedValueOf } from "../moduleExports.js";
import {
  type FolderEvaluator,
  folderEvaluatorFor,
  setTo,
} from "../values/folderEvaluator.js";
import { moduleOf } from "../values/folderRows.js";
import { peelValue } from "../walk/unwrap.js";
import { stringReadOf } from "./resolveValue.js";

import type { GivenValues } from "@suss/values";
import type { CallExpression } from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { ArgumentReader } from "./mountLoop.js";

/** What a loaded file exports under a name, or all it exports when the name is null. */
interface ExportRead {
  specifier: string;
  name: string | null;
}

/** One time through the loop, and what reads a value then. */
interface OneTime {
  given: GivenValues<Node>;
  evaluator: FolderEvaluator;
  /** What `exportsRead` found this time, by expression. */
  exports: Map<Node, readonly ExportRead[]>;
}

/**
 * One reader for each time a mount runs, or null when none of what it is
 * given comes from a file that a loop loads.
 */
export function folderReadersOf(
  call: CallExpression,
  parts: readonly Node[],
  resolution: ResolutionStore,
): ArgumentReader[] | null {
  const loads = folderLoadsIn(call.getSourceFile());
  if (loads === null) {
    return null;
  }

  const times = timesOf(call, loads, resolution);
  const mountsAFile = times.some((time) =>
    [...call.getArguments(), ...parts].some(
      (part) => exportsRead(part, time).length > 0,
    ),
  );
  return mountsAFile ? times.map((time) => readerFor(time, resolution)) : null;
}

function timesOf(
  call: CallExpression,
  loads: FolderLoads,
  resolution: ResolutionStore,
): OneTime[] {
  const evaluator = folderEvaluatorFor(
    call.getSourceFile(),
    loads.namedAs,
    resolution,
  );
  return loads.times
    .of(call)
    .map((given) => ({ given, evaluator, exports: new Map() }));
}

function readerFor(time: OneTime, resolution: ResolutionStore): ArgumentReader {
  const mounted = (argument: Node): Node =>
    exportedValue(argument, time, resolution) ?? argument;
  return {
    text: (argument) => {
      const text = literalOf(time.evaluator.valueOf(argument, time.given));
      return text === null
        ? stringReadOf(mounted(argument), resolution)
        : { text, defaulted: false };
    },
    value: mounted,
  };
}

/** What the file behind an argument exports for it, or null when no loop loads one. */
function exportedValue(
  argument: Node,
  time: OneTime,
  resolution: ResolutionStore,
): Node | null {
  for (const { specifier, name } of exportsRead(argument, time)) {
    const from = argument.getSourceFile();
    const path = projectFileOf(specifier, from);
    const file =
      path === null ? undefined : sourceFileFor(from.getProject(), path);
    const exported =
      file === undefined
        ? null
        : exportedValueOf(file, name ?? "default", resolution);
    if (exported !== null) {
      return exported;
    }
  }
  return null;
}

/** The exports an expression may be, the one to try first in front: `loaded.default ?? loaded` is either. */
function exportsRead(node: Node, time: OneTime): readonly ExportRead[] {
  const value = Node.isExpression(node) ? peelValue(node) : node;
  const known = time.exports.get(value);
  if (known !== undefined) {
    return known;
  }

  // A name may lead back to itself, as in `var router = loaded ?? router`.
  time.exports.set(value, []);
  const exports = exportsBehind(value, time);
  time.exports.set(value, exports);
  return exports;
}

function exportsBehind(value: Node, time: OneTime): readonly ExportRead[] {
  const module = moduleOf(time.evaluator.valueOf(value, time.given));
  if (module !== null) {
    return [{ specifier: module.specifier, name: null }];
  }

  if (Node.isPropertyAccessExpression(value)) {
    return membersRead(value.getExpression(), value.getName(), time);
  }

  if (Node.isBinaryExpression(value)) {
    return ["||", "??"].includes(value.getOperatorToken().getText())
      ? [
          ...exportsRead(value.getLeft(), time),
          ...exportsRead(value.getRight(), time),
        ]
      : [];
  }

  const set = setTo(value);
  if (set === null) {
    return [];
  }
  return set.part === undefined
    ? exportsRead(set.value, time)
    : membersRead(set.value, set.part, time);
}

function membersRead(
  object: Node,
  name: string | null,
  time: OneTime,
): ExportRead[] {
  return name === null
    ? []
    : exportsRead(object, time)
        .filter((one) => one.name === null)
        .map(({ specifier }) => ({ specifier, name }));
}
