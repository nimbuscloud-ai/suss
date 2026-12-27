/**
 * The language-neutral form the path engine walks: statement kind, condition
 * handle, children, and exit kind. Each language's adapter lowers its own AST
 * into this, and the path enumeration never touches a language-specific node
 * again.
 *
 * The `Cond` type parameter is the language's own handle for a condition
 * expression (a ts-morph Expression in TypeScript, a tree-sitter node in
 * Python and Ruby). The engine passes it through untouched for a caller
 * to parse afterwards, and never looks inside it.
 */

/** Where a condition came from, in terms of what that branch's body does. */
export type ConditionSource =
  | "explicit"
  | "earlyReturn"
  | "earlyThrow"
  | "catchBlock";

/** Whether a statement's own subtree leaves the unit by returning or throwing. A throw anywhere beats a return anywhere. Never set for break or continue. */
export type ExitKind = "return" | "throw" | null;

/**
 * A test the engine passes through without looking inside: its display text
 * plus the language's own expression handle. The handle is null for a
 * synthetic condition, such as a loop's "some iteration of" marker.
 */
export interface ConditionHandle<Cond> {
  readonly sourceText: string;
  readonly expression: Cond | null;
}

/** One condition attached to a caller-visible transition. */
export interface ConditionInfo<Cond> {
  readonly sourceText: string;
  readonly polarity: "positive" | "negative";
  readonly source: ConditionSource;
  readonly expression: Cond | null;
  /** For a `catch`, the lines of the try whose handler the path entered, since every catch prints the same. */
  readonly handlerOf?: LineRange;
}

/** A statement list: an if arm, a loop body, a try/catch/finally block. */
export type StatementBlock<Cond> = readonly StructuredStatement<Cond>[];

/**
 * One switch or match case group, already merged out of the language's own
 * grammar (TypeScript stacks several empty-bodied labels on top of the
 * clause that finally has a body, and the lowering step folds that
 * into one group with a joined condition). `condition` is null for the
 * default or wildcard group. `body` has any language-specific
 * statement that ends a fallthrough (a trailing break) already stripped
 * out, and `hasTrailingBreak` records whether one was there.
 */
export interface CaseGroup<Cond> {
  readonly condition: ConditionHandle<Cond> | null;
  readonly hasTrailingBreak: boolean;
  readonly body: StatementBlock<Cond>;
}

/**
 * The fields every lowered statement has, whichever construct it is.
 *
 * The lowering works `exitKind` out by scanning the statement's own
 * subtree for a return or a throw, skipping every nested function body.
 * The engine reads `lines` only to say which loop or try each terminal
 * is written in.
 *
 * `callbacks` is the bodies of the functions this statement passes to
 * calls it makes, when the language treats those as running for the
 * enclosing unit. The engine walks them on the same path as the
 * statement, so their branches are the unit's branches. Their `return`
 * does not leave the unit, so a path that ends inside one continues past
 * the statement. When a lowering leaves the field out, no callback bodies
 * are walked.
 */
export interface LoweredStatementParts<Cond> {
  readonly exitKind: ExitKind;
  readonly callbacks?: readonly StatementBlock<Cond>[];
  /** Functions the statement only stores, in a variable or a field. Nothing says when they run, so the unit can pass a mark in one, and its branches aren't the unit's. */
  readonly stored?: readonly StatementBlock<Cond>[];
  /** Functions the statement gives back. They run once the unit is done, so their branches aren't the unit's. */
  readonly later?: readonly StatementBlock<Cond>[];
  /**
   * The lines a loop or a try is written on, from its first line to the
   * end of its body. Without them, a branch cannot say which calls in a
   * loop may have run before its terminal.
   */
  readonly lines?: LineRange;
}

/** The first and the last line something is written on, counting from one. */
export interface LineRange {
  readonly start: number;
  readonly end: number;
}

/** A try whose handlers may catch a throw written in its body, and which of them. */
export interface CaughtIn {
  /** The `site` of the try. */
  readonly site: unknown;
  /** The handlers that may catch it, by their place in the try's `handlers`. */
  readonly handlers: readonly number[];
  /** Whether one of them surely catches it, so it goes no further out. */
  readonly surely: boolean;
  /** The lines in the try body the throw jumps over on its way to the handlers, when the language reads them. */
  readonly skipped?: LineRange;
}

/**
 * One statement in the unit's control flow, already lowered out of the
 * source language. `kind` says which construct it is, `condition` (where
 * one applies) is the opaque test, and the block and group fields are its
 * children. `LoweredStatementParts` describes the rest.
 */
export type StructuredStatement<Cond = unknown> =
  | (LoweredStatementParts<Cond> & {
      readonly kind: "if";
      readonly condition: ConditionHandle<Cond>;
      readonly thenBody: StatementBlock<Cond>;
      /** null when the source has no else/elif tail at all. */
      readonly elseBody: StatementBlock<Cond> | null;
    })
  | (LoweredStatementParts<Cond> & {
      readonly kind: "switch";
      /** Source order; at most one group has a null (default) condition. */
      readonly groups: readonly CaseGroup<Cond>[];
    })
  | (LoweredStatementParts<Cond> & {
      readonly kind: "loop";
      /** Display text for the loop header. The engine builds two synthetic conditions out of it: "some iteration of: ..." and "loop exited via ...: ...". */
      readonly condition: ConditionHandle<Cond>;
      readonly body: StatementBlock<Cond>;
      /**
       * Set for a loop without an end of its own, like `while True`. What
       * comes after it runs only when a `leave` jumps out to a block, or a
       * handler catches something.
       */
      readonly isEndless?: true;
    })
  | (LoweredStatementParts<Cond> & {
      readonly kind: "try";
      readonly tryBody: StatementBlock<Cond>;
      /**
       * One body per `catch`, `except` or `rescue`, in source order. One
       * of them runs, so each is walked from the start of the try. Empty
       * when the try only cleans up.
       */
      readonly handlers: readonly StatementBlock<Cond>[];
      /** What runs once the try body is done without raising. The handlers do not cover it. */
      readonly elseBody: StatementBlock<Cond> | null;
      /**
       * The lines each handler is written on, in the same order, and then
       * the else body's. One of them runs, and without the lines a branch
       * out of one cannot say that the calls in another did not.
       */
      readonly clauseLines?: readonly LineRange[];
      /**
       * What runs whichever way a path leaves the try. The engine walks it
       * when it may leave or contains one of the caller's terminals, and
       * an exit in it replaces the one that was on its way out.
       */
      readonly finallyBody: StatementBlock<Cond> | null;
      /** The language's own node for the try, which a throw's `caughtIn` refers to it by. */
      readonly site?: unknown;
      /**
       * Set when the try body starts with a throw into one of its handlers
       * and no other call runs before it. The handler then only gets the
       * path of that throw, and none for an error suss doesn't know about.
       */
      readonly throwsFirst?: true;
    })
  | (LoweredStatementParts<Cond> & {
      /** Statements that a `leave` can jump out of. The path goes on with what comes after them. */
      readonly kind: "block";
      readonly body: StatementBlock<Cond>;
      /** What a `leave` refers to the block by. */
      readonly site: unknown;
    })
  | (LoweredStatementParts<Cond> & {
      readonly kind: "exit";
      /** `quit` ends the process, so no handler and no cleanup around it runs. Its `exitKind` is `return`. */
      readonly exit:
        | "return"
        | "throw"
        | "quit"
        | "break"
        | "continue"
        | "leave";
      /**
       * For a `leave`, the `site` of the block it jumps out of. It's left
       * out when the path ends a round of a loop or the loop itself, since
       * the engine goes on after a loop however the loop ended.
       */
      readonly site?: unknown;
      /**
       * For a throw, the tries around it whose handlers may catch it,
       * innermost first. A path that ends here goes on into each handler
       * listed, with the conditions it had at the throw.
       */
      readonly caughtIn?: readonly CaughtIn[];
    })
  | (LoweredStatementParts<Cond> & {
      /** Anything else: expression statements, declarations, and any statement the enumeration does not branch on. */
      readonly kind: "opaque";
    });
