/**
 * A small program in pieces a rewrite can move: how each object in it is
 * made, and what the program does with it. A rewrite reads only this, so
 * it works on a web framework's app, a database client and an environment
 * alike. The README says how to add a program.
 */

import type { Form, Placed } from "./forms.js";
import type { ExportForms, Import, Language, Parameter } from "./language.js";

/** What a program writes to reach each object, and to do the one thing it does with it. */
export interface Written {
  /** An expression for the object. */
  readonly ref: Readonly<Record<string, string>>;
  /** The use a rewrite moves, such as sending the 400. */
  readonly use: Readonly<Record<string, string>>;
}

/** The one thing a function of the program does with an object. */
export interface Usage {
  /** The function it's in, by its name in `Parts`. */
  readonly inside: string;
  /** The use, on whatever expression a rewrite reaches the object by. */
  readonly use: (ref: string) => string;
  /** What the use imports beside the object. */
  readonly imports?: readonly Import[];
  /** Whether the use has a value, so a helper returns it. */
  readonly gives: "a value" | "nothing";
  readonly isAwaited?: boolean;
  /** Other parameters the use needs, which a helper is passed too. */
  readonly alsoGiven?: readonly Parameter[];
  readonly method?: UsedMethod;
}

/** The method the use calls, for the rewrites that take it off its object first. */
export interface UsedMethod {
  readonly name: string;
  /** The use, given what goes in front of the arguments to call the method. */
  readonly use: (called: string) => string;
  /** The method tied to its object, when that isn't how the language usually writes it. Null when it can't be. */
  readonly bound?: ((ref: string) => string) | null;
  /** Whether it works without its object, so `const { get } = client` does too. */
  readonly isFree?: boolean;
}

interface Typed {
  /** The type a helper's parameter for the object is annotated with. */
  readonly type?: string;
  readonly typeImports?: readonly Import[];
}

interface Defined extends Typed {
  readonly name: string;
  /** What the definition imports. */
  readonly imports: readonly Import[];
  /** Other definitions this one mentions, which move to another file with it. */
  readonly needs?: readonly string[];
}

/** An object the program makes, once when the file loads or inside one of its functions. */
export interface MadeObject extends Defined {
  readonly kind: "made";
  readonly value: string;
  /** Whether `value` is a promise the file waits for. */
  readonly isAwaited?: boolean;
  /** The function that has `value` written out in it, such as a response. Otherwise the file defines the object by its name. */
  readonly madeIn?: string;
  /** Whether the file gives it to the library, such as a table of resolvers, instead of calling it. */
  readonly isPassedOn?: boolean;
  /** What a function does with it. Without this, the calls on it are in `Parts.uses`, or the function gives it away. */
  readonly usage?: Usage;
}

/** An object a function of the program has a new one of in every call, because the framework passes it or the function makes it. */
export interface GivenObject extends Typed {
  readonly kind: "given";
  readonly ref: string;
  /** What a field for it is called, when the last word of `ref` can't be one. */
  readonly name?: string;
  readonly usage: Usage;
}

/** A function whose body reaches the objects it is given or uses. */
export interface GivenFunction {
  readonly parameters: readonly Parameter[];
  readonly isAsync?: boolean;
  /** The statement that makes the function's own object, in front of what a rewrite adds. */
  readonly start?: string;
  readonly body: (written: Written) => string;
}

/** A handler, a middleware or an error handler. */
export interface FunctionObject extends Defined {
  readonly kind: "function";
  readonly func: GivenFunction;
  /** The body of a helper that takes the function as `other` and gives back one that calls it. */
  readonly wrapped?: string;
  readonly wrappedImports?: readonly Import[];
}

/** A definition only one framework has, such as a controller class. */
export interface CustomObject extends Defined {
  readonly kind: "custom";
  readonly text: (
    written: Written,
    name: string,
    /** Statements for the start of the method that uses the objects. */
    inside: readonly string[],
  ) => string;
}

/** An object whose framework has its own ways to reach it, such as a Rails action, which isn't a value. */
export interface ByHandObject {
  readonly kind: "by hand";
  /** What the direct program writes for it. */
  readonly ref: string;
  readonly forms: Readonly<Partial<Record<Form, Placed>>>;
}

export type SeedObject =
  | MadeObject
  | FunctionObject
  | CustomObject
  | GivenObject
  | ByHandObject;

interface CallParts {
  readonly method: string;
  /** The arguments, given an expression for the function the call takes. Null for a decorator without parentheses. */
  readonly args: (taken: string) => string | null;
  readonly imports?: readonly Import[];
}

/** A call on one of the objects, at the top of the file. */
export interface CallUse extends CallParts {
  readonly kind: "call";
  readonly on: string;
  /** The function the call takes, by its name in `Parts`. */
  readonly takes?: string;
  /** Whether a bound method is tried on this call. A framework has one that registers the route. */
  readonly isBoundable?: boolean;
  /** Whether the call is a decorator above the function. Otherwise the function is an argument. */
  readonly isDecorator?: boolean;
  /** What a decorator is written as for a function that a rewrite defines somewhere else. */
  readonly asCall?: CallParts;
}

/** An export that something outside the program finds by its name or its file. */
export interface ExportUse {
  readonly kind: "export";
  /** The function exported, by its name in `Parts`. */
  readonly object: string;
  readonly as: string;
  /** The file, when it isn't the main one. */
  readonly module?: string;
}

/** Any other statement. */
export interface StatementUse {
  readonly kind: "statement";
  readonly text: (written: Written) => string;
  readonly imports?: readonly Import[];
  /** The file, when it isn't the main one. */
  readonly module?: string;
  /** For a statement that exports a function its framework looks for: the function, and the other ways to write both. */
  readonly exports?: { readonly object: string; readonly forms: ExportForms };
}

export type Use = CallUse | ExportUse | StatementUse;

export interface Parts {
  readonly language: Language;
  /** Files no rewrite touches, such as the library's type declarations. */
  readonly library: Readonly<Record<string, string>>;
  /** The file the program starts in, as a module name. */
  readonly main: string;
  /** The objects the rewrites move, in the order the table lists them. */
  readonly objects: Readonly<Record<string, SeedObject>>;
  /** What the program defines and no rewrite moves, such as its error handler. */
  readonly fixed?: Readonly<Record<string, FunctionObject | CustomObject>>;
  /** The names of the definitions in the order they are written. */
  readonly order: readonly string[];
  readonly uses: readonly Use[];
  /** For an object the program usually leaves out, such as a router: the uses when it's there. */
  readonly usesWith?: Readonly<Record<string, readonly Use[]>>;
  readonly second?: SecondObject;
}

/** One use for two callers, which each pass a value of their own, such as a status. */
export interface SharedUse {
  readonly parameter: Parameter;
  readonly use: (ref: string, value: string) => string;
  /** What the first caller passes, and then the second. */
  readonly values: readonly [string, string];
}

/** A second object of the same kind, for the rewrite with two callers. The program usually leaves it out. */
export interface SecondObject {
  /** The object there is a second one of, by its name in `objects`. */
  readonly of: string;
  readonly object: (MadeObject | GivenObject) & { readonly usage: Usage };
  /** The use both have, when the framework passes them to functions. */
  readonly shared?: SharedUse;
  /** The function that has the second one's use, when it isn't the first one's. */
  readonly fixed?: Readonly<Record<string, FunctionObject>>;
  /** Every use of the program with both in it, when that isn't `Parts.uses`. */
  readonly uses?: readonly Use[];
}
