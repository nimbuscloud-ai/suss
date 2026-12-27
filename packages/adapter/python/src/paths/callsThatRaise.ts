/**
 * Calls of project functions that always raise. A path that gets to one
 * ends there, as it does at a `raise`.
 *
 *   if team is None:
 *       refuse("No such team.")
 *   return team
 *
 * What the call raises is on the summary of the function it runs, so this
 * only says where a path ends.
 */

import { type CalledFunction, CallsThatThrow } from "@suss/extractor";
import { resolutionProgram } from "@suss/resolution";

import { calledName, field, isAsync, stripDecorators } from "../ast.js";
import { bodiesOf } from "../body/index.js";
import { statusCallsOf } from "../exceptionClasses.js";
import { nodeId } from "../facts/values.js";
import { resolveName, scopeAt } from "../scope.js";
import { moduleOf } from "../values/evaluator.js";
import {
  functionsThatMayRaise,
  mayEndInRaise,
  ownNodesIn,
} from "./lastStatement.js";
import { bodyWithNodes } from "./statementsIn.js";
import { callStatementOf, importedStatusCall } from "./statusCalls.js";
import {
  hasSwallowingManager,
  isInSwallowingManager,
} from "./swallowingManagers.js";

import type { Database } from "@suss/datalog";
import type { BoundPythonFile } from "../boundFiles.js";
import type { PyNode } from "../parser.js";

/** The files of a run, and what finds the function a call in one of them runs. */
export interface CalledInRun {
  readonly files: readonly BoundPythonFile[];
  readonly definitions: ReadonlyMap<string, PyNode>;
  readonly calleeOf: (
    call: PyNode,
    file: BoundPythonFile,
  ) => CalledFunction<PyNode> | null;
}

const runs = new WeakMap<Database, CallsThatThrow<PyNode>>();

/** Has every reader of paths over `db` find the calls that always raise. */
export function bindCallsThatRaise(db: Database, run: CalledInRun): void {
  const byPath = new Map(run.files.map((one) => [one.file, one]));
  const byTree = new Map(run.files.map((one) => [one.root.tree, one]));
  const fileOf = (call: PyNode): string => byTree.get(call.tree)?.file ?? "";
  const calls = new CallsThatThrow<PyNode>(
    db,
    {
      mayThrow: () =>
        functionsThatMayRaise(run.definitions.values(), statusCallNames(db)),
      textOf: (file) => byPath.get(file)?.root.text ?? null,
      fileOf,
      keyOf: (call) => nodeId(fileOf(call), call),
      nameOf: nameInItsModule,
      calleeOf: (call) => {
        const file = byTree.get(call.tree);
        return file === undefined ? null : run.calleeOf(call, file);
      },
      runsToItsEnd: (call, fn) => !isAsync(fn) || isAwaited(call),
      isSwallowed: (call) => isInSwallowingManager(call, db),
      statementsOf: (fn, ends) => statementsOf(fn, ends, db),
    },
    resolutionProgram(),
  );
  runs.set(db, calls);
}

/** Whether a call runs one project function for sure, and that function always raises. */
export function alwaysRaises(call: PyNode, db: Database | undefined): boolean {
  return db !== undefined && runs.get(db)?.ends(call) === true;
}

/** What an earlier run noted through `alwaysRaises`, looked up in this run. Null for a note of another kind. */
export function raisingCallsAgain(db: Database, id: string): string | null {
  return runs.get(db)?.lookAgain(id) ?? null;
}

/** The name of what a call runs where that's written, `fail` for `deny()` after `from errors import fail as deny`. */
function nameInItsModule(call: PyNode): string {
  const name = calledName(call);
  if (field(call, "function")?.type !== "identifier") {
    return name;
  }
  const binding = resolveName(scopeAt(call, moduleOf(call)), name);
  return binding?.kind === "importFrom" ? binding.importedName : name;
}

function isAwaited(call: PyNode): boolean {
  const around = call.parent;
  return around?.type === "parenthesized_expression"
    ? isAwaited(around)
    : around?.type === "await";
}

/** The decorators that leave a method's own statements to run at the call. */
const LEAVE_IT_ALONE: ReadonlySet<string> = new Set([
  "@staticmethod",
  "@classmethod",
]);

function statementsOf(
  fn: PyNode,
  ends: (call: PyNode) => boolean,
  db: Database,
) {
  const block = field(fn, "body");
  if (block === null || !mayEndInRaise(block)) {
    return null;
  }

  const { body } = bodiesOf(fn.tree.rootNode).of(fn);
  if (
    body.starts === "whenAskedForAValue" ||
    !decoratorsOf(fn).every((one) => LEAVE_IT_ALONE.has(one)) ||
    hasSwallowingManager(block, db)
  ) {
    return null;
  }

  const endings = ownNodesIn(block, "call")
    .filter((call) => isStatusCall(call, db) || ends(call))
    .map((call) => ({ call, exit: "throw" as const }));
  // An error may be of any class here, so an `except` around it may take it.
  const read = bodyWithNodes(block, { endings, catches: () => "maybe" });
  return read.read([]).statements;
}

const decoratorsOf = (fn: PyNode): string[] =>
  stripDecorators(fn.parent ?? fn).decorators.map(({ text }) => text);

const statusCallNames = (db: Database): ReadonlySet<string> =>
  new Set(
    statusCallsOf(db).calls.map(({ callee }) =>
      callee.slice(callee.lastIndexOf(".") + 1),
    ),
  );

/** A call that a pack says ends a request, as `abort(404)` does. */
function isStatusCall(call: PyNode, db: Database): boolean {
  const callee = field(call, "function");
  const declared =
    callee === null
      ? undefined
      : importedStatusCall(callee, statusCallsOf(db).calls, moduleOf(call));
  return (
    declared !== undefined &&
    (declared.raises === true || callStatementOf(call) !== call)
  );
}
