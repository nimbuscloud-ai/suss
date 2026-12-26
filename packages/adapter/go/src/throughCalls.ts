/**
 * What a call gives back when that is something it was handed. With
 *
 *     func keep(in chi.Router) *Out { out := &Out{}; out.R = in; return out }
 *
 *     x := keep(b).R
 *     y := keep(a).R
 *
 * `x` is `b` and `y` is `a`. The facts have one value for `in`, which may
 * be either, so here each call is read with its own arguments. A value
 * the function builds is left to the facts and the route table.
 */

import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { parametersWritten } from "./handlerTypes.js";
import { namedReturns } from "./namedResults.js";
import { functionRun, valueGiven } from "./routerTypes.js";
import { bindingNameOf } from "./values/bindings.js";
import { argumentsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { writesIn } from "./values/writes.js";
import {
  isMisreadByFacts,
  isParameter,
  lastWrittenTo,
} from "./valuesBefore.js";

import type { Database } from "@suss/datalog";
import type { ConvertedTo } from "./conversions.js";
import type { GoParsedFile } from "./facts/modules.js";
import type { Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";

/** An expression in a function, with the call that reached the function. */
interface Inside extends Written {
  /** Null in the function the reading started in. */
  readonly frame: Frame | null;
  /** Set once a parameter was read as what a call passed. */
  readonly isPassed?: true;
}

interface Frame {
  readonly fn: GoNode;
  readonly call: Inside;
}

/** The expression a call was passed, `"lost"` when it is one of several, or null when no call gives back what it was passed. */
export type ThroughCalls = Written | "lost" | null;

export interface CallSources {
  readonly db: Database;
  readonly fileOf: (site: string) => GoParsedFile | undefined;
  readonly convertedTo: ConvertedTo;
}

type Found = Inside | "lost";

type Step = (at: Inside, sources: CallSources, depth: number) => Found;

/** How many names, fields and calls one value is followed through. */
const DEPTH = 24;

const STEPS: Readonly<Record<string, Step>> = {
  identifier: ofName,
  call_expression: ofCall,
  selector_expression: ofField,
  index_expression: ofElement,
};

export function throughCalls(
  written: Written,
  sources: CallSources,
): ThroughCalls {
  const found = comesTo({ ...written, frame: null }, sources, 0);
  if (found === "lost") {
    return found;
  }
  const { node, file, frame, isPassed } = found;
  return frame === null && isPassed === true ? { node, file } : null;
}

/** What an expression comes to, with each parameter read as what the call passed. */
function comesTo(one: Inside, sources: CallSources, depth: number): Found {
  const at = { ...one, node: peelParens(one.node) };
  const step = STEPS[at.node.type];
  if (depth > DEPTH) {
    return unread(at);
  }
  return step === undefined ? at : step(at, sources, depth + 1);
}

/** Before any call is gone through, the facts have what this can't read. */
function unread(at: Inside): Found {
  return at.frame === null && at.isPassed !== true ? at : "lost";
}

function ofName(at: Inside, sources: CallSources, depth: number): Found {
  const { node } = at;
  const declared = localDeclarationOf(node)?.declaration.name;
  if (declared === undefined) {
    return at;
  }
  if (isParameter(declared)) {
    const passed = isMisreadByFacts(node) ? null : passedFor(declared, at);
    // The route table follows a parameter of the function the reading started in.
    const isOwn = at.frame === null;
    return passed === null
      ? isOwn
        ? at
        : "lost"
      : comesTo(passed, sources, depth);
  }
  const once = valueGiven(declared);
  const { value, result } =
    writesOf(declared) === 1 ? once : { value: lastWrittenTo(node), result: 0 };
  return value === null || result > 0
    ? unread(at)
    : comesTo({ ...at, node: value }, sources, depth);
}

function writesOf(declared: GoNode): number {
  const fn = enclosingFunction(declared);
  const writes =
    fn === null ? undefined : writesIn(fn).get(bindingNameOf(declared));
  return writes?.writes.length ?? 0;
}

/** What the call passes for a parameter, or what its method is called on for the receiver. */
function passedFor(declared: GoNode, { frame }: Inside): Inside | null {
  const fn = enclosingFunction(declared);
  if (frame === null || fn?.id !== frame.fn.id) {
    return null;
  }
  const { call } = frame;
  const isReceiver = declared.parent?.parent?.fieldName === "receiver";
  const position = parametersWritten(fn).findIndex(
    ({ name, variadic }) => name === declared.text && !variadic,
  );
  const passed = isReceiver
    ? call.node.childForFieldName("function")?.childForFieldName("operand")
    : argumentsOf(call.node)[position];
  return passed === null || passed === undefined
    ? null
    : { ...call, node: passed, isPassed: true };
}

/** What a project function gives back at this call, and what a conversion converts. A library's call is a value of its own. */
function ofCall(at: Inside, sources: CallSources, depth: number): Found {
  const { db, fileOf, convertedTo } = sources;
  const [converted] = argumentsOf(at.node);
  if (converted !== undefined && convertedTo(at.node, at.file.path) !== null) {
    return comesTo({ ...at, node: converted, isPassed: true }, sources, depth);
  }
  const run = functionRun(nodeKey(at.file.path, at.node), db);
  const file = run === null ? undefined : fileOf(run.site);
  const returned = run === null ? null : returnedBy(run.node);
  if (run === null || file === undefined || returned === null) {
    return at;
  }
  const frame = { fn: run.node, call: at };
  return comesTo({ node: returned, file, frame }, sources, depth);
}

/** The one expression a function gives back, or null when there may be several. */
function returnedBy(fn: GoNode): GoNode | null {
  const returns = fn
    .descendantsOfType("return_statement")
    .flatMap((statement) =>
      statement === null || enclosingFunction(statement)?.id !== fn.id
        ? []
        : [statement.namedChildren[0]?.namedChildren ?? []],
    );
  const [values = []] = returns;
  if (returns.length !== 1 || values.length > 1) {
    return null;
  }
  const named = values.length === 0 ? namedReturns(fn, 0) : null;
  const [only = null, ...others] = named?.values ?? values;
  return named?.isKnown === false || others.length > 0 ? null : only;
}

/** What a struct's field was given, where the struct is written or by the one statement that sets it. */
function ofField(at: Inside, sources: CallSources, depth: number): Found {
  const written = at.node.childForFieldName("operand");
  const field = at.node.childForFieldName("field")?.text ?? "";
  if (written === null) {
    return unread(at);
  }
  const operand = peelParens(written);
  const found = comesTo({ ...at, node: operand }, sources, depth);
  const literal = found === "lost" ? null : literalIn(found.node);
  if (found === "lost" || literal === null) {
    return found === "lost" ? found : unread({ ...found, node: at.node });
  }
  const isPointer = found.node.id !== literal.id;
  const name = nameKeeping(found.node);
  const set = name === null ? [] : setsOf(name, field, isPointer);
  const outside =
    operand.type === "identifier" ? localDeclarationOf(operand) : null;
  const again =
    outside === null || outside.declaration.name.id === name?.id
      ? []
      : setsOf(outside.declaration.name, field, isPointer);
  const [value = fieldIn(literal, field)] = set ?? [];
  const isOne = set !== null && set.length < 2 && again?.length === 0;
  const isHere = at.frame === null && found.frame === null;
  if (isHere && found.isPassed !== true && (!isOne || value === null)) {
    return at;
  }
  const given =
    value === null
      ? "lost"
      : comesTo({ ...found, node: value }, sources, depth);
  // A method called on the struct may set the field. The facts count those, and go wrong only on what a caller passed.
  const isBuilt = given !== "lost" && given.isPassed !== true;
  return isOne ? given : isBuilt ? { ...at, frame: null } : "lost";
}

/** The literal in `Out{...}` and `&Out{...}`. */
function literalIn(written: GoNode): GoNode | null {
  const isAddress =
    written.type === "unary_expression" &&
    written.childForFieldName("operator")?.text === "&";
  const node = isAddress ? written.childForFieldName("operand") : written;
  return node?.type === "composite_literal" ? node : null;
}

/** The local name a value is written to, `out` in `out := &Out{}`. */
function nameKeeping(value: GoNode): GoNode | null {
  const list = value.parent;
  const names = list?.parent?.childForFieldName("left")?.namedChildren ?? [];
  const [name] = names;
  return list?.type === "expression_list" && name?.type === "identifier"
    ? name
    : null;
}

/** What statements give a field through a local name, or null when the struct may be changed some other way. */
function setsOf(
  name: GoNode,
  field: string,
  isPointer: boolean,
): GoNode[] | null {
  const fn = enclosingFunction(name);
  const uses = (fn?.descendantsOfType("identifier") ?? []).filter(
    (use) =>
      use !== null &&
      use.id !== name.id &&
      use.text === name.text &&
      localDeclarationOf(use)?.declaration.name.id === name.id,
  );
  const values: GoNode[] = [];
  for (const use of uses) {
    const read = use.parent;
    const list = read?.parent;
    const isSet =
      read?.type === "selector_expression" &&
      list?.type === "expression_list" &&
      list.fieldName === "left";
    if (!isSet) {
      if (!keepsFields(use, isPointer)) {
        return null;
      }
      continue;
    }

    if (read.childForFieldName("field")?.text === field) {
      const { value } = valueGiven(read);
      if (value === null || !runsAlways(read, fn)) {
        return null;
      }
      values.push(value);
    }
  }
  return values;
}

/** Whether a statement is written straight in a function's body, outside every branch and loop. */
function runsAlways(written: GoNode, fn: GoNode | null): boolean {
  let block: GoNode | null = written;
  while (block !== null && block.type !== "block") {
    block = block.parent;
  }
  return block !== null && block.parent?.id === fn?.id;
}

/** Whether a use of a struct's name leaves its fields as they are: a read of one, a return, or a copy passed to a call. */
function keepsFields(use: GoNode, isPointer: boolean): boolean {
  const { parent } = use;
  if (parent?.type === "selector_expression") {
    const call = parent.parent;
    return call?.childForFieldName("function")?.id !== parent.id;
  }
  const isReturned =
    parent?.type === "expression_list" &&
    parent.parent?.type === "return_statement";
  return isReturned || (parent?.type === "argument_list" && !isPointer);
}

interface Element {
  readonly key: GoNode | null;
  readonly value: GoNode | null;
}

function elementsOf(literal: GoNode): Element[] {
  return (literal.childForFieldName("body")?.namedChildren ?? [])
    .filter(({ type }) => type !== "comment")
    .map((element) => {
      const isKeyed = element.type === "keyed_element";
      const [first, second] = element.namedChildren;
      return isKeyed
        ? { key: first ?? null, value: second?.namedChildren[0] ?? null }
        : { key: null, value: first ?? null };
    });
}

function fieldIn(literal: GoNode, field: string): GoNode | null {
  const element = elementsOf(literal).find(({ key }) => key?.text === field);
  return element?.value ?? null;
}

/** What `in[0]` reads off a list written in place. */
function ofElement(at: Inside, sources: CallSources, depth: number): Found {
  const operand = at.node.childForFieldName("operand");
  const index = at.node.childForFieldName("index");
  const list =
    operand === null
      ? unread(at)
      : comesTo({ ...at, node: operand }, sources, depth);
  if (list === "lost") {
    return list;
  }
  const literal = literalIn(list.node);
  const elements = literal === null ? [] : elementsOf(literal);
  const isPlain =
    index?.type === "int_literal" && elements.every(({ key }) => key === null);
  const value = isPlain ? elements[Number(index.text)]?.value : null;
  return value === null || value === undefined
    ? unread({ ...list, node: at.node })
    : comesTo({ ...list, node: value }, sources, depth);
}
