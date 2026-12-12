/**
 * What an `if` or one case of an expression switch tests, for a run of
 * the value engine that takes one of its arms. Arm 0 is the one a true
 * test takes. Two forks share a key when they test the same variables
 * the same way, and each variable is one the function declares and
 * writes once, so the two tests can't see different values. The key
 * spells each variable the way the engine binds it, so two `err`s that
 * two `if err := f()` statements declare get keys of their own. A case
 * that ends in `fallthrough` runs the next case's statements in its own
 * arm, so a run can't take one of its arms apart from the other.
 */

import {
  bindingNameOf,
  declaresType,
  localDeclarationFor,
} from "./bindings.js";
import { isDerived, namedOf, peelParens } from "./nodes.js";
import {
  caseValuesOf,
  fallsThrough,
  tagOf,
  testedCasesOf,
} from "./switches.js";
import { writesIn } from "./writes.js";

import type { ForkTest } from "@suss/values";
import type { GoNode } from "../parser.js";
import type { GoValueNode } from "./nodes.js";

/** What a fork tests: the expressions compared, and where a key of its own goes. */
interface Tested {
  /** Each comparison the test makes, as the expressions on either side; a test of one value has one. */
  readonly comparisons: readonly (readonly GoNode[])[];
  readonly negated: boolean;
  readonly at: number;
}

function ifTest(statement: GoNode): Tested | null {
  const condition = statement.childForFieldName("condition");
  if (condition === null) {
    return null;
  }
  const bare = peelParens(condition);
  const negated =
    bare.type === "unary_expression" &&
    bare.childForFieldName("operator")?.text === "!";
  const operand = negated ? bare.childForFieldName("operand") : bare;
  if (operand === null) {
    return null;
  }
  return {
    comparisons: [[peelParens(operand)]],
    negated,
    at: statement.startIndex,
  };
}

function caseTest(statement: GoNode, index: number): Tested | null {
  const clause = testedCasesOf(statement)[index];
  if (clause === undefined || fallsThrough(clause)) {
    return null;
  }
  const tag = tagOf(statement);
  return {
    comparisons: caseValuesOf(clause).map((value) =>
      tag === null ? [value] : [tag, value],
    ),
    negated: false,
    at: clause.startIndex,
  };
}

function testOf(fork: GoValueNode): Tested | null {
  if (!isDerived(fork)) {
    return fork.type === "if_statement" ? ifTest(fork) : null;
  }
  const statement = fork.node;
  if (statement === null) {
    return null;
  }
  if (fork.derived === "caseLink") {
    return caseTest(statement, fork.index);
  }
  return fork.derived === "afterInit" && statement.type === "if_statement"
    ? ifTest(statement)
    : null;
}

/** The name a variable is bound under, or the spelling of any other identifier. */
function boundSpelling(identifier: GoNode): string {
  const declaration = localDeclarationFor(identifier);
  return declaration === null || declaresType(declaration)
    ? identifier.text
    : bindingNameOf(declaration.name);
}

function identifiersIn(node: GoNode): GoNode[] {
  return node.type === "identifier"
    ? [node]
    : node.descendantsOfType("identifier");
}

/** An expression's text, on one line, with each variable spelled the way the engine binds it. */
function keyText(node: GoNode): string {
  let text = "";
  let from = node.startIndex;
  for (const identifier of identifiersIn(node)) {
    text += node.text.slice(
      from - node.startIndex,
      identifier.startIndex - node.startIndex,
    );
    text += boundSpelling(identifier);
    from = identifier.endIndex;
  }
  text += node.text.slice(from - node.startIndex);
  return text.replace(/\s+/g, " ");
}

function textOf(tested: Tested): string {
  return tested.comparisons
    .map((sides) => sides.map(keyText).join(" == "))
    .join(" || ");
}

const LITERALS = new Set([
  "interpreted_string_literal",
  "raw_string_literal",
  "int_literal",
  "float_literal",
  "imaginary_literal",
  "rune_literal",
  "true",
  "false",
  "nil",
]);

const OPERATIONS = new Set([
  "binary_expression",
  "unary_expression",
  "parenthesized_expression",
]);

// `<-ch` receives, and `*p` and `&x` read through a pointer.
const STEADY_UNARY = new Set(["!", "-", "+", "^"]);

function contains(outer: GoNode, node: GoNode): boolean {
  return outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;
}

/** A variable `root` declares and writes once, out of reach of any pointer or nested function. */
function writtenOnce(identifier: GoNode, root: GoNode): boolean {
  const declaration = localDeclarationFor(identifier);
  if (
    declaration === null ||
    declaresType(declaration) ||
    !contains(root, declaration.name)
  ) {
    return false;
  }
  const entry = writesIn(root).get(bindingNameOf(declaration.name));
  return (
    entry !== undefined &&
    entry.writes.length === 1 &&
    !entry.addressed &&
    !entry.changedInNested
  );
}

/**
 * Whether an expression gives the same value at every test of it: it
 * reads only literals and variables written once, and calls nothing.
 * A field, an element or a call could change between two tests.
 */
function isSteady(node: GoNode, root: GoNode): boolean {
  if (LITERALS.has(node.type)) {
    return true;
  }
  if (node.type === "identifier") {
    return writtenOnce(node, root);
  }
  const operator = node.childForFieldName("operator")?.text ?? "";
  if (
    !OPERATIONS.has(node.type) ||
    (node.type === "unary_expression" && !STEADY_UNARY.has(operator))
  ) {
    return false;
  }
  return namedOf(node).every((child) => isSteady(child, root));
}

/** What a fork in `root` tests. */
export function forkTests(): (
  fork: GoValueNode,
  root: GoValueNode,
) => ForkTest | null {
  return (fork, root) => {
    const tested = testOf(fork);
    if (tested === null || isDerived(root)) {
      return null;
    }
    const parts = tested.comparisons.flat();
    const reads = [...new Set(parts.flatMap(identifiersIn).map(boundSpelling))];
    const text = textOf(tested);
    const shared = parts.every((part) => isSteady(part, root));
    return {
      key: shared ? text : `${text}@${tested.at}`,
      negated: tested.negated,
      reads,
    };
  };
}
