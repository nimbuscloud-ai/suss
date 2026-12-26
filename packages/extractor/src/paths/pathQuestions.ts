/**
 * What `statementsOfPaths` asks an adapter about a body.
 *
 * A body says what runs in which order, and not how a summary prints a
 * test, which function a library runs, or which call never comes back.
 * Those are the questions here. `Cond` is the adapter's own handle for a
 * condition, which the path engine gives back untouched.
 */

import type {
  Arm,
  Call,
  FunctionValue,
  Handler,
  If,
  Loop,
  Return,
  Throw,
  Try,
} from "@suss/resolution/body";
import type { ConditionHandle } from "./structuredStatement.js";

export interface PathQuestions<Cond> {
  /** The test of an `if`, the way the source writes it. */
  testOf(step: If): WrittenTest<Cond>;
  /**
   * Whether an `if` is a branch even when no path ends in it. Without this
   * method it's one when somebody wrote it. TypeScript's `a ? b : c` isn't,
   * and stays a part of the statement it's in.
   */
  isBranch?(step: If): boolean;
  /**
   * The test when both ways through a step are listed although neither ends
   * the path, as a client wants for its tests on a status. For a `return`
   * it's the value it gives back. Without this method nothing is split.
   */
  splitsOn?(step: If | Return): ConditionHandle<Cond> | null;
  /** The test of an arm, together with the empty arms before it that fall into it. */
  armTest(arm: Arm, stacked: readonly Arm[]): ConditionHandle<Cond>;
  /** The text a summary prints for a loop. */
  headerOf(loop: Loop): ConditionHandle<Cond>;
  /** How a call ends the path, or null for a call that comes back. */
  endingOf(call: Call): CallEnding<Cond> | null;
  /**
   * How the function runs, which is an argument or the callee of `call`, or
   * null when it doesn't run as a part of this body. `call` is null for a
   * function anywhere else.
   */
  runsOf(value: FunctionValue, call: Call | null): FunctionRuns<Cond> | null;
  /** Which paths get into a handler. Without this method it's `always`. */
  entersOn?(handler: Handler): EntersOn;
  /** Whether a handler takes what a step or a call throws. Nobody asks about one that takes every error. */
  catches(handler: Handler, thrown: Thrown): Catches;
  /** The errors that the object of a `with` throws in place of the ones it takes. */
  throwsInstead?(handler: Handler): readonly ErrorInstead[];
  /** What a caller knows a `try` by, or a call that stops errors. */
  siteOf(tried: Try | Call): unknown;
  /** The line an offset is on, counting from one. */
  lineOf(offset: number): number;
}

/** `unless paid` tests `paid`, and its steps run when that's false. */
export interface WrittenTest<Cond> {
  readonly condition: ConditionHandle<Cond>;
  readonly holdsInSteps: boolean;
}

export interface CallEnding<Cond> {
  /** `sys.exit()` throws. `quit` is for `os._exit()` and `process.exit()`, which run no cleanup. */
  readonly exit: "return" | "throw" | "quit";
  /** For a call that ends the path only sometimes, the condition on which it comes back. */
  readonly unless?: ConditionHandle<Cond>;
}

/** A `raise`, a call that throws, or what a function around one of them throws instead. */
export type Thrown = Throw | Call | ErrorInstead;

/** An error that another function throws in place of one it catches: a context manager around its `yield`, or a method around its block. It has to be the same object each time, because that's how `homeOfError` finds its statement. */
export interface ErrorInstead {
  readonly kind: "errorInstead";
  /** Which errors turn into this one. */
  readonly replaces: StopsErrors;
}

export type Catches = "surely" | "maybe" | "never";

/** `whenCaught` is for a handler that matters only when this body throws something to it. One that stops the errors of other functions too, as `suppress(KeyError)` does, is `always`. `whenStranded` is for an object that suss doesn't know: it stops errors when what comes after couldn't run otherwise. */
export type EntersOn = "always" | "whenCaught" | "whenStranded";

/** Whether a call or a function takes this error, so that it goes no further out. */
export type StopsErrors = (thrown: Thrown) => Catches;

/** What a call does with the errors of a function that it runs. */
export interface TakenErrors {
  /** The ones it stops. The path goes on after the call. */
  readonly stops?: StopsErrors;
  /** Which paths get past the call because it stopped one. Without this it's `whenCaught`. */
  readonly stopsOn?: Exclude<EntersOn, "whenStranded">;
  /** The ones it throws in place of others. */
  readonly throwsInstead?: readonly ErrorInstead[];
}

interface Rounds<Cond> extends TakenErrors {
  /** Ruby's `loop do` is `untilStopped`. Only a `break` or an error it stops gets a path past it. */
  readonly how: "anyNumberOfTimes" | "untilStopped";
  readonly header: ConditionHandle<Cond>;
}

interface OneRound<Cond> extends TakenErrors {
  readonly how: "once";
  /** For a call that may skip it, the test of whether it ran. */
  readonly when?: ConditionHandle<Cond>;
}

/** How a function runs that this body passes to a call. What it throws goes on into this body, unless it runs `aside`. Its `return` ends the body that the step says, in TypeScript always the function itself. */
export type FunctionRuns<Cond> =
  /** It keeps its errors to itself, as a callback of a promise does. */
  | { readonly how: "aside" }
  | Rounds<Cond>
  | OneRound<Cond>
  | {
      /** `respond_to do |format| ... end`, which runs one of the functions that its block lists. */
      readonly how: "oneOf";
      readonly arms: readonly FunctionArm<Cond>[];
      /** What runs when no arm fits. The library throws when there's nothing. */
      readonly otherwise: Pick<FunctionArm<Cond>, "body"> | null;
    };

export interface FunctionArm<Cond> {
  readonly test: ConditionHandle<Cond>;
  /** Null for an arm without a function, `format.html`. */
  readonly body: FunctionValue | null;
}
