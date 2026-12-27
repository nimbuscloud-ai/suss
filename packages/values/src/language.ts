/**
 * What an adapter supplies to run the evaluator over its language.
 *
 * The adapter lowers each expression and statement into one of a dozen
 * kinds on demand, so the engine never sees a syntax tree. The adapter
 * also resolves the two things that need lookups across files: which
 * expression a name was written as, and which function a callee is.
 * Last, it supplies a table of rows, one for each operator and library
 * method, saying what that operation does to abstract values. Every
 * language shares the engine. Only the lowering and the table change.
 */

import type { ConstantText } from "./constantText.js";
import type { ReadCounter } from "./reads.js";
import type { Truthiness } from "./truthiness.js";
import type { KeyKind, Value } from "./value.js";

export type Literal = string | number | boolean | null | undefined;

/** An element of an array literal or an argument list; a named one is a keyword argument. */
export type Element<N> =
  | { readonly kind: "value"; readonly node: N }
  | { readonly kind: "spread"; readonly node: N }
  | { readonly kind: "named"; readonly name: string; readonly node: N };

export type Field<N> =
  | {
      readonly kind: "field";
      readonly name: string;
      readonly value: N;
      /** What the key is, for a language that has `Lowering.keyKindOf`. */
      readonly keyKind?: KeyKind | undefined;
    }
  | { readonly kind: "computed"; readonly name: N; readonly value: N }
  | { readonly kind: "spread"; readonly node: N };

export interface Origin {
  readonly module: string;
  readonly name: string;
}

/**
 * The receiver and name of a call. The engine calls `origin` only when a
 * row matches on it, because finding an import's source costs a
 * resolution lookup.
 */
export interface Callee<N> {
  readonly receiver: N | null;
  readonly name: string | null;
  readonly origin: () => Origin | null;
}

export interface CallExpression<N> {
  readonly kind: "call";
  readonly callee: Callee<N>;
  readonly args: readonly Element<N>[];
  readonly constructs: boolean;
  /**
   * The call passes something `args` leaves out, such as Ruby's block or
   * `**opts`, so a row that reads every argument can't read this call's.
   */
  readonly leavesOut?: true;
  /** Each object whose entries the call passes by name, as `f(**options)` does. */
  readonly spreadsNames?: readonly N[];
}

/** A piece of a template: text, or an expression whose value goes in its place. */
export type TemplatePart<N> =
  | { readonly text: string }
  | {
      readonly expression: N;
      /**
       * For `f"{page:02d}"` and the like, which write a value in another
       * way than `constantText` does. Null for a value suss can't write so.
       */
      readonly written?: (value: Value) => Value | null;
    };

export type Expression<N> =
  | {
      readonly kind: "literal";
      readonly value: Literal;
      /** For a number the language keeps as a float, `1.0`, when it writes one differently from an integer. */
      readonly isFloat?: true;
    }
  | {
      readonly kind: "template";
      readonly parts: readonly TemplatePart<N>[];
    }
  | {
      readonly kind: "name";
      readonly text: string;
      /**
       * What tells the variable from another one with the same text in
       * one function, as an inner `const path` needs. Unset, it's the text.
       */
      readonly variable?: string;
    }
  | { readonly kind: "member"; readonly object: N; readonly name: string }
  | { readonly kind: "element"; readonly object: N; readonly index: N }
  | { readonly kind: "array"; readonly items: readonly Element<N>[] }
  | { readonly kind: "record"; readonly fields: readonly Field<N>[] }
  | CallExpression<N>
  | {
      readonly kind: "operator";
      readonly operator: string;
      readonly operands: readonly N[];
    }
  | {
      readonly kind: "conditional";
      readonly condition: N;
      readonly whenTrue: N;
      readonly whenFalse: N;
    }
  | { readonly kind: "function"; readonly node: N }
  | { readonly kind: "opaque" };

export interface Declaration<N> {
  readonly name: string;
  readonly value: N | null;
  /**
   * The entries that lead from `value` to what the name gets, outermost
   * first, when a pattern takes it apart: "1" for `key` in `first, key = args`.
   */
  readonly takes?: readonly string[];
  /**
   * The value a pattern takes apart for a name that no entry of it is
   * known for, such as `AREA` in `const { AREA = "x" } = process.env`.
   * `value` is null then.
   */
  readonly takenFrom?: N | null;
  /** The name in the source, which `writesBehind` lists the write by. Left out when `value` is null, and then a read asks what the write gave. */
  readonly at?: N;
  /** As for a name that's read. */
  readonly variable?: string;
}

export type Statement<N> =
  | { readonly kind: "declare"; readonly bindings: readonly Declaration<N>[] }
  | {
      readonly kind: "assign";
      readonly target: N;
      /** The binary operator of a compound assignment (`+` for `+=`), or null. */
      readonly operator: string | null;
      readonly value: N;
      /** The function gives back what is assigned, as Ruby does for a last line `@url ||= read_url`. */
      readonly isResult?: boolean;
      /** The value changes where it is, as Ruby's `path << "/a"` does, so `writesBehind` never lists this. */
      readonly inPlace?: true;
    }
  | { readonly kind: "expression"; readonly value: N }
  | {
      readonly kind: "branch";
      readonly condition: N | null;
      readonly arms: readonly (readonly N[])[];
    }
  | { readonly kind: "loop"; readonly body: readonly N[] }
  | { readonly kind: "return"; readonly value: N | null }
  /**
   * A throw. It ends the statement list it is in, and the run goes on in
   * the handlers around it that may take it. One nothing in the function
   * catches gives the function no value.
   */
  | { readonly kind: "throw" }
  | { readonly kind: "block"; readonly body: readonly N[] }
  | Try<N>
  | { readonly kind: "opaque" };

export interface Try<N> {
  readonly kind: "try";
  readonly steps: readonly N[];
  readonly handlers: readonly Handler<N>[];
  /** Runs when nothing failed. The handlers don't cover it. */
  readonly otherwise: readonly N[];
  /** Runs however the rest ended. A `return` in it wins over an earlier one. */
  readonly cleanup: readonly N[];
}

export interface Handler<N> {
  readonly takes: Takes<N>;
  /** The first of them gives the error its name, where the handler has one. */
  readonly steps: readonly N[];
}

/** Every list of statements a try may run, in the order they are written. */
export function listsOfTry<N>(shape: Try<N>): readonly (readonly N[])[] {
  return [
    shape.steps,
    ...shape.handlers.map(({ steps }) => steps),
    shape.otherwise,
    shape.cleanup,
  ];
}

/** Every list of statements directly inside a statement. */
export function listsIn<N>(shape: Statement<N>): readonly (readonly N[])[] {
  if (shape.kind === "branch") {
    return shape.arms;
  }
  if (shape.kind === "try") {
    return listsOfTry(shape);
  }
  return shape.kind === "loop" || shape.kind === "block" ? [shape.body] : [];
}

/** Which errors a handler takes. */
export type Takes<N> =
  | { readonly kind: "every" }
  | { readonly kind: "classes"; readonly classes: readonly N[] };

/** Whether a handler takes an error. */
export type Catching = "yes" | "maybe" | "no";

/**
 * What in a statement may fail. A read of a field seldom does, so a
 * handler only starts from one when the steps have no call.
 */
export type Failing = "call" | "read";

/** A function's parameters and body, ready to inline or to walk. */
export interface FunctionShape<N> {
  readonly parameters: readonly Parameter<N>[];
  readonly body: FunctionBody<N>;
  /**
   * What a call passes by name arrives as one record after the other
   * arguments, as in a Ruby method that declares no keyword.
   */
  readonly namesArriveTogether?: true;
}

/** The position of a parameter that a call can only fill by name. */
export const BY_NAME_ONLY = Number.NaN;

/** A parameter and the expression it takes when a call leaves it out, if any. */
export interface Parameter<N> {
  readonly name: string;
  readonly default: N | null;
  /** The node `writesBehind` lists the parameter by. Without it, a read that may have what a caller passed is never one the run knows. */
  readonly at?: N;
  /**
   * The position of the argument that fills the name. Counting list
   * entries gives the wrong position for two reasons: every name a
   * destructured parameter binds shares one argument, and a parameter
   * the lowering dropped for lack of a path still uses up a position. One
   * below zero counts back from the last argument, for a parameter
   * written after the one that takes the rest.
   */
  readonly position: number;
  /**
   * The parameter takes every argument that is left: a list of the ones
   * from its position on, or a record of the ones passed by a name that
   * no other parameter has.
   */
  readonly rest?: "byPosition" | "byName";
  /** A call can't fill it by name, as in Ruby for a parameter that isn't a keyword. */
  readonly byPositionOnly?: true;
  /**
   * The properties to read off that argument, outermost first, for a
   * name a destructured parameter binds. A plain name takes the
   * argument itself.
   */
  readonly path?: readonly string[];
  /**
   * The default the whole pattern takes, as in `{ a, b } = {}`. A call
   * that leaves the argument out has `path` read off this instead.
   */
  readonly patternDefault?: N;
}

export function parameter<N>(
  name: string,
  fallback: N | null = null,
  position = 0,
): Parameter<N> {
  return { name, default: fallback, position };
}

export type FunctionBody<N> = readonly N[] | { readonly expression: N };

/** The expression an arrow function returns directly, or null for a block body. */
export function expressionBodyOf<N>(body: FunctionBody<N>): N | null {
  return "expression" in body ? body.expression : null;
}

/** The statements of a block body; an expression body has none. */
export function statementsOf<N>(body: FunctionBody<N>): readonly N[] {
  return "expression" in body ? [] : body;
}

/**
 * Where a node is in its enclosing function or module: the root, and
 * the statements from the root's body down to the one containing it.
 */
export interface Site<N> {
  readonly root: N;
  readonly path: readonly N[];
}

/**
 * Where a function declared at `site` may be called: after every other
 * statement around it, since `function load() { ... }` runs nothing itself.
 */
export function siteOfItsCalls<N>(
  site: Site<N>,
  around: FunctionShape<N> | null,
): Site<N> {
  const last = around === null ? undefined : statementsOf(around.body).at(-1);
  return last === undefined ? site : { root: site.root, path: [last] };
}

/** Where a read of a name may have got its value. */
export interface WritesBehind<N> {
  /** The name at each write that may be the last one before the read, a nested function's included. */
  readonly writes: readonly N[];
  /** Where a function declares the name, when a read may also have what a caller passed. `writtenTo` gives this what the callers pass. */
  readonly parameter: N | null;
}

/** A name that a pattern gives a default, as `TENANT` in `const { TENANT = "sales" } = process.env`. */
export interface PatternDefault<N> {
  /** The object that the pattern takes apart, or null when it's part of a larger pattern. */
  readonly from: N | null;
  /** The property that the name takes, or null for one that the source computes. */
  readonly field: string | null;
}

export interface Lowering<N> {
  expression(node: N): Expression<N>;
  statement(node: N): Statement<N>;
  /** Null for a node that is not inside any function or module body. */
  siteOf(node: N): Site<N> | null;
  /** The body of a function node, or of a module. */
  functionOf(node: N): FunctionShape<N> | null;
  /**
   * The expression a name resolves to, through imports and re-exports.
   * Given a site, it returns the expression only when the receiver
   * behind the name was created at that site.
   */
  writtenTo(node: N, site?: string): N | null;
  /**
   * The writes a read may have its value from, for a name written more
   * than once. The run takes the value it has for the name when it went
   * through each of these, and asks `writtenTo` otherwise. Null for a
   * name with one write, and for one nothing is known about.
   */
  writesBehind?(read: N): WritesBehind<N> | null;
  /**
   * The function or module a name belongs to, or null when that isn't
   * known. Without it, a run takes the nearest scope around the read
   * that has a value for a name with this text.
   */
  ownerOf?(read: N): N | null;
  /** Whether `writtenTo` without a site went through a parameter, so that it gives what some call passed. */
  isTakenFromCaller?(node: N): boolean;
  /**
   * The default behind a read, when its name comes out of a pattern.
   * `writtenTo` gives the default whenever nothing else is found, so the
   * engine looks at `from` to see whether the field could still be set.
   * A language with no such patterns leaves this out.
   */
  defaultBehind?(node: N): PatternDefault<N> | null;
  /** The function a callee resolves to, through wrappers and barrels. */
  callable(node: N): N | null;
  /** Whether a function nested in `root` writes to, or calls a method on, `name`. */
  mutatedInNestedFunction(root: N, name: string): boolean;
  /**
   * Whether every write to `name` in `root` is one the engine follows.
   * `root` binds it exactly once, as one of its own parameters or with
   * a declaration or assignment the lowering expresses, and every other
   * write is an assignment statement of `root` the engine reaches in
   * order: none is in a loop, in a function nested in `root`, or where
   * the lowering leaves a statement opaque. A sound evaluator reads any
   * other name as a hole, and every name as one when the lowering leaves
   * this out.
   */
  followsWrites?(root: N, name: string): boolean;
  /**
   * What in `stmt` itself may fail, or null when nothing can. The
   * statements inside it are asked about one by one, and a function in
   * it runs later. Left out, only a throw gets to a handler.
   */
  failsAt?(stmt: N): Failing | null;
  /**
   * Whether a handler for `classes` takes what `thrown` throws. `thrown`
   * is null for an error a call gave, whose class nothing says. Left
   * out, a handler for classes may take any error.
   */
  catches?(thrown: N | null, classes: readonly N[]): Catching;
  /**
   * The names `stmt` uses in a way that may change the object behind
   * them, or give it to something that could change it later. The
   * statements inside a branch, a loop or a block are asked about one by
   * one. A sound evaluator widens what each name refers to around the
   * statement. A language whose conditions don't depend on what is in an
   * object leaves this out.
   */
  escapingNames?(stmt: N): readonly string[];
  /**
   * Whether a call the engine can't follow only reads what it is given,
   * as a pack says of a request library's calls. The engine then lets
   * each argument keep what it contains, where it would otherwise take
   * every object the call can reach as changed. Left out, no call does.
   */
  leavesArgumentsAlone?(call: N): boolean;
  /**
   * The fields a spread suss couldn't read may set, from the declared
   * type of what it spreads, or null when there is no type to read or
   * the type allows any field. Left out, every spread may set any field.
   */
  fieldsSpreadMaySet?(spread: N): ReadonlySet<string> | null;
  /**
   * What `key` with this value is as the key of a record, so that `1` and
   * `"1"` are two keys. Undefined when the source doesn't say. A language
   * that takes one for the other, as JavaScript does, leaves this out.
   */
  keyKindOf?(key: N, value: Value): KeyKind | undefined;
  /**
   * Set where reading a key that a record doesn't have raises an error, as
   * it does in Python, so the read has no value. Left out, it gives the
   * language's missing value.
   */
  readonly raisesOnMissingKey?: boolean;
  /** The names a function reads from its enclosing scopes. */
  freeNamesOf(fn: N): readonly string[];
  /** The name to give a hole that replaces this expression. */
  holeNameOf(node: N): string;
  /**
   * Whether this expression is the program's environment, `process.env`
   * or `ENV`, or something read off it, as a question the engine keeps
   * with the hole. Null when it can't be either. The question is asked
   * only for a hole in a request's path, so it may follow names.
   */
  mayBeEnvironment?(node: N): (() => boolean) | null;
  /**
   * What the declared type of a name or member read limits it to, for
   * one nothing in the source writes a value for, such as a parameter
   * typed as a string literal union. Null when the type does not narrow
   * the value to a few literals. A language with no declared types
   * leaves it out.
   */
  declaredValueOf?(node: N): Value | null;
  /**
   * One key per node, for a parser that returns a fresh object on
   * every read of the same node. The engine compares and memoizes nodes
   * by this key. Left out, the node itself is the key.
   */
  idOf?(node: N): unknown;
  /**
   * The language's rule for which values count as true in a condition.
   * The engine settles a branch or a `?:` with it, so each language
   * states its own and the engine never decides.
   */
  readonly truthiness: Truthiness;
  /** What a template of the language writes for a number, a boolean or a missing value. */
  readonly constantText: ConstantText;
  readonly rows: readonly Row[];
  /**
   * What a branch statement or a `?:` in `root` tests, for a run that
   * takes one of its arms. Null leaves the fork joined, as for a `switch`
   * whose clauses fall into each other, whose arms the lowering does not
   * write apart. A language that leaves this out never has a fork taken.
   */
  forkTest?(fork: N, root: N): ForkTest | null;
  /** How to count what the lowering reads. A cache that keeps no account of it leaves this out. */
  readonly reads?: ReadCounter;
}

/** What a fork tests, as `Lowering.forkTest` says it. */
export interface ForkTest {
  /**
   * The same for two forks that test the same thing: the condition's
   * source text, with one leading negation taken off. A fork with more
   * than two arms has a key of its own, and so does a condition with a
   * call in it or one that reads a name `root` writes more than once,
   * since two forks with that text may test different values.
   */
  readonly key: string;
  /** Whether the condition was negated, so the key's first arm is this fork's second. */
  readonly negated: boolean;
  /** The names the condition reads. */
  readonly reads: readonly string[];
}

export interface CallInput {
  /** The receiver's content, with a `ref` already followed into the heap. */
  readonly receiver: Value | null;
  /** Arguments as written; an array or record argument is a `ref`. */
  readonly args: readonly Value[];
  /** Keyword arguments by name, in a language that has them. */
  readonly named?: ReadonlyMap<string, Value>;
  /**
   * False when the call may pass more than `args` and `named` show: a
   * splat suss couldn't read, or something the lowering left out.
   */
  readonly complete?: boolean;
  /** The content behind a `ref`, for a row that copies rather than aliases. */
  contentOf(value: Value): Value;
  /**
   * What the function written as the argument at `position` returns when
   * the row calls it with `given`, as `filter` calls it with an element.
   * Null for an argument that isn't a function the engine can run.
   */
  returnedBy?(position: number, given: readonly Value[]): Value | null;
}

export interface CallOutput {
  /** `"receiver"` hands back the receiver itself, so a chain keeps its identity. */
  readonly result: Value | "receiver";
  /** The receiver's new content, when the call changed it in place. */
  readonly receiver?: Value;
}

export type Row =
  | {
      readonly kind: "operator";
      readonly operator: string;
      readonly arity: number;
      /** Operands as written; an array or record operand is a `ref`, read through `contentOf`. */
      readonly apply: (
        operands: readonly Value[],
        contentOf: (value: Value) => Value,
      ) => Value;
    }
  | {
      readonly kind: "method";
      readonly method: string;
      readonly on: Value["kind"] | "any";
      /** The call changes its receiver in place, as a list's `append` does, rather than only reading it. */
      readonly writes?: true;
      readonly apply: (input: CallInput) => CallOutput;
    }
  | {
      readonly kind: "callee";
      readonly origin: Origin;
      readonly constructs?: boolean;
      readonly apply: (input: CallInput) => CallOutput;
    };

/**
 * The methods the rows model only as reads, which leave their receiver
 * as it was. A method with a writing row on any kind of value is left
 * out, so a call to it on a name counts as a write to the name.
 */
export function readingMethods(rows: readonly Row[]): Set<string> {
  const methods = rows.flatMap((row) => (row.kind === "method" ? [row] : []));
  const writing = new Set(
    methods.flatMap((row) => (row.writes === true ? [row.method] : [])),
  );
  return new Set(
    methods.flatMap((row) => (writing.has(row.method) ? [] : [row.method])),
  );
}
