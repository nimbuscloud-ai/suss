/**
 * The lowering a sound evaluator runs. It reads a variable only when the
 * engine sees every write to it, says which variables a statement hands
 * to code the engine can't follow, and leaves a switch opaque when a
 * clause leaves it early or falls into the next one, since the arms the
 * plain lowering gives such a switch miss a path. The package's
 * DESIGN.md lists the cases.
 */

import { jumpTargetOf, ownNodesOfType, statementsOf } from "../paths/syntax.js";
import { localDeclarationFor } from "./bindings.js";
import { changesArguments } from "./handedOn.js";
import { goLowering } from "./lowering.js";
import { isDerived, namedOf, peelParens } from "./nodes.js";
import { goSoundRows } from "./rows.js";
import { functionOf } from "./sites.js";
import {
  boundNameOf,
  initializerOf,
  loopConditionOf,
  lowerStatement,
} from "./statements.js";
import {
  caseValuesOf,
  clausesOf,
  fallsThrough,
  tagOf,
  testedCasesOf,
} from "./switches.js";
import { takesAddress, writesIn } from "./writes.js";

import type { Lowering, Statement } from "@suss/values";
import type { GoNode } from "../parser.js";
import type { EvaluationContext } from "./lowering.js";
import type { DerivedKind, GoValueNode } from "./nodes.js";
import type { StatementContext } from "./statements.js";

const OPAQUE: Statement<GoValueNode> = { kind: "opaque" };

const SWITCHES = new Set([
  "expression_switch_statement",
  "type_switch_statement",
]);

const BREAKS = new Set(["break_statement"]);

/** Whether a clause leaves its switch before its last statement, or falls into the next clause. */
function leavesEarly(statement: GoNode): boolean {
  if (clausesOf(statement).some(fallsThrough)) {
    return true;
  }
  return ownNodesOfType(statement, BREAKS).some((jump) => {
    if (jumpTargetOf(jump) !== statement) {
      return false;
    }
    const clause = jump.parent?.parent ?? null;
    const last =
      clause !== null && clausesOf(statement).includes(clause)
        ? statementsOf(clause).at(-1)
        : undefined;
    return last !== jump;
  });
}

function soundStatement(
  node: GoValueNode,
  context: StatementContext,
): Statement<GoValueNode> {
  if (!isDerived(node) && SWITCHES.has(node.type) && leavesEarly(node)) {
    return OPAQUE;
  }
  return lowerStatement(node, context);
}

/** The anchor a statement's writes are found under: the parsed statement, or the one a made-up statement is part of. */
function anchorOf(node: GoValueNode): GoNode | null {
  if (!isDerived(node)) {
    return node;
  }
  return node.derived === "caseAlias" ? (node.node?.parent ?? null) : node.node;
}

/** The statements of `root` the engine runs once each and in order: none in a loop or an opaque statement. */
function reachedIn(
  root: GoNode,
  lower: (node: GoValueNode) => Statement<GoValueNode>,
): ReadonlySet<number> {
  const reached = new Set<number>();
  const visit = (nodes: readonly GoValueNode[]): void => {
    for (const node of nodes) {
      const shape = lower(node);
      if (shape.kind === "block") {
        visit(shape.body);
        continue;
      }

      if (shape.kind === "branch") {
        shape.arms.forEach(visit);
        continue;
      }

      const anchor = anchorOf(node);
      if (anchor !== null && shape.kind !== "loop" && shape.kind !== "opaque") {
        reached.add(anchor.id);
      }
    }
  };
  const shape = functionOf(root);
  visit(shape === null || "expression" in shape.body ? [] : shape.body);
  return reached;
}

/** The statements whose left side or spec writes a variable. */
const WRITE_HOLDERS = new Set([
  "short_var_declaration",
  "assignment_statement",
  "inc_statement",
  "dec_statement",
  "var_spec",
  "const_spec",
  "range_clause",
  "receive_statement",
  "type_switch_statement",
]);

const PARAMETERS = new Set([
  "parameter_declaration",
  "variadic_parameter_declaration",
]);

function holderOf(write: GoNode): GoNode | null {
  for (let at = write.parent; at !== null; at = at.parent) {
    if (WRITE_HOLDERS.has(at.type)) {
      return at;
    }
  }
  return null;
}

const GOTOS = new Set(["goto_statement"]);

/** `followsWrites` for one lowering, remembering what each function reaches. */
function followingWrites(
  lower: (node: GoValueNode) => Statement<GoValueNode>,
): (root: GoValueNode, name: string) => boolean {
  const reachedByRoot = new Map<number, ReadonlySet<number>>();
  const reachedOf = (root: GoNode): ReadonlySet<number> => {
    let reached = reachedByRoot.get(root.id);
    if (reached === undefined) {
      reached = reachedIn(root, lower);
      reachedByRoot.set(root.id, reached);
    }
    return reached;
  };
  return (root, name) => {
    if (name.startsWith("\u0001")) {
      return true;
    }
    if (isDerived(root)) {
      return false;
    }
    const entry = writesIn(root).get(name);
    const body = root.childForFieldName("body");
    if (
      entry === undefined ||
      entry.addressed ||
      entry.changedInNested ||
      (body !== null && ownNodesOfType(body, GOTOS).length > 0)
    ) {
      return false;
    }
    const reached = reachedOf(root);
    return entry.writes.every((write) => {
      if (PARAMETERS.has(write.parent?.type ?? "")) {
        return true;
      }
      const holder = holderOf(write);
      return holder !== null && reached.has(holder.id);
    });
  };
}

const SLICE_MAKERS = new Set(["append", "make"]);

/** Whether the value a declaration writes is a slice, which a callee given a copy can't make longer. */
function isSliceValue(value: GoNode | null | undefined): boolean {
  if (value === null || value === undefined) {
    return false;
  }
  if (value.type === "composite_literal") {
    return value.childForFieldName("type")?.type === "slice_type";
  }
  const callee = value.childForFieldName("function");
  if (value.type !== "call_expression" || callee?.type !== "identifier") {
    return false;
  }
  const [first] = namedOf(value.childForFieldName("arguments"));
  return (
    SLICE_MAKERS.has(callee.text) &&
    (callee.text === "append" || first?.type === "slice_type")
  );
}

/** The value a declaring identifier is given: the one at its position on the right, or in its spec. */
function declaredValueOf(declaration: GoNode): GoNode | undefined {
  const parent = declaration.parent;
  if (parent === null) {
    return undefined;
  }
  if (parent.type === "expression_list") {
    const values = namedOf(parent.parent?.childForFieldName("right") ?? null);
    return values[namedOf(parent).indexOf(declaration)];
  }
  const values = namedOf(parent.childForFieldName("value"));
  return values[parent.childrenForFieldName("name").indexOf(declaration)];
}

function declaredSlice(identifier: GoNode): boolean {
  const declaration = localDeclarationFor(identifier)?.name;
  const type = declaration?.parent?.childForFieldName("type");
  return (
    type?.type === "slice_type" ||
    (declaration !== undefined && isSliceValue(declaredValueOf(declaration)))
  );
}

/** The variable at the root of `x`, `x.f` or `x[i]`, when it is a local. */
function localRootOf(node: GoNode): GoNode | null {
  const bare = peelParens(node);
  if (bare.type === "identifier") {
    return localDeclarationFor(bare) === null ? null : bare;
  }
  const operand = bare.childForFieldName("operand");
  return operand === null ? null : localRootOf(operand);
}

/** What a call hands on: a variable whose address it takes, a receiver, and an argument other than a slice. */
function handedByCall(call: GoNode, context: StatementContext): GoNode[] {
  if (!changesArguments(call, context.viewOf)) {
    return [];
  }
  const callee = call.childForFieldName("function");
  const receiver =
    callee?.type === "selector_expression"
      ? localRootOf(callee.childForFieldName("operand") ?? callee)
      : null;
  const passed = namedOf(call.childForFieldName("arguments")).flatMap(
    (argument) => {
      const bare = peelParens(argument);
      const root = bare.type === "identifier" ? localRootOf(bare) : null;
      return root === null || declaredSlice(root) ? [] : [root];
    },
  );
  return receiver === null ? passed : [receiver, ...passed];
}

/** The variables an expression hands to code the engine can't follow, function literals left out. */
function handedIn(node: GoNode, context: StatementContext): GoNode[] {
  if (node.type === "func_literal") {
    return [];
  }
  const own = takesAddress(node)
    ? [localRootOf(node.childForFieldName("operand") ?? node)].flatMap(
        (root) => (root === null ? [] : [root]),
      )
    : [];
  const byCall =
    node.type === "call_expression" ? handedByCall(node, context) : [];
  return [
    ...own,
    ...byCall,
    ...namedOf(node).flatMap((child) => handedIn(child, context)),
  ];
}

/** Every local a statement mentions, inside a function literal too, for code that runs later or elsewhere. */
function everyLocalIn(node: GoNode): GoNode[] {
  return node
    .descendantsOfType("identifier")
    .filter((identifier) => localDeclarationFor(identifier) !== null);
}

/** What a compound statement evaluates itself, once its initializer has run. */
const HEADS: Record<string, (statement: GoNode) => (GoNode | null)[]> = {
  if_statement: (statement) => [statement.childForFieldName("condition")],
  for_statement: (statement) => [
    namedOf(statement)
      .find((child) => child.type === "range_clause")
      ?.childForFieldName("right") ?? null,
  ],
  type_switch_statement: (statement) => [statement.childForFieldName("value")],
  expression_switch_statement: () => [],
};

/** The expressions a statement evaluates itself, as against the statements inside it. */
const OWN_PARTS: Partial<
  Record<DerivedKind, (statement: GoNode, index: number) => (GoNode | null)[]>
> = {
  afterInit: (statement) => HEADS[statement.type]?.(statement) ?? [],
  temps: (statement) => namedOf(statement.childForFieldName("right")),
  loopTest: (statement) => [loopConditionOf(statement)],
  tag: (statement) => [tagOf(statement)],
  caseLink: (statement, index) => {
    const clause = testedCasesOf(statement)[index];
    return clause === undefined ? [] : caseValuesOf(clause);
  },
};

const LATER = new Set(["go_statement", "defer_statement", "send_statement"]);

function ownParts(node: GoValueNode): GoNode[] {
  if (isDerived(node)) {
    const parts =
      node.node === null
        ? []
        : (OWN_PARTS[node.derived]?.(node.node, node.index) ?? []);
    return parts.flatMap((part) => (part === null ? [] : [part]));
  }
  const head = HEADS[node.type];
  if (head === undefined) {
    return [node];
  }
  const parts = initializerOf(node) === null ? head(node) : [];
  return parts.flatMap((part) => (part === null ? [] : [part]));
}

function escapingNamesOf(
  node: GoValueNode,
  context: StatementContext,
): readonly string[] {
  const handed =
    !isDerived(node) && LATER.has(node.type)
      ? everyLocalIn(node)
      : ownParts(node).flatMap((part) => handedIn(part, context));
  return [...new Set(handed.map(boundNameOf))];
}

export function goSoundLowering(
  context: EvaluationContext,
): Lowering<GoValueNode> {
  const plain = goLowering({
    context,
    rows: goSoundRows,
    statement: soundStatement,
  });
  return {
    ...plain,
    followsWrites: followingWrites(plain.statement),
    escapingNames: (node) => escapingNamesOf(node, context),
  };
}
