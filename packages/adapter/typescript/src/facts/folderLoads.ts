/**
 * The files a loop loads, for an app that lists a folder and loads whatever
 * is in it. No text says which files those are:
 *
 *     for (const file of fs.readdirSync(routes)) {
 *       require(path.join(routes, file))(app);
 *     }
 *
 * This lists the folder and says that the `require` loads each of its files.
 * The facts then have one import for every file, and the rules go on from
 * there as they do for one that is written out. A load is left unread when
 * any time through the loop is. A file without such a load costs one look
 * at its text.
 */

import { fileURLToPath } from "node:url";

import { Node, ts } from "ts-morph";

import { TimesRun } from "@suss/values";

import { sourceFileFor } from "../bootstrap/sourceFileLookup.js";
import { recordReads, withReadsNoted } from "../depTracking.js";
import { createPerFileCache } from "../perFileCache.js";
import { createProgramMemo } from "../programMemo.js";
import {
  declaredInSight,
  folderEvaluatorFor,
  loadsByValue,
  unlessItThrows,
} from "../values/folderEvaluator.js";
import { moduleOf } from "../values/folderRows.js";
import { loopScopesOf } from "../values/loopScopes.js";
import { javascriptTruthiness } from "../values/truthiness.js";
import { forEachDescendantWhere } from "../walk/rawDescent.js";
import { peelValue } from "../walk/unwrap.js";
import { compilerResolvedPathOf } from "./moduleLoads.js";

import type { GivenValues, Value } from "@suss/values";
import type { SourceFile } from "ts-morph";
import type { Reads } from "../reads.js";
import type { NamedAs } from "../values/folderEvaluator.js";
import type { RuntimeLoad } from "./commonJs.js";

/** A project file that an expression or a name may be, once it's loaded. */
export interface FileLoaded {
  readonly file: string;
  readonly gives: RuntimeLoad["gives"];
}

export interface FolderLoads {
  /** What each load, and each name a loop gives a loaded module, may be. */
  readonly byNode: ReadonlyMap<Node, readonly FileLoaded[]>;
  readonly namedAs: NamedAs;
  readonly times: TimesRun<Node>;
}

const COMPUTED_LOAD =
  /\b(?:require|import)\s*\(\s*(?!["'][^"'\n]*["']\s*[,)])|\bcreateRequire\b|\bimport\.meta\.glob\b|\brequire\.context\b/;

const GIVES_MODULES = /\bimport\.meta\.glob\b|\brequire\.context\b/;

const loadsByFile = createProgramMemo<
  SourceFile,
  { value: FolderLoads | null; reads: Reads }
>();

const mayLoadByFile = createPerFileCache<boolean>();

function mayLoadInALoop(sourceFile: SourceFile): boolean {
  const known = mayLoadByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const may =
    !sourceFile.isDeclarationFile() &&
    COMPUTED_LOAD.test(sourceFile.getFullText());
  mayLoadByFile.set(sourceFile, may);
  return may;
}

/** What a file loads in its loops, or null when there is nothing like that in it. */
export function folderLoadsIn(sourceFile: SourceFile): FolderLoads | null {
  if (!mayLoadInALoop(sourceFile)) {
    return null;
  }

  const project = sourceFile.getProject();
  const known = loadsByFile.get(project, sourceFile);
  if (known !== undefined) {
    recordReads(known.reads);
    return known.value;
  }

  const kept = withReadsNoted(() =>
    unlessItThrows(sourceFile, null, () => loadsRead(sourceFile)),
  );
  loadsByFile.set(project, sourceFile, kept);
  return kept.value;
}

/** The files a loop may give an expression or a name, or null when no loop does. */
export function folderFilesBehind(node: Node): readonly FileLoaded[] | null {
  const value = Node.isExpression(node) ? peelValue(node) : node;
  return folderLoadsIn(value.getSourceFile())?.byNode.get(value) ?? null;
}

/** The same for an expression that may also be a name for what a loop loads. */
export function folderFilesNamed(node: Node): readonly FileLoaded[] | null {
  if (folderLoadsIn(node.getSourceFile()) === null) {
    return null;
  }

  const value = peelValue(node);
  const declared = declaredInSight(value);
  const loaded = Node.isVariableDeclaration(declared)
    ? (declared.getInitializer() ?? declared)
    : (declared ?? value);
  return folderFilesBehind(loaded);
}

/** Every project file that a loop in this file loads. */
export function filesLoadedInLoops(sourceFile: SourceFile): SourceFile[] {
  const loads = folderLoadsIn(sourceFile);
  if (loads === null) {
    return [];
  }
  const paths = [...loads.byNode.values()].flatMap((all) =>
    all.map((one) => one.file),
  );
  return [...new Set(paths)].flatMap(
    (one) => sourceFileFor(sourceFile.getProject(), one) ?? [],
  );
}

/**
 * A compiled app lists `orders.js` where its source has `orders.ts`, and may
 * keep only the names that end in `.js`. So the names in the source go
 * first, and what they come to as compiled goes second.
 */
function loadsRead(sourceFile: SourceFile): FolderLoads | null {
  const ways: readonly NamedAs[] = /\.[cm]?tsx?$/.test(sourceFile.getFilePath())
    ? ["source", "compiled"]
    : ["source"];
  for (const namedAs of ways) {
    const loads = loadsNamedAs(sourceFile, namedAs);
    if (loads.byNode.size > 0) {
      return loads;
    }

    if (!folderEvaluatorFor(sourceFile, namedAs).listedSource()) {
      return null;
    }
  }
  return null;
}

function loadsNamedAs(sourceFile: SourceFile, namedAs: NamedAs): FolderLoads {
  const evaluator = folderEvaluatorFor(sourceFile, namedAs);
  const times = new TimesRun(
    loopScopesOf(sourceFile),
    evaluator.valueOf,
    javascriptTruthiness,
  );
  const byNode = new Map<Node, readonly FileLoaded[]>();
  const note = (node: Node, values: readonly Value[]): void => {
    const files = filesIn(values, sourceFile) ?? [];
    if (files.length > 0) {
      byNode.set(node, files);
    }
  };

  const calls = callsThatLoad(sourceFile);
  for (const call of calls) {
    note(
      call,
      times.of(call).map((given) => evaluator.valueOf(call, given)),
    );
  }
  if (calls.length === 0 && !givesModules(sourceFile)) {
    return { byNode, namedAs, times };
  }

  forEachDescendantWhere(sourceFile, givesElements, (scope) => {
    for (const [name, values] of namesSetBy(times.ofBody(scope))) {
      if (values.every((value) => moduleOf(value) !== null)) {
        note(name, values);
      }
    }
    return false;
  });
  return { byNode, namedAs, times };
}

/** The calls that load a file only a value says. `load()` is one when the file has a glob or a context that gives such functions. */
function callsThatLoad(sourceFile: SourceFile): Node[] {
  const mayCallLoaders = givesModules(sourceFile);
  const calls: Node[] = [];
  forEachDescendantWhere(sourceFile, ts.isCallExpression, (call) => {
    if (
      loadsByValue(call) &&
      Node.isCallExpression(call) &&
      (mayCallLoaders || call.getArguments().length > 0)
    ) {
      calls.push(call);
    }
    return false;
  });
  return calls;
}

function givesModules(sourceFile: SourceFile): boolean {
  return GIVES_MODULES.test(sourceFile.getFullText());
}

function givesElements(raw: ts.Node): boolean {
  return (
    ts.isForOfStatement(raw) ||
    ts.isArrowFunction(raw) ||
    ts.isFunctionExpression(raw)
  );
}

/** Each declaration that has a value every time, with all of its values. */
function namesSetBy(times: readonly GivenValues<Node>[]): Map<Node, Value[]> {
  const values = new Map<Node, Value[]>();
  for (const given of times) {
    for (const [node, value] of given) {
      if (!Node.isIdentifier(node)) {
        const known = values.get(node) ?? [];
        known.push(value);
        values.set(node, known);
      }
    }
  }
  return values;
}

/** The project files these values are modules of, or null when one can't be read. */
function filesIn(
  values: readonly Value[],
  sourceFile: SourceFile,
): readonly FileLoaded[] | null {
  const files = new Map<string, FileLoaded>();
  for (const value of values) {
    const module = moduleOf(value);
    if (module === null) {
      return null;
    }

    const file = projectFileOf(module.specifier, sourceFile);
    if (file !== null) {
      files.set(file, { file, gives: module.gives });
    }
  }
  return [...files.values()];
}

/** The project file a specifier loads, or null for a package, for a file that isn't code, and for the file with the loop. */
export function projectFileOf(
  specifier: string,
  from: SourceFile,
): string | null {
  const written = specifier.startsWith("file:")
    ? fileURLToPath(specifier)
    : specifier;
  const resolved = compilerResolvedPathOf(from, written);
  return resolved === null ||
    resolved.includes("/node_modules/") ||
    resolved === from.getFilePath() ||
    /\.(?:json|d\.[cm]?ts)$/.test(resolved)
    ? null
    : resolved;
}
