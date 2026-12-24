/**
 * One body for each function, class and file, the same for every language.
 *
 * An adapter makes it from the syntax of one file and asks nobody else.
 * Shared code reads everything from it. Steps run in the order they are
 * listed. An expression only reads and calls, and its parts run in the
 * order its type lists them. Wherever a language runs them in another
 * order, or skips one, the adapter writes the parts out as steps before
 * the statement. The README beside this file has examples.
 */

/** The number an adapter gives everything, until shared code counts. */
export const NOT_COUNTED = -1;

/** Every step, every expression and every part of one has a number and a place. */
export interface Place {
  /**
   * Its number in the body, in the order the body runs. The adapter writes
   * `NOT_COUNTED`, and shared code counts. What's in an inner body doesn't
   * count, so an edit there or a comment changes no number.
   */
  readonly number: number;
  /** Where it's written, as offsets into the file, to print lines and text. No fact may contain them. */
  readonly start: number;
  readonly end: number;
}

export interface StepPlace extends Place {
  /** False for a step nobody wrote. It has the place of the syntax it's from. */
  readonly isWritten: boolean;
}

/** `src/orders.ts#sendAll:17`, for a step or an expression. */
export function keyOfPlace({ key }: Body, { number }: Place): string {
  return `${key}:${number}`;
}

/** `src/orders.ts#sendAll/url`, or null for a variable the file can't place, which nothing can be said about. */
export function keyOfVariable({
  name,
  declaredBy,
  nth,
}: Variable): string | null {
  if (declaredBy === "unknown") {
    return null;
  }
  const around = declaredBy === "outside" ? "" : declaredBy.key;
  return `${around}/${counted(name === null ? "" : inKey(name), nth)}`;
}

/** A word in one of the languages, with what Ruby and a private field put around it. */
const WORD = /^(?:#|@{1,2})?[\p{ID_Start}_$][\p{ID_Continue}$]*[?!=]?$/u;

/**
 * How a name from the source is written in a key. Anything but a word is
 * quoted, since `rows["a>b"]` would otherwise get the key of a `b` in `rows.a`.
 */
export function inKey(name: string): string {
  return WORD.test(name) ? name : JSON.stringify(name);
}

/** The name, with `~1` for the second one of it. */
export function counted(name: string, nth: number): string {
  return nth === 0 ? name : `${name}~${nth}`;
}

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

/** What runs when a function is called, a class is made or a file is loaded. */
export interface Body {
  readonly kind: "function" | "class" | "file";
  /** The file and the names around it: `src/orders.ts#OrderService>reserve`. The README says which name a callback has. */
  readonly key: string;
  readonly startsAt: number;
  /** The body this one is written in, or null for a file. */
  readonly around: Body | null;
  readonly parameters: readonly Parameter[];
  /** `this` or `self`, where the language passes it apart from the parameters. An arrow function reads the one of the body around it. */
  readonly receiver: Variable | null;
  /** Whether one list passed to it fills several parameters, as in a Ruby block. */
  readonly takesListApart: boolean;
  /**
   * When the steps start: at the call, once somebody waits for what the
   * call gave (Python, Rust), or once somebody asks for the first value
   * that a generator gives out.
   */
  readonly starts: "atTheCall" | "whenWaitedFor" | "whenAskedForAValue";
  /** Whether a call gives something to wait for. */
  readonly isAsync: boolean;
  /** The type the source writes for what it gives back. See `Parameter.type`. */
  readonly returnType: Expression | null;
  readonly steps: Steps;
}

export type Steps = readonly Step[];

/** One variable, compared with `===` inside a file. `keyOfVariable` gives what facts write down. */
export interface Variable {
  /** Null for one nobody wrote. */
  readonly name: string | null;
  /**
   * The body that declares it. `outside` when nothing in the file does, and
   * `unknown` when the file can't say, as inside JavaScript's `with`.
   */
  readonly declaredBy: Body | "outside" | "unknown";
  /** 0 for the first one with its name in the body, in the order of the source. `let url` in an inner block is another one. Shared code counts. */
  readonly nth: number;
  /** Whether a class body makes it a member. In Ruby `LIMIT = 3` does, and `count = 1` is only a local. */
  readonly isMember: boolean;
}

export interface Parameter {
  /** For a pattern, `{ queue }`, a variable nobody wrote, which the first steps take apart. */
  readonly variable: Variable;
  readonly takes:
    | "position"
    | "name"
    | "positionOrName"
    | "otherPositions"
    | "otherNames"
    | "block";
  /** Which argument fills it, or null when its place in the call doesn't say. */
  readonly position: number | null;
  /** The type the source writes, in Python, where it's an expression that runs. TypeScript's stay with the type checker. */
  readonly type: Expression | null;
  /** `@Body()` in `create(@Body() order)`. */
  readonly decorators: readonly Expression[];
}

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------

export type Step =
  | Declare
  | Write
  | Unset
  | Run
  | If
  | Switch
  | Loop
  | Block
  | Leave
  | Return
  | Throw
  | Try
  | GiveOut
  | UnknownStep;

/** From here on the variable is a new one, without a value. In a loop that's once for each round. */
export interface Declare extends StepPlace {
  readonly kind: "declare";
  readonly variable: Variable;
  /** See `Parameter.type`. */
  readonly type: Expression | null;
}

/** The value runs first, and then the object and the key of `to`. */
export interface Write extends StepPlace {
  readonly kind: "write";
  readonly to: Target;
  readonly value: Expression;
  /** Whether it changes the value itself, for everybody who has it. `rows += [2]` does in Python when `rows` is a list. */
  readonly changesValue: boolean;
}

/** Takes a value away, as `del x`, `delete row.id` and the end of `except KeyError as e` do. */
export interface Unset extends StepPlace {
  readonly kind: "unset";
  readonly what: Target;
}

/** `Behind` is what a pointer refers to, as in `*total = 1`. */
export type Target = Read | Member | Element | NextPlace | Behind;

/** One more element of a list or a set, for a comprehension. */
export interface NextPlace extends Place {
  readonly kind: "nextPlace";
  readonly of: Expression;
}

/** Runs an expression whose value nobody uses. */
export interface Run extends StepPlace {
  readonly kind: "run";
  readonly value: Expression;
}

/** When nobody wrote it, its place is the expression it's from, so a summary can print that as one condition. */
export interface If extends StepPlace {
  readonly kind: "if";
  readonly test: Test;
  readonly steps: Steps;
  readonly otherwise: Steps;
}

/** `switch`, `case`, `match` and Go's `select`. The first arm that fits runs. */
export interface Switch extends StepPlace {
  readonly kind: "switch";
  readonly arms: readonly Arm[];
}

export interface Arm extends Place {
  /** Steps the test needs. They run when no arm before this one fitted. */
  readonly before: Steps;
  /** Null for the arm that takes whatever is left, wherever it's written. */
  readonly test: Test | null;
  /** What a pattern gives its names. They keep it when the guard says no. */
  readonly takes: Steps;
  readonly guard: Test | null;
  readonly steps: Steps;
  /** Whether it goes on into the next arm's steps. */
  readonly falls: boolean;
}

/**
 * Any number of rounds. What runs once, such as `let i = 0`, comes before
 * it. `break` leaves a `Block` around it, and `continue` one around its
 * steps. A loop's `else` comes after it, inside the block `break` leaves.
 */
export interface Loop extends StepPlace {
  readonly kind: "loop";
  /** The collection, read once before the first round, or null. `Item` is what a round gets from it. */
  readonly over: Expression | null;
  /** Null when it goes on until something leaves it or the collection ends. */
  readonly test: Test | null;
  readonly testsLast: boolean;
  readonly steps: Steps;
  /** `i++` in a `for`. It runs after each round, `continue` or not. */
  readonly next: Steps;
}

/** Steps that a `Leave` can jump to the end of. */
export interface Block extends StepPlace {
  readonly kind: "block";
  readonly steps: Steps;
}

export interface Leave extends StepPlace {
  readonly kind: "leave";
  /** It can belong to the body around this one, as for `break` in a Ruby block. */
  readonly block: Block;
}

/** Every path through a body ends in a return, a throw or a leave, written or not. */
export interface Return extends StepPlace {
  readonly kind: "return";
  /** Go gives several. Everywhere else it's one. */
  readonly values: readonly Expression[];
  /** Go's named results, read once the calls that run at the end are done. `values` is then empty. */
  readonly results: readonly Variable[];
  /** The body whose run ends. In a Ruby block `return` ends the method, and `next` ends the block. */
  readonly from: Body;
}

export interface Throw extends StepPlace {
  readonly kind: "throw";
  readonly value: Expression;
  /** `e` in `raise NotFound() from e`. */
  readonly cause: Expression | null;
}

export interface Try extends StepPlace {
  readonly kind: "try";
  readonly steps: Steps;
  readonly handlers: readonly Handler[];
  /** Runs when nothing failed. The handlers don't cover it. */
  readonly otherwise: Steps;
  /** Runs however the rest ended. A `return` in it wins over an earlier one. */
  readonly cleanup: Steps;
}

export interface Handler extends Place {
  readonly takes: Takes;
  /** The first of them gives the error its name, from `Caught`. */
  readonly steps: Steps;
}

/** Which errors a handler takes. For `with suppress(KeyError):` an object decides. */
export type Takes =
  | { readonly kind: "every" }
  | { readonly kind: "classes"; readonly classes: readonly Expression[] }
  | { readonly kind: "decidedBy"; readonly object: Expression };

/** `yield x` in a generator. Ruby's `yield` is a call of the block. */
export interface GiveOut extends StepPlace {
  readonly kind: "giveOut";
  readonly value: Expression;
  /** Whether it gives out each element of the value, as `yield from rows` does. */
  readonly each: boolean;
  /** Gets what the caller sends back, when the source uses that. */
  readonly into: Variable | null;
}

/** Syntax the adapter doesn't know. Any of the steps may run, any number of times, and nothing before is hidden. */
export interface UnknownStep extends StepPlace {
  readonly kind: "unknown";
  readonly steps: Steps;
}

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

export type Expression =
  | Literal
  | Template
  | Read
  | Member
  | Element
  | Super
  | Behind
  | Reference
  | Part
  | Item
  | List
  | RecordValue
  | Rest
  | Call
  | Operator
  | TestValue
  | Wait
  | FunctionValue
  | ClassValue
  | Imported
  | Caught
  | UnknownExpression;

export interface Literal extends Place {
  readonly kind: "literal";
  /** `nothing` is `null`, `None` or `nil`. In Ruby `:paid` is a symbol, and not equal to the text `"paid"`. */
  readonly is:
    | "text"
    | "symbol"
    | "number"
    | "pattern"
    | "boolean"
    | "nothing"
    | "undefined";
  /** The text without its quotes, a number in decimal with all its digits, a pattern as written, or `true`. */
  readonly text: string;
}

export interface Template extends Place {
  readonly kind: "template";
  readonly is: "text" | "symbol" | "pattern";
  readonly parts: readonly (string | Expression)[];
}

export interface Read extends Place {
  readonly kind: "read";
  readonly variable: Variable;
}

/** `order.id` */
export interface Member extends Place {
  readonly kind: "member";
  readonly object: Expression;
  readonly name: string;
}

/** `rows[at]` */
export interface Element extends Place {
  readonly kind: "element";
  readonly object: Expression;
  readonly index: Expression;
}

/** The receiver, with its members looked up in the classes after one. JavaScript's `super(id)` calls it. */
export interface Super extends Place {
  readonly kind: "super";
  /** `Mid` in `super(Mid, self)`, or null for the class around it. */
  readonly after: Expression | null;
}

/** `&body` in Go and `&mut body` in Rust. Whoever gets it can write what it refers to. */
export interface Reference extends Place {
  readonly kind: "reference";
  readonly to: Target;
}

/** `*body` */
export interface Behind extends Place {
  readonly kind: "behind";
  readonly reference: Expression;
}

/** What a Rust variant contains: `0` of `Some(user)`, or `id` of `Paid { id }`. */
export interface Part extends Place {
  readonly kind: "part";
  readonly of: Expression;
  readonly at: string | number;
}

/** What a round gets from the collection of the nearest loop. */
export interface Item extends Place {
  readonly kind: "item";
  /** Whether it's the key, as in `for (const key in row)`. */
  readonly isKey: boolean;
}

export interface List extends Place {
  readonly kind: "list";
  readonly is: "list" | "tuple" | "set";
  readonly items: readonly (Expression | Spread)[];
}

export interface RecordValue extends Place {
  readonly kind: "record";
  readonly fields: readonly (Field | Spread)[];
}

export interface Field extends Place {
  readonly kind: "field";
  /** A string is a plain text. Ruby's `{ id: 1 }` has a symbol there, which is a `Literal`. */
  readonly key: string | Expression;
  readonly value: Expression;
}

export interface Spread extends Place {
  readonly kind: "spread";
  readonly value: Expression;
}

/** What a pattern leaves of an object: its other fields, or its elements without some at the start and at the end. */
export interface Rest extends Place {
  readonly kind: "rest";
  readonly of: Expression;
  readonly without:
    | { readonly keys: readonly (string | Expression)[] }
    | { readonly atTheStart: number; readonly atTheEnd: number };
}

/** The callee's object runs first, then the arguments in order, and then the call. */
export interface Call extends Place {
  readonly kind: "call";
  readonly callee: Expression;
  readonly args: readonly Argument[];
  readonly constructs: boolean;
  /** Its parts always run now. Go's `defer` runs the call when the function ends, and `go` runs it beside what comes after. */
  readonly runs: "now" | "atTheEnd" | "separately";
  /** How the source writes it. A decorator and a JSX element are calls too. */
  readonly writtenAs: "call" | "decorator" | "element" | "template";
}

export interface Argument extends Place {
  readonly kind: "position" | "name" | "list" | "names" | "block";
  /** For the kind `name`, and null for the others. */
  readonly name: string | null;
  readonly value: Expression;
}

/** An operator that runs all its operands. */
export interface Operator extends Place {
  readonly kind: "operator";
  readonly operator: string;
  readonly operands: readonly Expression[];
}

/** Whether a test comes out true, as in `const found = row !== null`. */
export interface TestValue extends Place {
  readonly kind: "test";
  readonly test: Test;
}

/** `await x`. An error of `x` is thrown here, and other code can run in the meantime. */
export interface Wait extends Place {
  readonly kind: "wait";
  readonly for: Expression;
}

/**
 * Which variables of the bodies around it a function or a class uses, or
 * something in it does. Known before the steps of its body are made, so
 * nobody has to make them to find out that it writes a variable.
 */
export interface Captures {
  readonly reads: readonly Variable[];
  readonly writes: readonly Variable[];
}

export interface FunctionValue extends Place, Captures {
  readonly kind: "function";
  readonly body: Body;
  /** A getter runs when its name is read, and a setter when it's written. */
  readonly runsOn: "call" | "read" | "write";
}

/** Its body writes the class's own members. A field's first value is a step of the constructor. */
export interface ClassValue extends Place, Captures {
  readonly kind: "class";
  readonly bases: readonly Expression[];
  /** For one that adds to a class, which it also makes when there's none yet. Null for a new class. */
  readonly opens: Opens | null;
  readonly body: Body;
}

export interface Opens {
  readonly value: Expression;
  /** Whether it's the object's own class, as in Ruby's `class << self`. */
  readonly ownClass: boolean;
}

/** What an import gives a name. */
export interface Imported extends Place {
  readonly kind: "import";
  readonly from: string;
  /** Null for the whole module. */
  readonly name: string | null;
}

/** The error that the handler or the call at the end is looking at, or nothing when there is none. */
export interface Caught extends Place {
  readonly kind: "caught";
  /** Whether reading it stops the error, as Go's `recover()` does. */
  readonly stops: boolean;
}

/** An expression the adapter doesn't read. Any of its parts may run. */
export interface UnknownExpression extends Place {
  readonly kind: "unknown";
  readonly parts: readonly Expression[];
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

/**
 * What decides a branch. Anything that isn't in this list is `isTrue` of
 * an expression. Which values count as true, what is empty, and whether
 * `undefined` counts as left out stay with the language.
 */
export type Test =
  | IsTrue
  | IsNothing
  | IsLeftOut
  | IsEmpty
  | IsEqual
  | Compare
  | IsOneOf
  | IsIn
  | IsA
  | IsVariant
  | Fits
  | HasKey
  | Not
  | Every
  | Some
  | Either;

export interface IsTrue extends Place {
  readonly kind: "isTrue";
  readonly of: Expression;
}

/** `x == null`, `x is None`, `x.nil?` and `x == nil`. */
export interface IsNothing extends Place {
  readonly kind: "isNothing";
  readonly of: Expression;
}

export interface IsLeftOut extends Place {
  readonly kind: "isLeftOut";
  readonly of: Variable;
}

export interface IsEmpty extends Place {
  readonly kind: "isEmpty";
  readonly of: Expression;
}

export interface IsEqual extends Place {
  readonly kind: "isEqual";
  readonly of: Expression;
  readonly to: Expression;
}

export interface Compare extends Place {
  readonly kind: "compare";
  readonly operator: "<" | "<=" | ">" | ">=";
  readonly of: Expression;
  readonly to: Expression;
}

/** `status in (200, 201)` */
export interface IsOneOf extends Place {
  readonly kind: "isOneOf";
  readonly of: Expression;
  readonly values: readonly Expression[];
}

/** `key in rows`, where the collection decides whether that's a key, an element or a part of a text. */
export interface IsIn extends Place {
  readonly kind: "isIn";
  readonly of: Expression;
  readonly collection: Expression;
}

/** `instanceof`, `isinstance`, `is_a?`, and `typeof x === "string"` with the text as the class. */
export interface IsA extends Place {
  readonly kind: "isA";
  readonly of: Expression;
  readonly classes: readonly Expression[];
}

/** Whether a Rust value is `Some`, `Err` or another variant. */
export interface IsVariant extends Place {
  readonly kind: "isVariant";
  readonly of: Expression;
  readonly variant: Expression;
}

/** `when PAID` in Ruby, where `PAID` may be a class, a text, a range, a pattern or a lambda. The rules find out which. */
export interface Fits extends Place {
  readonly kind: "fits";
  readonly of: Expression;
  readonly pattern: Expression;
}

/** `"id" in row` in TypeScript and `row.key?(:id)`. */
export interface HasKey extends Place {
  readonly kind: "hasKey";
  readonly of: Expression;
  readonly key: Expression;
}

export interface Not extends Place {
  readonly kind: "not";
  readonly test: Test;
}

/** `a && b`, where the parts after the first only read. One with a call in it is written out before. */
export interface Every extends Place {
  readonly kind: "every";
  readonly tests: readonly Test[];
}

/** `a || b`, in the same way. */
export interface Some extends Place {
  readonly kind: "some";
  readonly tests: readonly Test[];
}

/** Nothing in the source says how it comes out, as for the arms of Go's `select`. */
export interface Either extends Place {
  readonly kind: "either";
}
