/**
 * The modules a loop imports, for an app that lists a package and imports
 * whatever is in it. No import statement says which modules those are:
 *
 *     for found in pkgutil.iter_modules(routers.__path__):
 *         module = importlib.import_module(f"app.routers.{found.name}")
 *         app.include_router(module.router)
 *
 * This works out what the call imports each time through the loop, and
 * states one `imports` row for each file, as a written import has. A call is
 * left unread when it can't be read for one of the times. A file that
 * doesn't import `importlib` costs one look at its imports, and one that
 * never calls `import_module` a look at its calls.
 */

import { NAMESPACE_IMPORT_NAME } from "@suss/resolution";
import { TimesRun } from "@suss/values";

import { enclosingFunction, field } from "../ast.js";
import { folderReaderFor } from "../values/folderEvaluator.js";
import { moduleOf } from "../values/folderRows.js";
import {
  comprehensionAt,
  descendantsOf,
  loopScopesOf,
} from "../values/loopScopes.js";
import { originOf } from "../values/origin.js";
import { pythonTruthiness } from "../values/truthiness.js";
import { readerThatGoesOn, unlessItThrows } from "./loopsUnread.js";
import { nodeId, readKey } from "./values.js";

import type { Database } from "@suss/datalog";
import type { GivenValues, Value } from "@suss/values";
import type { PyNode } from "../parser.js";
import type { ModuleBinding } from "../scope.js";
import type { FolderCode, RunFolders } from "../values/folderEvaluator.js";

/** A file with calls that import by a computed name, and the times each of its loops runs. */
export interface FolderLoads {
  readonly code: FolderCode;
  readonly folders: RunFolders;
  readonly times: TimesRun<PyNode>;
}

const LOADERS: ReadonlySet<string> = new Set([
  "importlib.import_module",
  "importlib.util.module_from_spec",
]);

const loadsByFile = new WeakMap<Database, Map<string, FolderLoads>>();

/** What a file's loops import, or null for a file that imports nothing by a computed name. */
export function folderLoadsOf(db: Database, file: string): FolderLoads | null {
  return loadsByFile.get(db)?.get(file) ?? null;
}

/** States what each `import_module` in the file imports. */
export function emitFolderLoadFacts(
  db: Database,
  code: FolderCode,
  folders: RunFolders,
): void {
  const loads = importsImportlib(code.module)
    ? descendantsOf(code.root, "call").filter((call) =>
        importsByName(call, code.module),
      )
    : [];
  if (loads.length > 0) {
    unlessItThrows({ db, file: code.file, node: code.root }, undefined, () =>
      stateLoads(db, loads, code, folders),
    );
  }
}

function stateLoads(
  db: Database,
  loads: readonly PyNode[],
  code: FolderCode,
  folders: RunFolders,
): void {
  const read = readerThatGoesOn(folderReaderFor(code, folders, null), {
    db,
    file: code.file,
  });
  const times = new TimesRun(
    loopScopesOf(code.root, code.module),
    read,
    pythonTruthiness,
  );
  const state = (key: string, values: readonly Value[]): void => {
    for (const file of filesIn(values) ?? []) {
      db.add("importsFile", [code.file, file]);
      db.add("imports", [key, file, NAMESPACE_IMPORT_NAME]);
    }
  };

  for (const call of loads) {
    const values = times.of(call).map((given) => read(call, given));
    const name = nameGiven(call);
    // Some names have the key of the call, and one at module level has its own.
    const keys = [
      nodeId(code.file, call),
      ...(name === null ? [] : [keyOf(name, code)]),
    ];
    for (const key of new Set(keys)) {
      state(key, values);
    }
  }
  for (const [key, values] of namesSetByLoops(code, times)) {
    state(key, values);
  }

  const known = loadsByFile.get(db) ?? new Map<string, FolderLoads>();
  known.set(code.file, { code, folders, times });
  loadsByFile.set(db, known);
}

function importsImportlib({ scopeFor }: ModuleBinding): boolean {
  for (const { bindings } of scopeFor.values()) {
    for (const binding of bindings.values()) {
      if (
        (binding.kind === "import" || binding.kind === "importFrom") &&
        /^importlib(?:\.|$)/.test(binding.module)
      ) {
        return true;
      }
    }
  }
  return false;
}

function importsByName(call: PyNode, module: ModuleBinding): boolean {
  const callee = field(call, "function");
  const origin = callee === null ? null : originOf(callee, module);
  return origin !== null && LOADERS.has(`${origin.module}.${origin.name}`);
}

function keyOf(name: PyNode, { file }: FolderCode): string {
  return readKey(file, name, enclosingFunction(name));
}

/** The name in `module = importlib.import_module(name)`. */
function nameGiven(call: PyNode): PyNode | null {
  const { parent } = call;
  const target =
    parent?.type === "assignment" && field(parent, "right")?.id === call.id
      ? field(parent, "left")
      : null;
  return target?.type === "identifier" ? target : null;
}

/** Every value a loop or a comprehension gives a name, by the key a read of the name joins on. */
function namesSetByLoops(
  code: FolderCode,
  times: TimesRun<PyNode>,
): ReadonlyMap<string, readonly Value[]> {
  const loops = [
    ...descendantsOf(code.root, "for_statement"),
    ...["list_comprehension", "set_comprehension", "generator_expression"]
      .flatMap((type) => descendantsOf(code.root, type))
      .filter((one) => comprehensionAt(one) !== null),
  ];
  const byKey = new Map<string, Value[]>();
  for (const given of loops.flatMap((loop) => times.ofBody(loop))) {
    addNames(byKey, given, code);
  }
  return byKey;
}

function addNames(
  byKey: Map<string, Value[]>,
  given: GivenValues<PyNode>,
  code: FolderCode,
): void {
  for (const [node, value] of given) {
    if (node.type === "identifier") {
      const key = keyOf(node, code);
      byKey.set(key, [...(byKey.get(key) ?? []), value]);
    }
  }
}

/** The project files these values are modules of, or null when one of them can't be read or is something else. */
function filesIn(values: readonly Value[]): ReadonlySet<string> | null {
  const files = new Set<string>();
  for (const value of values) {
    const module = moduleOf(value);
    if (module === null) {
      return null;
    }

    if (module.file !== null) {
      files.add(module.file);
    }
  }
  return files;
}
