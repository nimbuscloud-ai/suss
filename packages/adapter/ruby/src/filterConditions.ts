/**
 * What a filter call tests on each request before the library runs the
 * filter, `if: :signed_in?` and `unless: -> { request.format.json? }`.
 *
 * A symbol calls that method of the controller, and a lambda or a proc
 * runs its block, which can take the controller as its argument. In a
 * list, every one of them has to be true. The tests are read the way the
 * condition of an `if` is. One that asks for the running action's own
 * name has a single answer for each action, so it is worked out per
 * action, and what is left is a condition of the filter's outcomes.
 * DESIGN.md lists the forms, and what Rails does with each.
 */

import {
  formatCondition,
  leftToTest,
  onOneLine,
  replacePredicateRefs,
} from "@suss/behavioral-ir";
import { force, literalOf } from "@suss/values";

import {
  children,
  field,
  LAMBDA_TYPE,
  METHOD_TYPES,
  NESTING_TYPES,
  statementsWritten,
} from "./ast.js";
import { isNothing } from "./callArguments.js";
import { CONVERSIONS, operandsOf, predicateOf } from "./paths/predicates.js";
import { guardInputs, requestAccessorsOf } from "./provenance.js";
import {
  evaluatedValue,
  functionBehind,
  writtenNodeOf,
} from "./values/evaluator.js";

import type { Predicate, ValueRef } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { Value } from "@suss/values";
import type { PassedArgument, PassedArguments } from "./callArguments.js";
import type { ControllerActions, RbControllerFilter } from "./pack.js";
import type { RbNode } from "./parser.js";

/** What one test comes to for an action: what is left to ask of the request, or the answer. */
export type RequestTest = (action: string) => Predicate | boolean;

/** What reading a condition needs besides the call. */
export interface ConditionReading {
  readonly facts: Database | undefined;
  readonly ownActionName: ControllerActions["ownActionName"];
  /** The method the controller runs under this name, or null when the run has none. */
  readonly methodNamed: (name: string) => RbNode | null;
}

export interface GivenConditions {
  /** Whether the call passes one of the keywords, whatever its value. */
  readonly given: boolean;
  readonly tests: readonly RequestTest[];
  /** The keywords whose value couldn't be read, as the call writes them: `if: ADMIN_ONLY`. */
  readonly unread: readonly string[];
}

const NO_CONDITIONS: GivenConditions = { given: false, tests: [], unread: [] };

/** What has to hold for the filter to run after this call declares it. */
export function conditionsToRun(
  passed: PassedArguments,
  form: RbControllerFilter,
  reading: ConditionReading,
): GivenConditions {
  const keywords = form.conditionKeywords;
  return keywords === undefined
    ? NO_CONDITIONS
    : conditionsUnder(passed, keywords.holds, keywords.fails, reading);
}

/** What still has to hold after this call takes the filter off: the opposite of each condition it gives. */
export function conditionsAfterSkip(
  passed: PassedArguments,
  form: RbControllerFilter,
  reading: ConditionReading,
): GivenConditions {
  const keywords = form.conditionKeywords;
  return keywords === undefined
    ? NO_CONDITIONS
    : conditionsUnder(passed, keywords.fails, keywords.holds, reading);
}

/**
 * What is left to test on each request for one action, each test once,
 * or null when the action's own name rules the filter out.
 */
export function conditionsFor(
  tests: readonly RequestTest[],
  action: string,
): Predicate[] | null {
  const left = new Map<string, Predicate>();
  for (const test of tests) {
    const answer = test(action);
    if (answer === false) {
      return null;
    }
    if (answer !== true) {
      left.set(formatCondition(answer), answer);
    }
  }
  return [...left.values()];
}

function conditionsUnder(
  passed: PassedArguments,
  holds: string,
  fails: string,
  reading: ConditionReading,
): GivenConditions {
  const has = passed.keyword[holds];
  const hasNot = passed.keyword[fails];
  const required = testsGivenBy(has, reading);
  const refused = testsGivenBy(hasNot, reading);
  return {
    given: has !== undefined || hasNot !== undefined,
    tests: [...required.tests, ...refused.tests.map(opposite)],
    unread: [
      ...(required.unread ? [written(holds, has)] : []),
      ...(refused.unread ? [written(fails, hasNot)] : []),
    ],
  };
}

function written(
  keyword: string,
  argument: PassedArgument | undefined,
): string {
  return `${keyword}: ${onOneLine(argument?.node.text ?? "")}`;
}

function opposite(test: RequestTest): RequestTest {
  return (action) => {
    const answer = test(action);
    return typeof answer === "boolean"
      ? !answer
      : { type: "negation", operand: answer };
  };
}

/** The tests one value gives, and whether some of it couldn't be read. */
interface ReadTests {
  readonly tests: readonly RequestTest[];
  readonly unread: boolean;
}

const NOTHING: ReadTests = { tests: [], unread: false };
const UNREAD: ReadTests = { tests: [], unread: true };

function testsGivenBy(
  argument: PassedArgument | undefined,
  reading: ConditionReading,
): ReadTests {
  return argument === undefined
    ? NOTHING
    : testsIn(argument.node, argument.value, reading);
}

/** `within` lists the lists it is reading, since `CHECKS = [CHECKS, :open?]` leads back to itself. */
function testsIn(
  node: RbNode,
  value: () => Value,
  reading: ConditionReading,
  within: readonly number[] = [],
): ReadTests {
  if (node.type === LAMBDA_TYPE) {
    return testOfCode(node, reading);
  }

  const read = force(value());
  if (isNothing(read)) {
    return NOTHING;
  }
  const name = literalOf(read);
  if (name !== null) {
    const test =
      node.type === "string" ? () => quoted(name) : methodTest(name, reading);
    return { tests: [test], unread: false };
  }
  return (
    testsInList(node, read, reading, within) ??
    testsBehind(node, reading, within)
  );
}

const LISTS = new Set(["array", "symbol_array"]);

/** The tests of every element, or null for a value that isn't a list the source writes out. */
function testsInList(
  node: RbNode,
  value: Value,
  reading: ConditionReading,
  within: readonly number[],
): ReadTests | null {
  if (value.kind !== "sequence") {
    return null;
  }
  const elements = LISTS.has(node.type) ? children(node) : [];
  const { items } = value;
  if (
    elements.length !== items.length &&
    items.some((item) => literalOf(item.value) === null)
  ) {
    return null;
  }
  const read = items.map((item, at) =>
    item.presence === "one"
      ? testsIn(elements[at] ?? node, () => force(item.value), reading, within)
      : UNREAD,
  );
  return {
    tests: read.flatMap((one) => one.tests),
    unread: read.some((one) => one.unread),
  };
}

/**
 * The tests of a value the evaluator has no word for: a proc, or a name
 * for a lambda or for a list with one in it. A method the value refers
 * to, as `method(:signed_in?)` does, isn't one the library can run.
 */
function testsBehind(
  node: RbNode,
  reading: ConditionReading,
  within: readonly number[],
): ReadTests {
  const { facts } = reading;
  const code = functionBehind(node, facts);
  if (code !== null) {
    return METHOD_TYPES.has(code.type) ? UNREAD : testOfCode(code, reading);
  }
  const source = writtenNodeOf(node, facts);
  if (source?.type !== "array" || within.includes(source.id)) {
    return UNREAD;
  }
  const value = () => evaluatedValue(source, facts);
  return testsIn(source, value, reading, [...within, source.id]);
}

/** What a block that declares no parameters calls its first argument. */
const UNDECLARED = ["it", "_1"];

/**
 * The test a lambda or a proc's block makes. Code of several statements
 * is quoted, since only its last one is the answer.
 */
function testOfCode(code: RbNode, reading: ConditionReading): ReadTests {
  const block = code.type === LAMBDA_TYPE ? field(code, "body") : code;
  const statements = block === null ? [] : statementsWritten(block);
  const [only, ...more] = statements;
  if (only === undefined) {
    return UNREAD;
  }
  if (more.length > 0) {
    const text = statements.map((one) => one.text).join("; ");
    return { tests: [() => quoted(text)], unread: false };
  }
  const [first] = children(field(code, "parameters"));
  const controller = first === undefined ? UNDECLARED : [first.text];
  const test = testOfExpression(only, { unit: code, controller }, reading);
  return { tests: [test], unread: false };
}

/** The code an expression is written in, and the names that code can call the controller by. */
interface Within {
  readonly unit: RbNode;
  readonly controller: readonly string[];
}

function testOfExpression(
  expression: RbNode,
  { unit, controller }: Within,
  reading: ConditionReading,
): RequestTest {
  const { facts, ownActionName } = reading;
  const inputs =
    facts === undefined
      ? undefined
      : guardInputs(operandsOf(expression), { facts, unit });
  const accessors = requestAccessorsOf(facts);
  const predicate = replacePredicateRefs(
    predicateOf(expression, inputs, facts),
    (value) => readOffController(value, controller, accessors),
  );
  if (ownActionName === undefined) {
    return () => predicate;
  }
  const kinds = textKindsIn(expression, facts);
  return (action) =>
    leftToTest(predicate, (value) => {
      const kind = kindOfActionName(value, ownActionName);
      return kind !== null && !kinds.has(OTHER_KIND[kind])
        ? { type: "literal", value: action }
        : textOfSymbol(value);
    });
}

/** `:show` as the text "show", so it can be compared with the action's name. */
function textOfSymbol(value: ValueRef): ValueRef {
  const text =
    value.type === "unresolved" ? /^:(\w+[?!]?)$/.exec(value.sourceText) : null;
  return text?.[1] === undefined ? value : { type: "literal", value: text[1] };
}

/**
 * The test a method makes, by the method's name, as `if signed_in?`
 * reads. A method that does nothing but ask for the action's name is
 * settled for each action too.
 */
function methodTest(name: string, reading: ConditionReading): RequestTest {
  const called: Predicate = /[?!]$/.test(name)
    ? quoted(name)
    : {
        type: "truthinessCheck",
        subject: { type: "unresolved", sourceText: name },
        negated: false,
      };
  const behind = actionTestIn(name, reading);
  return (action) => {
    const answer = behind?.(action);
    return typeof answer === "boolean" ? answer : called;
  };
}

/** The test in a method whose body is one expression that mentions the action's name, or null for any other. */
function actionTestIn(
  name: string,
  reading: ConditionReading,
): RequestTest | null {
  const { ownActionName, methodNamed } = reading;
  const method = ownActionName === undefined ? null : methodNamed(name);
  if (method === null || ownActionName === undefined) {
    return null;
  }
  const [only, ...more] = statementsWritten(method);
  const mentions =
    only?.text.includes(ownActionName.method) === true ||
    only?.text.includes(ownActionName.entry.of) === true;
  return only === undefined || more.length > 0 || !mentions
    ? null
    : testOfExpression(only, { unit: method, controller: [] }, reading);
}

function quoted(sourceText: string): Predicate {
  return { type: "opaque", sourceText, reason: "complexExpression" };
}

/** A read off the controller a block is handed, `c.params[:id]`, as the controller's own methods write it. */
function readOffController(
  value: ValueRef,
  names: readonly string[],
  accessors: readonly string[],
): ValueRef {
  if (value.type === "unresolved") {
    const name = names.find((one) => value.sourceText.startsWith(`${one}.`));
    return name === undefined
      ? value
      : { ...value, sourceText: value.sourceText.slice(name.length + 1) };
  }
  const [from, first, ...rest] = pathRead(value);
  if (from === undefined || first === undefined || !names.includes(from)) {
    return value;
  }
  if (accessors.includes(first)) {
    return { type: "input", inputRef: first, path: rest };
  }
  return rest.length === 0
    ? { type: "unresolved", sourceText: first }
    : { type: "dependency", name: first, accessChain: rest };
}

/** The names a value is read through, from the one it starts at. */
function pathRead(value: ValueRef): readonly string[] {
  if (value.type === "input") {
    return [value.inputRef, ...value.path];
  }
  if (value.type === "dependency") {
    return [value.name, ...value.accessChain];
  }
  return value.type === "unresolved" ? pathWritten(value.sourceText) : [];
}

/** `params[:action].to_s` as `params`, `action` and `to_s`, and nothing for other text. */
function pathWritten(text: string): string[] {
  const parts = /^(\w+)(?:\[(?::|["'])(\w+)["']?\])?((?:\.\w+)*)$/.exec(text);
  if (parts === null) {
    return [];
  }
  const [, from = "", key, members = ""] = parts;
  return [
    from,
    ...(key === undefined ? [] : [key]),
    ...members.split(".").filter((member) => member !== ""),
  ];
}

/** Ruby never takes a string and a symbol for equal, so `action_name == :show` is false for every action. */
type TextKind = "string" | "symbol";

const OTHER_KIND: Record<TextKind, TextKind> = {
  string: "symbol",
  symbol: "string",
};

/** How a value reads the running action's own name, or null when it's another value. */
function kindOfActionName(
  value: ValueRef,
  { method, entry }: NonNullable<ControllerActions["ownActionName"]>,
): TextKind | null {
  const path = [...pathRead(value)];
  let kind: TextKind = "string";
  while (path.length > 1 && CONVERSIONS.has(path.at(-1) ?? "")) {
    kind = path.pop() === "to_sym" ? "symbol" : kind;
  }
  const read = path.join(".");
  return read === method || read === `${entry.of}.${entry.key}` ? kind : null;
}

const TEXT_KINDS: Record<string, TextKind> = {
  string: "string",
  bare_string: "string",
  simple_symbol: "symbol",
  bare_symbol: "symbol",
};

const CONSTANTS = new Set(["constant", "scope_resolution"]);

/**
 * The kinds of text a condition compares with, leaving out the key of a
 * read such as `params[:action]`. `within` lists the constants it is
 * reading, since `PAGES = PAGES + ["show"]` leads back to itself.
 */
function textKindsIn(
  node: RbNode,
  facts: Database | undefined,
  within: readonly number[] = [],
): ReadonlySet<TextKind> {
  const kind = TEXT_KINDS[node.type];
  if (kind !== undefined) {
    return new Set([kind]);
  }
  if (CONSTANTS.has(node.type)) {
    return textKindsBehind(node, facts, within);
  }
  const inside =
    node.type === "element_reference"
      ? children(node).slice(0, 1)
      : children(node);
  return new Set(
    inside.flatMap((child) => [...textKindsIn(child, facts, within)]),
  );
}

/** The kinds of text in a constant. One whose text is known but not how it's written may have either, and a class is never text. */
function textKindsBehind(
  constant: RbNode,
  facts: Database | undefined,
  within: readonly number[],
): ReadonlySet<TextKind> {
  const source = writtenNodeOf(constant, facts);
  if (
    source !== null &&
    (NESTING_TYPES.has(source.type) || within.includes(source.id))
  ) {
    return new Set();
  }
  if (source !== null && !CONSTANTS.has(source.type)) {
    return textKindsIn(source, facts, [...within, source.id]);
  }
  const { kind } = evaluatedValue(constant, facts);
  return new Set(kind === "hole" ? [] : ["string", "symbol"]);
}
