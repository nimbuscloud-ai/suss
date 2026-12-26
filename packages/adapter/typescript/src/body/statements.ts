/**
 * What each TypeScript statement does, as the steps of the body it's in.
 * Functions and imports get their values before anything else runs.
 */

import { ts } from "ts-morph";

import { Exit, not, runsToTheEnd } from "@suss/resolution/body";

import { runsNothing } from "../walk/rawDescent.js";
import { classValue, decorated, functionValue } from "./functions.js";
import { literal, undefinedAt, unknown } from "./members.js";
import {
  hasModifier,
  importedNames,
  isVarList,
  nameOfMember,
} from "./syntax.js";
import { assign, declare } from "./targets.js";

import type {
  Arm,
  Expression,
  Field,
  Handler,
  Step,
  Test,
} from "@suss/resolution/body";
import type { Making } from "./making.js";

const Kind = ts.SyntaxKind;

type ReadsStatement = (
  node: ts.Node,
  making: Making,
  labels: readonly string[],
) => void;

function entry<T extends ts.Node>(
  kind: ts.SyntaxKind,
  read: (node: T, making: Making, labels: readonly string[]) => void,
): [ts.SyntaxKind, ReadsStatement] {
  return [kind, read as ReadsStatement];
}

const doesNothing = (kind: ts.SyntaxKind): [ts.SyntaxKind, ReadsStatement] => [
  kind,
  () => {},
];

const STATEMENTS: ReadonlyMap<ts.SyntaxKind, ReadsStatement> = new Map([
  // Values.
  entry(Kind.VariableStatement, (node: ts.VariableStatement, making) =>
    variables(node.declarationList, making),
  ),
  entry(Kind.ExpressionStatement, (node: ts.ExpressionStatement, making) =>
    making.run(node.expression),
  ),
  // Its value was written before the first statement.
  doesNothing(Kind.FunctionDeclaration),
  entry(Kind.ClassDeclaration, classDefined),
  entry(Kind.EnumDeclaration, enumDefined),
  entry(Kind.ModuleDeclaration, namespaceDefined),
  entry(Kind.ImportDeclaration, imports),
  entry(Kind.ImportEqualsDeclaration, importEquals),
  entry(Kind.ExportDeclaration, (node: ts.ExportDeclaration, making) => {
    if (node.moduleSpecifier !== undefined) {
      load(node, node.moduleSpecifier, making);
    }
  }),
  entry(Kind.ExportAssignment, (node: ts.ExportAssignment, making) =>
    writeDeclared(node, making.expression(node.expression), making),
  ),

  // Branches.
  entry(Kind.Block, (node: ts.Block, making) => {
    making.inScope(making.file.of(node), () =>
      making.push(...making.statements(node.statements)),
    );
  }),
  entry(Kind.IfStatement, (node: ts.IfStatement, making) =>
    making.push({
      kind: "if",
      ...making.written(node),
      test: making.test(node.expression),
      steps: making.stepsOf(node.thenStatement),
      otherwise: making.stepsOf(node.elseStatement),
    }),
  ),
  entry(Kind.SwitchStatement, switchOver),
  entry(Kind.TryStatement, attempt),
  entry(Kind.WithStatement, (node: ts.WithStatement, making) => {
    making.run(node.expression);
    making.push({
      kind: "unknown",
      ...making.written(node),
      steps: making.inScope(making.file.of(node), () =>
        making.stepsOf(node.statement),
      ),
    });
  }),

  // Loops.
  entry(Kind.ForStatement, countingLoop),
  entry(Kind.ForInStatement, itemLoop),
  entry(Kind.ForOfStatement, itemLoop),
  entry(Kind.WhileStatement, (node: ts.WhileStatement, making, labels) =>
    loop(node, { labels, test: node.expression }, making),
  ),
  entry(Kind.DoStatement, (node: ts.DoStatement, making, labels) =>
    loop(node, { labels, test: node.expression, testsLast: true }, making),
  ),

  // Ways out.
  entry(Kind.LabeledStatement, labelled),
  entry(Kind.BreakStatement, (node: ts.BreakStatement, making) =>
    making.leave("breaks", node),
  ),
  entry(Kind.ContinueStatement, (node: ts.ContinueStatement, making) =>
    making.leave("continues", node),
  ),
  entry(Kind.ReturnStatement, (node: ts.ReturnStatement, making) => {
    const value =
      node.expression === undefined
        ? undefinedAt(node, making)
        : making.expression(node.expression);
    making.push({
      kind: "return",
      ...making.written(node),
      values: [value],
      results: [],
      from: making.scope.body,
    });
  }),
  entry(Kind.ThrowStatement, (node: ts.ThrowStatement, making) =>
    making.push({
      kind: "throw",
      ...making.written(node),
      value: making.expression(node.expression),
      cause: null,
    }),
  ),
  doesNothing(Kind.EmptyStatement),
  doesNothing(Kind.DebuggerStatement),
]);

/** Whether the table says what a kind of statement does. */
export const isStatementKind = (kind: ts.SyntaxKind): boolean =>
  STATEMENTS.has(kind);

export function statement(
  node: ts.Statement,
  making: Making,
  labels: readonly string[] = [],
): void {
  if (runsNothing(node)) {
    return;
  }
  const read = STATEMENTS.get(node.kind);
  if (read === undefined) {
    making.push({ kind: "unknown", ...making.written(node), steps: [] });
    return;
  }
  read(node, making, labels);
}

/** Imports come first in a file and functions in their block, wherever they're written. */
export function statementsInOrder(
  nodes: readonly ts.Statement[],
  making: Making,
): void {
  const isEarly = (node: ts.Statement): boolean =>
    ts.isImportDeclaration(node) || ts.isFunctionDeclaration(node);
  for (const node of nodes) {
    if (ts.isImportDeclaration(node)) {
      statement(node, making);
    }
  }
  for (const node of nodes) {
    if (ts.isFunctionDeclaration(node) && !runsNothing(node)) {
      functionDefined(node, making);
    }
  }
  for (const node of nodes) {
    if (!isEarly(node)) {
      statement(node, making);
    }
  }
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

function variables(list: ts.VariableDeclarationList, making: Making): void {
  const isVar = isVarList(list);
  for (const declaration of list.declarations) {
    const { name, initializer } = declaration;
    if (initializer !== undefined) {
      const value = making.expression(initializer);
      const step = making.written(declaration);
      assign(name, value, step, making, isVar ? "before" : "here");
      continue;
    }
    if (!isVar && ts.isIdentifier(name)) {
      declare(name, false, making);
    }
  }
}

function functionDefined(node: ts.FunctionDeclaration, making: Making): void {
  if (node.body === undefined) {
    return;
  }

  // In a block it belongs to the block, as a `let` does.
  if (node.name !== undefined && making.scope.kind === "block") {
    declare(node.name, true, making);
  }
  defined(node, functionValue(node, making), making);
}

function classDefined(node: ts.ClassDeclaration, making: Making): void {
  const value = decorated(node, () => classValue(node, making), making);
  if (node.name !== undefined) {
    declare(node.name, true, making);
  }
  defined(node, value, making);
}

/** Gives a function or a class its name, and the file its `default` when the source says so. */
function defined(
  node: ts.FunctionDeclaration | ts.ClassDeclaration,
  value: Expression,
  making: Making,
): void {
  const { name } = node;
  if (name === undefined) {
    writeDeclared(node, value, making);
    return;
  }
  assign(name, value, making.written(node), making);
  if (hasModifier(node, Kind.DefaultKeyword)) {
    writeDeclared(node, making.expression(name), making);
  }
}

/** Writes to what the pass over the names declared for a whole statement. */
function writeDeclared(node: ts.Node, value: Expression, making: Making): void {
  const variable = making.file.declaredAt(node);
  if (variable !== null) {
    making.push({
      kind: "write",
      ...making.written(node),
      to: making.readAt(variable, node),
      value,
      changesValue: false,
    });
  }
}

/** `enum Status { Open, Paid = "paid" }` is an object with a number or a text for each. */
function enumDefined(node: ts.EnumDeclaration, making: Making): void {
  const fields = making.inScope(making.file.of(node), () =>
    fieldsOfEnum(node, making),
  );
  const value: Expression = { kind: "record", ...making.at(node), fields };
  assign(node.name, value, making.written(node), making);
}

function fieldsOfEnum(node: ts.EnumDeclaration, making: Making): Field[] {
  let next: number | null = 0;
  return node.members.map((member) => {
    const { initializer } = member;
    const value =
      initializer === undefined
        ? next === null
          ? unknown(member, making)
          : literal(member, making, "number", String(next))
        : making.withoutSteps(initializer);
    next =
      value.kind === "literal" && value.is === "number"
        ? Number(value.text) + 1
        : null;
    return {
      kind: "field",
      ...making.at(member),
      key: nameOfMember(member.name) ?? "",
      value,
    };
  });
}

/** What a namespace exports isn't read, so its name has an unknown value. */
function namespaceDefined(node: ts.ModuleDeclaration, making: Making): void {
  const { name, body } = node;
  if (!ts.isIdentifier(name) || body === undefined) {
    return;
  }
  // The body of `namespace A.B {}` is another namespace.
  const statements = ts.isModuleBlock(body)
    ? body.statements
    : [body as ts.NamespaceDeclaration];
  making.ownStatements(making.file.of(node), statements);
  assign(name, unknown(node, making), making.written(node), making);
}

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

const textOf = (module: ts.Expression): string =>
  ts.isStringLiteralLike(module) ? module.text : "";

function imports(node: ts.ImportDeclaration, making: Making): void {
  const { importClause, moduleSpecifier } = node;
  if (importClause === undefined) {
    load(node, moduleSpecifier, making);
    return;
  }
  for (const { local, name } of importedNames(node)) {
    assign(
      local,
      {
        kind: "import",
        ...making.at(local),
        from: textOf(moduleSpecifier),
        name,
      },
      making.written(node),
      making,
    );
  }
}

/** A module that runs, without a name for it. */
function load(node: ts.Node, module: ts.Expression, making: Making): void {
  making.push({
    kind: "run",
    ...making.written(node),
    value: {
      kind: "import",
      ...making.at(module),
      from: textOf(module),
      name: null,
    },
  });
}

/** `import fs = require("fs")` and `import create = Orders.create` */
function importEquals(node: ts.ImportEqualsDeclaration, making: Making): void {
  const { moduleReference } = node;
  if (node.isTypeOnly) {
    return;
  }
  const value: Expression = ts.isExternalModuleReference(moduleReference)
    ? {
        kind: "import",
        ...making.at(moduleReference),
        from: textOf(moduleReference.expression),
        name: null,
      }
    : memberOfEntity(moduleReference, making);
  assign(node.name, value, making.written(node), making);
}

const memberOfEntity = (name: ts.EntityName, making: Making): Expression =>
  ts.isIdentifier(name)
    ? making.expression(name)
    : {
        kind: "member",
        ...making.at(name),
        object: memberOfEntity(name.left, making),
        name: name.right.text,
      };

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

function switchOver(
  node: ts.SwitchStatement,
  making: Making,
  labels: readonly string[],
): void {
  const subject = making.readable(making.expression(node.expression));
  const breaks = new Exit(making.at(node));
  const { clauses } = node.caseBlock;
  const arms = making.inScope(making.file.of(node.caseBlock), () =>
    clauses.map((clause, index): Arm => {
      const { steps: before, value: test } = making.apart(() =>
        ts.isDefaultClause(clause)
          ? null
          : ({
              kind: "isEqual",
              ...making.at(clause.expression),
              of: subject(),
              to: making.expression(clause.expression),
            } satisfies Test),
      );
      const { statements, endsInBreak } = withoutLastBreak(clause.statements);
      const steps = making.within(
        { labels, onlyByLabel: false, breaks, continues: null },
        () => making.push(...making.statements(statements)),
      );
      return {
        ...making.at(clause),
        before,
        test,
        takes: [],
        guard: null,
        steps,
        falls:
          !endsInBreak && index < clauses.length - 1 && runsToTheEnd(steps),
      };
    }),
  );
  making.push(
    ...breaks.around([{ kind: "switch", ...making.written(node), arms }]),
  );
}

function withoutLastBreak(statements: readonly ts.Statement[]) {
  const last = statements.at(-1);
  const endsInBreak =
    last !== undefined && ts.isBreakStatement(last) && last.label === undefined;
  return {
    statements: endsInBreak ? statements.slice(0, -1) : statements,
    endsInBreak,
  };
}

function attempt(node: ts.TryStatement, making: Making): void {
  const { tryBlock, catchClause, finallyBlock } = node;
  making.push({
    kind: "try",
    ...making.written(node),
    steps: making.stepsOf(tryBlock),
    handlers:
      catchClause === undefined ? [] : [handlerFor(catchClause, making)],
    otherwise: [],
    cleanup: making.stepsOf(finallyBlock),
  });
}

function handlerFor(clause: ts.CatchClause, making: Making): Handler {
  const name = clause.variableDeclaration?.name;
  const steps = making.inScope(making.file.of(clause), () =>
    making.steps(() => {
      if (name !== undefined) {
        const caught: Expression = {
          kind: "caught",
          ...making.at(name),
          stops: false,
        };
        assign(name, caught, making.written(name), making, "here");
      }
      making.statement(clause.block);
    }),
  );
  return { ...making.at(clause), takes: { kind: "every" }, steps };
}

// ---------------------------------------------------------------------------
// Loops
// ---------------------------------------------------------------------------

/** What differs between the loops. */
interface LoopParts {
  readonly labels: readonly string[];
  readonly over?: Expression;
  readonly test?: ts.Expression | undefined;
  readonly testsLast?: boolean;
  /** What each round does before the statement. */
  readonly starts?: () => void;
  readonly next?: ts.Expression | undefined;
}

function loop(
  node: ts.IterationStatement,
  { labels, over, test, testsLast = false, starts, next }: LoopParts,
  making: Making,
): void {
  const breaks = new Exit(making.at(node));
  const continues = new Exit(making.at(node.statement));
  const check = checkOf(test, making);
  const inside = making.within(
    { labels, onlyByLabel: false, breaks, continues },
    () => {
      starts?.();
      making.statement(node.statement);
    },
  );
  const round = continues.around(inside);
  const stops = check.steps.length === 0 ? [] : leaveUnless(check, breaks);
  const steps: Step[] = [
    {
      kind: "loop",
      ...making.written(node),
      over: over ?? null,
      test: stops.length === 0 ? check.test : null,
      testsLast,
      steps: testsLast ? [...round, ...stops] : [...stops, ...round],
      next: next === undefined ? [] : making.steps(() => making.run(next)),
    },
  ];
  making.push(...breaks.around(steps));

  function leaveUnless(
    { steps: before, test: goesOn }: Check,
    exit: Exit,
  ): Step[] {
    if (goesOn === null || test === undefined) {
      return [...before];
    }
    return [
      ...before,
      {
        kind: "if",
        ...making.added(test),
        test: not(making.at(test), goesOn),
        steps: [exit.leave(making.added(test))],
        otherwise: [],
      },
    ];
  }
}

/** Whether a loop goes on, and the steps it takes to find out. */
interface Check {
  readonly steps: readonly Step[];
  readonly test: Test | null;
}

function checkOf(test: ts.Expression | undefined, making: Making): Check {
  if (test === undefined || test.kind === Kind.TrueKeyword) {
    return { steps: [], test: null };
  }
  const { steps, value } = making.apart(() => making.test(test));
  return { steps, test: value };
}

function countingLoop(
  node: ts.ForStatement,
  making: Making,
  labels: readonly string[],
): void {
  const { initializer, condition, incrementor } = node;
  making.inScope(making.file.of(node), () => {
    if (initializer !== undefined) {
      if (ts.isVariableDeclarationList(initializer)) {
        variables(initializer, making);
      } else {
        making.run(initializer);
      }
    }
    loop(node, { labels, test: condition, next: incrementor }, making);
  });
}

/** `for (const row of rows)` has a new `row` in each round. */
function itemLoop(
  node: ts.ForInStatement | ts.ForOfStatement,
  making: Making,
  labels: readonly string[],
): void {
  const { initializer } = node;
  const over = making.expression(node.expression);
  const list = ts.isVariableDeclarationList(initializer) ? initializer : null;
  const target = list?.declarations[0]?.name ?? initializer;
  const starts = () =>
    assign(
      target as ts.BindingName | ts.Expression,
      itemOf(node, making),
      making.written(initializer),
      making,
      list !== null && !isVarList(list) ? "here" : "before",
    );
  making.inScope(making.file.of(node), () =>
    loop(node, { labels, over, starts }, making),
  );
}

/** What a round gets. `for await` waits for it. */
function itemOf(
  node: ts.ForInStatement | ts.ForOfStatement,
  making: Making,
): Expression {
  const item: Expression = {
    kind: "item",
    ...making.at(node.initializer),
    isKey: ts.isForInStatement(node),
  };
  return ts.isForOfStatement(node) && node.awaitModifier !== undefined
    ? { kind: "wait", ...making.at(node.initializer), for: item }
    : item;
}

function labelled(
  node: ts.LabeledStatement,
  making: Making,
  around: readonly string[],
): void {
  const labels = [...around, node.label.text];
  const inner = node.statement;
  if (
    ts.isLabeledStatement(inner) ||
    ts.isSwitchStatement(inner) ||
    ts.isIterationStatement(inner, false)
  ) {
    statement(inner, making, labels);
    return;
  }
  const breaks = new Exit(making.at(node));
  const steps = making.within(
    { labels, onlyByLabel: true, breaks, continues: null },
    () => making.statement(inner),
  );
  making.push(...breaks.around(steps));
}
