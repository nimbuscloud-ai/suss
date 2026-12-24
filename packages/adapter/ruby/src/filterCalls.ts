/**
 * The calls that declare a controller's filters or remove them, in the
 * order Ruby runs them.
 *
 * A class body can call `skip_before_action` itself, or run a class
 * method that does, as the `allow_unauthenticated_access(**options)` of
 * Rails' generated login does. Each class method is looked up on the
 * class whose body is running and read with what the call passes it, so
 * one method can change different filters in each controller. A gem's
 * class method isn't in the run, so what it changes isn't reported.
 */

import { onOneLine } from "@suss/behavioral-ir";
import { literalOf } from "@suss/values";

import { inheritedStatements } from "./ancestry.js";
import {
  BLOCK_TYPES,
  children,
  field,
  NodeMap,
  receiverlessCallName,
  runStatements,
} from "./ast.js";
import { argumentsPassedBy, boundParameters } from "./callArguments.js";
import { classMethodInAncestry, classRunning } from "./classMethods.js";
import { outcomeThatRuns } from "./defaulted.js";
import { patternOf } from "./defineMethod.js";
import { METHOD_DEFINERS, SENDING_METHODS } from "./facts/languageWords.js";
import { runsSometimes } from "./facts/locals.js";
import { optionsCallAround, withOptionsUnder } from "./optionBlocks.js";
import { evaluatedValue } from "./values/evaluator.js";
import { rubyTruthiness } from "./values/truthiness.js";

import type { Ancestry, ReachedBody } from "./ancestry.js";
import type { PassedArguments } from "./callArguments.js";
import type { ClassMethodFound, ClassMethodReading } from "./classMethods.js";
import type { RbNode } from "./parser.js";
import type { ParameterBindings } from "./values/evaluator.js";

/** Whether a call runs: every time, never, or on a condition the source doesn't settle. */
type Runs = "always" | "maybe" | "never";

interface Running {
  readonly runs: Runs;
  /** For a call that may run, what decides it: "under `if Settings.on`". Empty for any other. */
  readonly where: string;
}

const ALWAYS: Running = { runs: "always", where: "" };
const NEVER: Running = { runs: "never", where: "" };

/** A call to one of the methods the pack lists. */
export interface FilterCall extends Running {
  readonly name: string;
  readonly call: RbNode;
  readonly passed: PassedArguments;
  /** The body the call is written in. */
  readonly block: ReachedBody;
  /** The class method it is written in, or null for one in a class body. */
  readonly within: string | null;
}

/** A call that may be to one of those methods, whose name or body couldn't be read. */
export interface UnfollowedCall {
  readonly unfollowed: RbNode;
}

/** A class body or a class method's body, while its statements are being read. */
interface Frame {
  readonly scope: RbNode;
  readonly block: ReachedBody;
  /** Which ancestor's class body is running, where a class method is looked up from. */
  readonly selfAt: number;
  readonly running: Running;
  /** The class method being run, or null for a class body. */
  readonly method: RunningMethod | null;
}

interface RunningMethod extends ClassMethodFound {
  readonly name: string;
  readonly passed: PassedArguments;
  readonly bindings: ParameterBindings;
  readonly calledFrom: RunningMethod | null;
}

/** A call on the class itself: which method it runs, looked up from which ancestor. */
interface SentToClass {
  readonly name: string;
  readonly passed: () => PassedArguments;
  readonly from: number;
}

const SUPER_TYPE = "super";

/** Every call to one of `names` the controller's class bodies make, their own and the ones their class methods make. */
export function filterCallsOf(
  ancestry: Ancestry,
  names: ReadonlySet<string>,
  read: ClassMethodReading = {},
): Array<FilterCall | UnfollowedCall> {
  const steps: Array<FilterCall | UnfollowedCall> = [];
  const mayChange = changesFilters(ancestry, names, read);

  const follow = (statement: RbNode, frame: Frame): void => {
    const sent = sentToClass(statement, frame, names, read);
    if (sent === null) {
      return;
    }
    if ("unfollowed" in sent) {
      steps.push(sent);
      return;
    }

    const { name } = sent;
    if (names.has(name)) {
      steps.push({
        name,
        call: statement,
        passed: sent.passed(),
        block: frame.block,
        within: frame.method?.name ?? null,
        ...bothRun(frame.running, runsWithin(statement, frame, read)),
      });
      return;
    }

    const found = classMethodInAncestry(ancestry, name, sent.from, read);
    if (found === null || !mayChange(found, frame.selfAt)) {
      return;
    }
    const running = bothRun(frame.running, runsWithin(statement, frame, read));
    if (running.runs === "never") {
      return;
    }
    if (isRunning(found.method, frame.method)) {
      steps.push({ unfollowed: statement });
      return;
    }
    const passed = sent.passed();
    const inside: Frame = {
      scope: found.method,
      block: found.block,
      selfAt: frame.selfAt,
      running,
      method: {
        ...found,
        name,
        passed,
        bindings: boundParameters(found.method, passed, read.facts),
        calledFrom: frame.method,
      },
    };
    for (const inner of statementsOfMethod(found.method, names, read)) {
      follow(inner, inside);
    }
  };

  for (const { block, statement, at } of inheritedStatements(
    ancestry,
    hasOwnBlock(names, read),
  )) {
    const scope = block.info.bodyNode;
    if (scope === null) {
      continue;
    }
    follow(statement, {
      scope,
      block,
      selfAt: classRunning(ancestry, at),
      running: ALWAYS,
      method: null,
    });
  }
  return steps;
}

/** A block given to a filter call or to `define_method` runs later, so it is no part of the class body. */
function hasOwnBlock(
  names: ReadonlySet<string>,
  read: ClassMethodReading,
): (call: RbNode) => boolean {
  return (call) => {
    const name = calledName(call, read);
    return name !== null && (names.has(name) || METHOD_DEFINERS.has(name));
  };
}

/** The statements a method runs. An endless `def` has one expression for its body. */
function statementsOfMethod(
  method: RbNode,
  names: ReadonlySet<string>,
  read: ClassMethodReading,
): RbNode[] {
  const body = field(method, "body");
  if (body === null) {
    return [];
  }
  const inside = runStatements(body, hasOwnBlock(names, read));
  return body.type === "body_statement" ? inside : [body, ...inside];
}

/**
 * Whether a class method reaches one of the calls that change filters,
 * so the others are left alone and cost no evaluation.
 */
function changesFilters(
  ancestry: Ancestry,
  names: ReadonlySet<string>,
  read: ClassMethodReading,
): (found: ClassMethodFound, selfAt: number) => boolean {
  const known = new NodeMap<boolean>();
  const reaches = (found: ClassMethodFound, selfAt: number): boolean => {
    const answer = known.get(found.method);
    if (answer !== undefined) {
      return answer;
    }
    known.set(found.method, false);
    const reached = statementsOfMethod(found.method, names, read).some(
      (statement) => mayBe(statement, found, selfAt),
    );
    known.set(found.method, reached);
    return reached;
  };
  const mayBe = (
    statement: RbNode,
    running: ClassMethodFound,
    selfAt: number,
  ): boolean => {
    if (isSuper(statement)) {
      const name = field(running.method, "name")?.text ?? "";
      const next = classMethodInAncestry(ancestry, name, running.at + 1, read);
      return next !== null && reaches(next, selfAt);
    }
    const name = calledName(statement, read);
    if (name === null) {
      return false;
    }
    if (names.has(name) || SENDING_METHODS.has(name)) {
      return true;
    }
    const next = classMethodInAncestry(ancestry, name, selfAt, read);
    return next !== null && reaches(next, selfAt);
  };
  return reaches;
}

/** The class method a statement runs, or null when it isn't a call on the class. */
function sentToClass(
  statement: RbNode,
  frame: Frame,
  names: ReadonlySet<string>,
  read: ClassMethodReading,
): SentToClass | UnfollowedCall | null {
  const running = frame.method;
  const passes = (): PassedArguments =>
    passedInBlocks(statement, running?.bindings, read);
  if (isSuper(statement)) {
    return running === null
      ? null
      : {
          name: running.name,
          passed: statement.type === "call" ? passes : () => running.passed,
          from: running.at + 1,
        };
  }

  const name = calledName(statement, read);
  if (name === null || running?.bindings.has(name) === true) {
    return null;
  }
  if (!SENDING_METHODS.has(name)) {
    return { name, passed: passes, from: frame.selfAt };
  }

  const passed = passes();
  if (passed.unreadList?.after === 0) {
    return { unfollowed: statement };
  }
  const [method, ...positional] = passed.positional;
  if (method === undefined) {
    return null;
  }
  const value = method.value();
  const sent = literalOf(value);
  if (sent !== null) {
    return {
      name: sent,
      passed: () => ({ ...passed, positional }),
      from: frame.selfAt,
    };
  }
  const pattern = patternOf(value);
  const mayMatch =
    pattern === null || [...names].some((known) => pattern.test(known));
  return mayMatch ? { unfollowed: statement } : null;
}

/** What a call passes, with the options that the blocks around it add. */
function passedInBlocks(
  call: RbNode,
  bindings: ParameterBindings | undefined,
  read: ClassMethodReading,
): PassedArguments {
  const passed = argumentsPassedBy(call, read.facts, bindings);
  const around = optionsCallAround(call, read.bodyBlocks);
  return around === null
    ? passed
    : withOptionsUnder(passed, passedInBlocks(around, bindings, read));
}

/** `super` with nothing after it, or `super(...)`. */
function isSuper(statement: RbNode): boolean {
  if (statement.type === SUPER_TYPE) {
    return statement.parent?.type !== "call";
  }
  return (
    statement.type === "call" && children(statement)[0]?.type === SUPER_TYPE
  );
}

/**
 * The method a statement calls on the class, directly or through the
 * parameter of a block that passes its options on. The name inside a call
 * isn't a statement of its own.
 */
function calledName(
  statement: RbNode,
  { bodyBlocks }: ClassMethodReading,
): string | null {
  const { parent } = statement;
  if (
    statement.type === "identifier" &&
    parent?.type === "call" &&
    field(parent, "method")?.id === statement.id
  ) {
    return null;
  }
  const throughParameter =
    statement.type === "call" &&
    field(statement, "receiver")?.type === "identifier" &&
    optionsCallAround(statement, bodyBlocks) !== null;
  return throughParameter
    ? (field(statement, "method")?.text ?? null)
    : receiverlessCallName(statement);
}

function isRunning(method: RbNode, from: RunningMethod | null): boolean {
  for (let at = from; at !== null; at = at.calledFrom) {
    if (at.method.id === method.id) {
      return true;
    }
  }
  return false;
}

/** How a statement runs when its body does, by the conditions around it and the returns before it. */
function runsWithin(
  statement: RbNode,
  frame: Frame,
  read: ClassMethodReading,
): Running {
  const around = runsUnderConditions(statement, frame, read);
  if (frame.method === null || around.runs === "never") {
    return around;
  }
  const before = runStatements(frame.scope).filter(
    (node) => node.type === "return" && node.startIndex < statement.startIndex,
  );
  return before
    .map((node) => afterAReturn(runsUnderConditions(node, frame, read)))
    .reduce(bothRun, around);
}

/** How the code after a `return` runs, by how the `return` does. */
function afterAReturn({ runs, where }: Running): Running {
  if (runs === "maybe") {
    return { runs, where: `after a \`return\` ${where}` };
  }
  return runs === "always" ? NEVER : ALWAYS;
}

const DOUBT_ORDER: Record<Runs, number> = { always: 0, maybe: 1, never: 2 };

/** How a call runs that needs both of these to run. */
function bothRun(one: Running, other: Running): Running {
  return DOUBT_ORDER[one.runs] >= DOUBT_ORDER[other.runs] ? one : other;
}

function runsUnderConditions(
  statement: RbNode,
  frame: Frame,
  read: ClassMethodReading,
): Running {
  let running = ALWAYS;
  let child = statement;
  let parent = child.parent;
  while (parent !== null && child.id !== frame.scope.id) {
    running = bothRun(running, runsUnder(parent, child, frame, read));
    child = parent;
    parent = child.parent;
  }
  return running;
}

/**
 * Whether `parent` runs `child`. A class method's condition is read with
 * what the call passes, so `if only` is settled by each caller. One in a
 * class body can depend on where the app runs, so it is never settled.
 */
function runsUnder(
  parent: RbNode,
  child: RbNode,
  frame: Frame,
  read: ClassMethodReading,
): Running {
  if (BLOCK_TYPES.has(child.type)) {
    return ALWAYS;
  }
  const needed = outcomeThatRuns(parent, child);
  if (needed === null) {
    return runsSometimes(child, parent)
      ? mayRunUnder(NAMED_BY_THE_ARM.has(child.type) ? child.text : parent.text)
      : ALWAYS;
  }
  const condition = field(parent, "condition");
  const mayRun = mayRunUnder(
    `${needed ? "if" : "unless"} ${onOneLine(condition?.text ?? "")}`,
  );
  if (condition === null || frame.method === null) {
    return mayRun;
  }
  const outcome = rubyTruthiness(
    evaluatedValue(condition, read.facts, frame.method.bindings),
  );
  if (outcome === null) {
    return mayRun;
  }
  return outcome === needed ? ALWAYS : NEVER;
}

/** The parts of a statement whose own first line says when they run: `rescue LoadError`. */
const NAMED_BY_THE_ARM = new Set(["when", "in_clause", "rescue"]);

function mayRunUnder(text: string): Running {
  const [written = ""] = text.split("\n");
  return { runs: "maybe", where: `under \`${written}\`` };
}
