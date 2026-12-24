/**
 * What a call passes, as the values the shared evaluator reads, and what
 * each parameter of the method it runs is given.
 *
 * A class method such as `def allow(**options)` does something different
 * for each class that calls it, so its body is read once per call, with
 * its parameters bound to what that call passes. A parameter whose
 * argument can't be placed is bound to an unknown value, since the
 * evaluator would otherwise take what other calls pass for it.
 */

import { force, hole, record, sequence } from "@suss/values";

import { bodyStatements, children, field, readCallArgs } from "./ast.js";
import { evaluatedValue } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { Value } from "@suss/values";
import type { RbNode } from "./parser.js";
import type { ParameterBindings } from "./values/evaluator.js";

export interface PassedArgument {
  /** The argument as the call writes it, or the `*list` or `**options` it came in with. */
  readonly node: RbNode;
  /** Evaluates it. A caller that never asks doesn't pay for the evaluation. */
  readonly value: () => Value;
}

export interface UnreadList {
  readonly node: RbNode;
  /** How many arguments come before it. Nothing says where the ones after it land. */
  readonly after: number;
}

export interface PassedArguments {
  /** The arguments passed by position, less a `*list` that couldn't be read. */
  readonly positional: readonly PassedArgument[];
  /** The first `*list` that couldn't be read, when the call has one. */
  readonly unreadList: UnreadList | null;
  readonly keyword: Readonly<Record<string, PassedArgument>>;
  /** The `**options` that couldn't be read and may pass more keywords, when the call has one. */
  readonly unreadKeywords: RbNode | null;
  /** The `&block` or `&:method` argument, when the call has one. */
  readonly block: RbNode | null;
}

const PASSES_NOTHING: PassedArguments = {
  positional: [],
  unreadList: null,
  keyword: {},
  unreadKeywords: null,
  block: null,
};

/** The names a method's unnamed `*` and `**` are bound under, which no Ruby parameter can have. */
const UNNAMED_REST = "*";
const UNNAMED_KEYWORDS = "**";

/** What `call` passes. `bindings` are the parameters of the method the call is written in. */
export function argumentsPassedBy(
  call: RbNode,
  db: Database | undefined,
  bindings?: ParameterBindings,
): PassedArguments {
  const list = call.type === "call" ? field(call, "arguments") : null;
  if (list === null) {
    return PASSES_NOTHING;
  }

  const args = readCallArgs(list);
  const positional: PassedArgument[] = [];
  const keyword: Record<string, PassedArgument> = {};
  let unreadList: UnreadList | null = null;
  let unreadKeywords: RbNode | null = null;
  let block: RbNode | null = null;

  const written = (node: RbNode): PassedArgument => ({
    node,
    value: () => evaluatedValue(node, db, bindings),
  });
  const spreadList = (node: RbNode): void => {
    const elements = elementsOf(spreadValue(node, UNNAMED_REST, db, bindings));
    if (elements === null) {
      unreadList ??= { node, after: positional.length };
      return;
    }
    positional.push(
      ...elements.map((element) => ({ node, value: () => element })),
    );
  };
  const spreadKeywords = (node: RbNode): void => {
    const passed = spreadValue(node, UNNAMED_KEYWORDS, db, bindings);
    if (passed !== null && isNothing(passed)) {
      return;
    }
    if (passed?.kind !== "record") {
      unreadKeywords ??= node;
      return;
    }
    if (passed.open) {
      unreadKeywords ??= node;
    }
    for (const [name, item] of passed.fields) {
      keyword[name] = { node, value: () => force(item.value) };
    }
  };

  const read: Record<string, (node: RbNode) => void> = {
    splat_argument: spreadList,
    hash_splat_argument: spreadKeywords,
    forward_argument: (node) => {
      spreadList(node);
      spreadKeywords(node);
    },
    block_argument: (node) => {
      block = node;
    },
  };
  for (const node of args.positional) {
    const spread = read[node.type];
    if (spread === undefined) {
      positional.push(written(node));
      continue;
    }
    spread(node);
  }
  for (const [name, node] of Object.entries(args.keyword)) {
    keyword[name] = written(node);
  }
  return { positional, unreadList, keyword, unreadKeywords, block };
}

/** The value a `*list`, a `**options` or a `...` spreads, which with no name of its own is the enclosing method's. */
function spreadValue(
  node: RbNode,
  unnamed: string,
  db: Database | undefined,
  bindings: ParameterBindings | undefined,
): Value | null {
  const inner = children(node)[0];
  if (inner !== undefined) {
    return evaluatedValue(inner, db, bindings);
  }
  const bound = bindings?.get(unnamed);
  return bound === undefined || typeof bound === "string" ? null : force(bound);
}

/** Every element of a list the source writes out, or null when some of them aren't known. */
function elementsOf(value: Value | null): Value[] | null {
  if (
    value?.kind !== "sequence" ||
    value.items.some((item) => item.presence !== "one")
  ) {
    return null;
  }
  return value.items.map((item) => force(item.value));
}

/** Whether a value is `nil`. An option passed as `nil` counts as left out. */
export function isNothing(value: Value): boolean {
  return (
    value.kind === "constant" &&
    value.options.every((option) => option === null || option === undefined)
  );
}

/** An argument that is a name or a callback, and never a hash of options. */
const NEVER_OPTIONS = new Set(["simple_symbol", "string", "lambda"]);

/**
 * The arguments as a method declared with `*names` reads them when it
 * takes a hash at the end for its options, as `skip :login, options`
 * passes. A last argument that couldn't be read may be that hash.
 */
export function withOptionsAtTheEnd(passed: PassedArguments): PassedArguments {
  const last = passed.positional.at(-1);
  if (last === undefined || NEVER_OPTIONS.has(last.node.type)) {
    return passed;
  }
  const value = last.value();
  if (value.kind === "hole") {
    return passed.positional.length === 1
      ? passed
      : { ...passed, unreadKeywords: passed.unreadKeywords ?? last.node };
  }
  if (value.kind !== "record") {
    return passed;
  }
  const options = [...value.fields].map(
    ([name, item]): [string, PassedArgument] => [
      name,
      { node: last.node, value: () => force(item.value) },
    ],
  );
  return {
    ...passed,
    positional: passed.positional.slice(0, -1),
    keyword: { ...Object.fromEntries(options), ...passed.keyword },
    unreadKeywords: value.open ? last.node : passed.unreadKeywords,
  };
}

/** Parameters that take keywords, so a call's keywords aren't passed as a hash. */
const TAKES_KEYWORDS = new Set([
  "keyword_parameter",
  "hash_splat_parameter",
  "forward_parameter",
]);

/**
 * What each of `method`'s parameters is given by a call that passes
 * these arguments. An omitted argument gives the default, read with the
 * parameters before it bound.
 */
export function boundParameters(
  method: RbNode,
  args: PassedArguments,
  db: Database | undefined,
): Map<string, Value> {
  const bindings = new Map<string, Value>();
  const list = field(method, "parameters");
  if (list === null) {
    return bindings;
  }

  const parameters = bodyStatements(list);
  const passed = passedTo(parameters, args);
  const named = new Set(
    parameters
      .filter((parameter) => parameter.type === "keyword_parameter")
      .map(nameOfParameter),
  );
  // Counts the arguments placed so far. After a `*rest` nothing says how
  // many of them the parameters behind it take.
  let next = 0;
  let pastRest = false;
  const placed = passed.unreadList?.after ?? passed.positional.length;

  const defaultOf = (parameter: RbNode, name: string): Value => {
    const written = field(parameter, "value");
    return written === null
      ? hole(name)
      : evaluatedValue(written, db, bindings);
  };
  const bindPlaced = (parameter: RbNode, name: string): void => {
    const argument =
      pastRest || next >= placed ? undefined : passed.positional[next];
    next += 1;
    if (argument !== undefined) {
      bindings.set(name, argument.value());
      return;
    }
    const mayBePassed = pastRest || passed.unreadList !== null;
    bindings.set(name, mayBePassed ? hole(name) : defaultOf(parameter, name));
  };
  const bindRest = (name: string): void => {
    const rest = passed.positional.slice(next);
    bindings.set(
      name,
      passed.unreadList === null
        ? sequence(rest.map((argument) => argument.value()))
        : hole(name),
    );
    pastRest = true;
  };
  const bindKeyword = (parameter: RbNode, name: string): void => {
    const argument = passed.keyword[name];
    if (argument !== undefined) {
      bindings.set(name, argument.value());
      return;
    }
    bindings.set(
      name,
      passed.unreadKeywords === null ? defaultOf(parameter, name) : hole(name),
    );
  };
  const bindOtherKeywords = (name: string): void => {
    const others = Object.entries(passed.keyword).filter(
      ([key]) => !named.has(key),
    );
    bindings.set(name, recordOf(others, passed.unreadKeywords !== null));
  };

  const bind: Record<string, (parameter: RbNode) => void> = {
    identifier: (parameter) => bindPlaced(parameter, parameter.text),
    optional_parameter: (parameter) =>
      bindPlaced(parameter, nameOfParameter(parameter)),
    splat_parameter: (parameter) =>
      bindRest(nameOfParameter(parameter) || UNNAMED_REST),
    keyword_parameter: (parameter) =>
      bindKeyword(parameter, nameOfParameter(parameter)),
    hash_splat_parameter: (parameter) =>
      bindOtherKeywords(nameOfParameter(parameter) || UNNAMED_KEYWORDS),
    forward_parameter: () => {
      bindRest(UNNAMED_REST);
      bindOtherKeywords(UNNAMED_KEYWORDS);
    },
  };
  for (const parameter of parameters) {
    bind[parameter.type]?.(parameter);
  }
  return bindings;
}

/** A parameter's name, which an unnamed `*` or `**` leaves empty. */
function nameOfParameter(parameter: RbNode): string {
  return field(parameter, "name")?.text ?? "";
}

function recordOf(
  keywords: readonly (readonly [string, PassedArgument])[],
  open: boolean,
): Value {
  return record(
    keywords.map(([name, argument]) => [name, argument.value()] as const),
    open,
  );
}

/** The arguments as the method takes them: Ruby passes keywords to a method that declares none as one last hash. */
function passedTo(
  parameters: readonly RbNode[],
  passed: PassedArguments,
): PassedArguments {
  const keywords = Object.entries(passed.keyword);
  const node = keywords[0]?.[1].node ?? passed.unreadKeywords;
  if (
    node === null ||
    passed.unreadList !== null ||
    parameters.some((parameter) => TAKES_KEYWORDS.has(parameter.type))
  ) {
    return passed;
  }
  const hash: PassedArgument = {
    node,
    value: () => recordOf(keywords, passed.unreadKeywords !== null),
  };
  return { ...passed, positional: [...passed.positional, hash] };
}
