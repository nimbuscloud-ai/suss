/**
 * Which methods of the run turn a `context.Context` back into what it was,
 * as `c, ok := ctx.(*gin.Context)` does. One that does can respond.
 *
 * suss often can't tell which type a service behind an interface is, so
 * it can't read the method that `s.links.Get(c)` runs. It goes by the name
 * then. When some `Get` of the run turns its context back, this one may be
 * it. Once suss knows which types a field can have, it can read the methods
 * instead.
 */

import { parameterSlots } from "../terminals.js";
import { localDeclarationFor } from "../values/bindings.js";
import { peelParens } from "../values/nodes.js";
import { declaredIn, isContext } from "./contexts.js";

import type { GoNode } from "../parser.js";
import type { GoRun } from "../paths/bodyPaths.js";
import type { GoResponseScope } from "../terminals.js";
import type { Written } from "./contexts.js";

const namesByRun = new WeakMap<GoRun["read"], ReadonlySet<string>>();

/** Whether a method of the run with the name the call uses turns the context it gets back. */
export function mayTurnContextBack(
  call: GoNode,
  scope: GoResponseScope,
): boolean {
  const { read } = scope.run;
  const names = namesByRun.get(read) ?? namesTurningBack(scope);
  namesByRun.set(read, names);
  const callee = call.childForFieldName("function");
  const method =
    callee === null ? null : peelParens(callee).childForFieldName("field");
  return method !== null && names.has(method.text);
}

function namesTurningBack(scope: GoResponseScope): ReadonlySet<string> {
  const methods = scope.run.read.files
    .filter(({ testCode }) => testCode === null)
    .flatMap(({ path: file, root }) =>
      root.namedChildren
        .filter(({ type }) => type === "method_declaration")
        .map((node) => ({ node, file })),
    );
  return new Set(
    methods
      .filter((method) => turnsBack(method, scope))
      .map(({ node }) => node.childForFieldName("name")?.text ?? ""),
  );
}

/** What an assertion and a type switch are made on, by the field it is in. */
const ASSERTED: Readonly<Record<string, string>> = {
  type_assertion_expression: "operand",
  type_switch_statement: "value",
};

/** Whether the method asserts what type one of its own contexts is. Most methods have no `.(` in them, which is quicker to look for. */
function turnsBack(method: Written, scope: GoResponseScope): boolean {
  return (
    method.node.text.includes(".(") &&
    method.node
      .descendantsOfType(Object.keys(ASSERTED))
      .some((node) =>
        isOwnContext(
          node.childForFieldName(ASSERTED[node.type] ?? ""),
          method,
          scope,
        ),
      )
  );
}

function isOwnContext(
  node: GoNode | null,
  method: Written,
  scope: GoResponseScope,
): boolean {
  const name = node === null ? null : peelParens(node);
  const declared =
    name?.type === "identifier" ? localDeclarationFor(name)?.name : undefined;
  const position = parameterSlots(method.node).findIndex(
    (parameter) => parameter !== null && parameter.id === declared?.id,
  );
  return (
    position !== -1 &&
    isContext(declaredIn(method, "parameters")[position], scope)
  );
}
