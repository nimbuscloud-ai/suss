/**
 * Whether an expression may be a value suss lost, beside the routers it
 * followed there. With
 *
 *     mount(root, "/web", page())
 *     mount(root, "/api", pick(kind).build())
 *
 * the handler `mount` takes is the router `page` builds, or whatever the
 * second call gives, which may be any router the program loses track of.
 */

import {
  enclosingFunction,
  localDeclarationOf,
  nodeKey,
} from "./facts/names.js";
import { parametersWritten } from "./handlerTypes.js";
import { importsOf, nameCalled } from "./nameUses.js";
import { fieldsOf, functionRun, valueGiven } from "./routerTypes.js";
import { bindingNameOf } from "./values/bindings.js";
import { argumentsOf, namedResultsOf } from "./values/expressions.js";
import { peelParens } from "./values/nodes.js";
import { writesIn } from "./values/writes.js";

import type { Database } from "@suss/datalog";
import type { GoParsedFile } from "./facts/modules.js";
import type { StructFields } from "./fieldSets.js";
import type { PackageVariables } from "./namesSetAgain.js";
import type { NameUses, Written } from "./nameUses.js";
import type { GoNode } from "./parser.js";
import type { GoRouterTypes } from "./routerTypes.js";

export interface LostSources {
  readonly db: Database;
  readonly types: GoRouterTypes;
  readonly fields: Pick<StructFields, "setsOf">;
  readonly uses: NameUses;
  readonly variables: () => PackageVariables;
  readonly fileOf: (site: string) => GoParsedFile | undefined;
  /** Whether a call is one of the library's on a router, as `r.Group("/v1")` is. */
  readonly isLibrarys: (call: Written) => boolean;
}

/** A value, with which result it is of a call that gives back several. */
interface Value extends Written {
  readonly result: number;
}

export function mayBeLost(written: Written, sources: LostSources): boolean {
  const { types } = sources;
  const passed = new Set<string>();
  const pending: Value[] = [{ ...written, result: 0 }];
  for (let one = pending.pop(); one !== undefined; one = pending.pop()) {
    const node = peelParens(one.node);
    const key = `${nodeKey(one.file.path, node)} ${one.result}`;
    const type = one.result > 0 ? null : types.typeOf(node, one.file.path);
    if (passed.has(key) || (type !== null && types.isBasic(type))) {
      continue;
    }
    passed.add(key);
    const behind = valuesBehind({ ...one, node }, sources);
    if (behind === null) {
      return true;
    }
    pending.push(...behind);
  }
  return false;
}

/**
 * Whether what a call is given may differ each time the function around it
 * runs: a parameter, the receiver, or a name set from one of them.
 */
export function mayDifferByRun(
  { node: call, file }: Written,
  { types, variables }: LostSources,
): boolean {
  const passed = new Set<string>();
  const pending = argumentsOf(call).flatMap(namesIn);
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const declared = localDeclarationOf(name)?.declaration;
    if (declared === undefined) {
      const writes = variables().get(`${file.packageDir}#${name.text}`) ?? [];
      if (writes.length > 1) {
        return true;
      }
      continue;
    }

    const key = nodeKey(file.path, declared.name);
    const type = types.typeOf(name, file.path);
    if (passed.has(key) || (type !== null && types.isBasic(type))) {
      continue;
    }
    passed.add(key);
    const fn = enclosingFunction(declared.name);
    const isAround =
      fn !== null &&
      fn.startIndex <= call.startIndex &&
      call.endIndex <= fn.endIndex;
    if (fn === null || !isAround) {
      continue;
    }
    const writes = writesIn(fn).get(bindingNameOf(declared.name))?.writes ?? [];
    const values = [declared.name, ...writes].map(
      (write) => valueGiven(write).value,
    );
    if (declared.kind !== "variable" || values.includes(null)) {
      return true;
    }
    pending.push(...values.flatMap((value) => namesIn(value)));
  }
  return false;
}

function namesIn(node: GoNode | null): GoNode[] {
  if (node?.type === "identifier") {
    return [node];
  }
  return (node?.descendantsOfType("identifier") ?? []).filter(
    (name) => name !== null,
  );
}

/** What gives an expression its value, none when it is one suss knows, or null when nothing says what it is. */
function valuesBehind(one: Value, sources: LostSources): Value[] | null {
  const read = BEHIND[one.node.type];
  return read === undefined ? [] : read(one, sources);
}

type Behind = (one: Value, sources: LostSources) => Value[] | null;

const inside: Behind = (one) => {
  const operand = one.node.childForFieldName("operand");
  return operand === null ? [] : [{ ...one, node: operand }];
};

const BEHIND: Readonly<Record<string, Behind>> = {
  identifier: behindName,
  selector_expression: behindField,
  call_expression: behindCall,
  composite_literal: behindLiteral,
  unary_expression: inside,
  type_assertion_expression: inside,
};

/** Every value a name is given, with what each caller passes for a parameter. */
function behindName(
  { node, file }: Value,
  sources: LostSources,
): Value[] | null {
  const name = localDeclarationOf(node)?.declaration.name;
  const fn = name === undefined ? null : enclosingFunction(name);
  if (name === undefined || fn === null) {
    return behindVariable(`${file.packageDir}#${node.text}`, sources);
  }
  const writes = writesIn(fn).get(bindingNameOf(name))?.writes ?? [];
  const given = [name, ...writes].flatMap((write) => {
    const { value, result } = valueGiven(write);
    return value === null ? [] : [{ node: value, file, result }];
  });
  return [...given, ...passedFor(name, fn, file, sources)];
}

function passedFor(
  name: GoNode,
  fn: GoNode,
  file: GoParsedFile,
  { uses, db }: LostSources,
): Value[] {
  const at = parametersWritten(fn).findIndex(
    (parameter) => parameter.name === name.text && !parameter.variadic,
  );
  const called = nameCalled(fn);
  if (at < 0 || called === null) {
    return [];
  }
  const site = nodeKey(file.path, fn);
  return (uses.calls.get(called) ?? []).flatMap((call) => {
    const passed = argumentsOf(call.node)[at];
    const isIt =
      functionRun(nodeKey(call.file.path, call.node), db)?.site === site;
    return isIt && passed !== undefined
      ? [{ node: passed, file: call.file, result: 0 }]
      : [];
  });
}

/** Each value a statement gives a project struct's field, or another package's variable. */
function behindField(
  { node, file }: Value,
  sources: LostSources,
): Value[] | null {
  const { types, fields, db } = sources;
  const operand = node.childForFieldName("operand");
  const [imported] = importsOf(operand, file.path, db);
  if (imported !== undefined) {
    const name = node.childForFieldName("field")?.text ?? "";
    return behindVariable(`${imported}#${name}`, sources);
  }
  const type = operand === null ? null : types.typeOf(operand, file.path);
  const struct = type === null ? null : types.structOf(type);
  const field = node.childForFieldName("field")?.text ?? "";
  if (struct === null || !fieldsOf(struct).some(({ name }) => name === field)) {
    return [];
  }
  const { inLiterals, assigned } = fields.setsOf(struct, field);
  return allRead([...inLiterals, ...assigned]);
}

/** Each write to a package's variable. */
function behindVariable(
  key: string,
  { variables, fileOf }: LostSources,
): Value[] | null {
  return allRead(
    (variables().get(key) ?? []).map(({ file, value }) => {
      const from = fileOf(`${file}:`);
      return value === null || from === undefined
        ? null
        : { node: value, file: from };
    }),
  );
}

/** Every value written, or null when one of the writes doesn't read. */
function allRead(written: readonly (Written | null)[]): Value[] | null {
  const read = written.filter((one) => one !== null);
  return read.length < written.length
    ? null
    : read.map((one) => ({ ...one, result: 0 }));
}

/** What a project function returns there. A library's call may hand on what it is given. */
function behindCall(
  { node, file, result }: Value,
  { db, fileOf, isLibrarys }: LostSources,
): Value[] | null {
  const run = functionRun(nodeKey(file.path, node), db);
  if (run === null) {
    const on =
      node.childForFieldName("function")?.childForFieldName("operand") ?? null;
    return isLibrarys({ node, file }) || importsOf(on, file.path, db).length > 0
      ? argumentsOf(node).map((one) => ({ node: one, file, result: 0 }))
      : null;
  }
  const from = fileOf(run.site);
  return from === undefined
    ? null
    : returnedBy(run.node, result).map((one) => ({
        ...one,
        file: from,
      }));
}

/** What a function returns at a position. `return build()` gives every result of `build`, and a bare `return` what the result's name was set to. */
export function returnedBy(
  fn: GoNode,
  result: number,
): Pick<Value, "node" | "result">[] {
  const name = namedResultsOf(fn)[result];
  const named = name === undefined ? [] : [{ node: name, result: 0 }];
  return fn.descendantsOfType("return_statement").flatMap((statement) => {
    if (statement === null || enclosingFunction(statement)?.id !== fn.id) {
      return [];
    }
    const values = statement.namedChildren[0]?.namedChildren ?? [];
    if (values.length === 0) {
      return named;
    }
    const [only] = values;
    if (values.length === 1 && only !== undefined) {
      return [{ node: only, result }];
    }
    const at = values[result];
    return at === undefined ? [] : [{ node: at, result: 0 }];
  });
}

/** A struct that may keep a router serves whatever it keeps, which nothing here says. */
function behindLiteral(
  { node, file }: Value,
  { types }: LostSources,
): Value[] | null {
  const type = types.typeOf(node, file.path);
  const struct = type === null ? null : types.structOf(type);
  const mayKeep =
    struct !== null &&
    fieldsOf(struct).some((field) => types.canBeRouter(field.type));
  return mayKeep ? null : [];
}
