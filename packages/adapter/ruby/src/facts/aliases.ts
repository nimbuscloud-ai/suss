/**
 * The other names a class body gives its methods, with `alias post send`
 * or `alias_method :post, :send`. An alias keeps the method it was given,
 * so `send` defined again further down leaves `post` with the first one.
 *
 * An alias of a method that the class inherits isn't in the result.
 */

import {
  children,
  definitionsWrittenAt,
  field,
  runStatements,
  selfSingletonBody,
  stringLiteralValue,
  symbolValue,
} from "../ast.js";

import type { RbNode } from "../parser.js";

interface MethodAlias {
  readonly name: string;
  readonly method: RbNode;
}

/** `name` is a second name for the method called `of`. */
interface NamePair {
  readonly name: string;
  readonly of: string;
}

const ALIAS_TYPE = "alias";
const ALIAS_METHOD = "alias_method";

/** Every alias a class or module body gives to a method written in it. */
export function aliasesIn(body: RbNode): MethodAlias[] {
  const statements = runStatements(body);
  const onClass = statements.flatMap((statement) => {
    const inner = selfSingletonBody(statement);
    return inner === null ? [] : aliasesAmong(runStatements(inner));
  });
  return [...aliasesAmong(statements), ...onClass];
}

function aliasesAmong(statements: readonly RbNode[]): MethodAlias[] {
  const known = new Map<string, RbNode>();
  const found: MethodAlias[] = [];
  for (const statement of statements) {
    for (const method of definitionsWrittenAt(statement)) {
      const name = field(method, "name")?.text;
      if (name !== undefined && method.type === "method") {
        known.set(name, method);
      }
    }

    const pair = aliasWrittenAt(statement);
    const method = pair === null ? undefined : known.get(pair.of);
    if (pair !== null && method !== undefined) {
      known.set(pair.name, method);
      found.push({ name: pair.name, method });
    }
  }
  return found;
}

function aliasWrittenAt(statement: RbNode): NamePair | null {
  if (statement.type === ALIAS_TYPE) {
    return pairOf(field(statement, "name"), field(statement, "alias"));
  }
  if (
    statement.type !== "call" ||
    field(statement, "receiver") !== null ||
    field(statement, "method")?.text !== ALIAS_METHOD
  ) {
    return null;
  }

  const args = field(statement, "arguments");
  const [name, of] = args === null ? [] : children(args);
  return pairOf(name ?? null, of ?? null);
}

function pairOf(name: RbNode | null, of: RbNode | null): NamePair | null {
  const newName = name === null ? null : methodNameIn(name);
  const oldName = of === null ? null : methodNameIn(of);
  return newName === null || oldName === null
    ? null
    : { name: newName, of: oldName };
}

/** `alias` takes a bare name or an operator as well as the symbol and the string that `alias_method` takes. */
function methodNameIn(node: RbNode): string | null {
  if (node.type === "identifier" || node.type === "operator") {
    return node.text;
  }
  return symbolValue(node) ?? stringLiteralValue(node);
}
