/**
 * Calls of project methods that always raise. A path that gets to one
 * ends there, as it does at a `raise`.
 *
 *   not_allowed! unless current_user.admin?
 *   render json: report
 *
 * What the call raises is on the summary of the method it runs, so this
 * only says where a path ends.
 */

import { type CalledFunction, CallsThatThrow } from "@suss/extractor";

import {
  BLOCK_TYPES,
  children,
  field,
  METHOD_TYPES,
  NodeSet,
  OWN_BODY_TYPES,
  statementsOf,
} from "../ast.js";
import { catchersIn } from "../caughtBy.js";
import { claimedIn, isClaimed } from "../claims.js";
import { runExceptionsOf } from "../exceptionClasses.js";
import { RUBY_PROGRAM } from "../facts/resolve.js";
import { nodeId } from "../facts/values.js";
import { boundFileOf } from "../values/evaluator.js";
import { isBareMethodCall, localsVisibleIn } from "./bareCalls.js";
import { calleeMethodName } from "./effects.js";
import { mayEndInRaise, methodsThatMayRaise } from "./lastStatement.js";
import { lowerRubyBody } from "./lowering.js";

import type { Database } from "@suss/datalog";
import type { StatementBlock } from "@suss/extractor";
import type { RbNode } from "../parser.js";

/** The files of a run, its methods, and what finds the method a call in one of them runs. */
export interface CalledInRun {
  readonly files: readonly { readonly file: string; readonly root: RbNode }[];
  readonly methods: () => Iterable<RbNode>;
  readonly calleeOf: (
    call: RbNode,
    file: string,
  ) => CalledFunction<RbNode> | null;
}

const runs = new WeakMap<Database, CallsThatThrow<RbNode>>();

const fileOf = (node: RbNode): string => boundFileOf(node) ?? "";

/** Has every reader of paths over `db` find the calls that always raise. */
export function bindCallsThatRaise(db: Database, run: CalledInRun): void {
  const roots = new Map(run.files.map(({ file, root }) => [file, root]));
  const calls = new CallsThatThrow<RbNode>(
    db,
    {
      mayThrow: () => methodsThatMayRaise(run.methods()),
      textOf: (file) => roots.get(file)?.text ?? null,
      fileOf,
      keyOf: (call) => nodeId(fileOf(call), call),
      nameOf: (call) => calleeMethodName(call) ?? "",
      calleeOf: (call) => run.calleeOf(call, fileOf(call)),
      runsToItsEnd: (call) => !mayBeSkipped(call) && !hasBlock(call),
      // The path engine reads a call that rescues what its block raises.
      isSwallowed: () => false,
      statementsOf: (method, ends) => statementsWithin(method, ends, db),
    },
    RUBY_PROGRAM,
  );
  runs.set(db, calls);
}

/** What an earlier run noted through `raisingCallsIn`, looked up in this run. Null for a note of another kind. */
export function raisingCallsAgain(db: Database, id: string): string | null {
  return runs.get(db)?.lookAgain(id) ?? null;
}

/** The calls written in a method, or in a block or lambda a pack claims, that run one project method for sure, which always raises. */
export function raisingCallsIn(
  method: RbNode,
  db: Database | undefined,
): NodeSet {
  const calls = db === undefined ? undefined : runs.get(db);
  return calls === undefined || !calls.mayEndIn(fileOf(method))
    ? new NodeSet()
    : ownCallsIn(method, db, (call) => calls.ends(call));
}

/** `user&.reject!` runs nothing when there is no user. */
const mayBeSkipped = (call: RbNode): boolean =>
  field(call, "operator")?.text === "&.";

/** A block may leave the method it is given to before that raises, with a `break` or a `return`. */
const hasBlock = (call: RbNode): boolean =>
  children(call).some(({ type }) => BLOCK_TYPES.has(type)) ||
  children(field(call, "arguments")).some(
    ({ type }) => type === "block_argument",
  );

function statementsWithin(
  method: RbNode,
  ends: (call: RbNode) => boolean,
  db: Database,
): StatementBlock<RbNode> | null {
  if (!METHOD_TYPES.has(method.type) || !mayEndInRaise(method)) {
    return null;
  }
  return lowerRubyBody(statementsOf(method), [], {
    endings: true,
    raisingCalls: ownCallsIn(method, db, ends),
    claimed: claimedIn(method, db),
    catchers: catchersIn(method, runExceptionsOf(db), db),
    facts: db,
  }).statements;
}

function ownCallsIn(
  method: RbNode,
  db: Database | undefined,
  accepts: (call: RbNode) => boolean,
): NodeSet {
  const found = new NodeSet();
  const claimed = claimedIn(method, db);
  let locals: ReadonlySet<string> | undefined;
  const isCall = (node: RbNode): boolean => {
    if (node.type !== "identifier") {
      return node.type === "call";
    }
    locals ??= localsVisibleIn(method);
    return isBareMethodCall(node, locals);
  };
  const visit = (node: RbNode): void => {
    if (OWN_BODY_TYPES.has(node.type) || isClaimed(node, claimed)) {
      return;
    }
    if (isCall(node) && accepts(node)) {
      found.add(node);
    }
    children(node).forEach(visit);
  };
  const body = statementsOf(method);
  if (body !== null) {
    visit(body);
  }
  return found;
}
