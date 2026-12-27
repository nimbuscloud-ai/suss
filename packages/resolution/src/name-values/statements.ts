/**
 * What a body does to the names a caller asks about, with everything
 * else left out. Each language's syntax comes down to these few
 * statements, so the rest of this folder never sees a syntax tree.
 *
 * Every loop here goes round for ever, and a way out of it is a `leave`
 * of the block around it. A `break`, a `continue` and a `case` that ends
 * are all a `leave` of some block too, so there is one way to jump.
 */

/** One thing a statement does to a name, in the order it happens. */
export type Line =
  | NameLine
  | PassedLine
  | FunctionLine
  | MentionLine
  | OthersLine;

/** A read of a name, or a write to one. */
export interface NameLine {
  readonly kind: "read" | "write";
  readonly key: string;
  readonly name: string;
}

/** A test that read a name came out one way, on every path that gets here. */
export interface PassedLine {
  readonly kind: "passed";
  /** The test together with how it came out. */
  readonly key: string;
  readonly name: string;
}

/** A function made here, which may run at each `others` from now on and once the body is done. */
export interface FunctionLine {
  readonly kind: "function";
  readonly body: Body;
  /** The name other code calls it by, when it can't run before that name is mentioned. */
  readonly calledBy: string | null;
}

/** A place that may run the function called by this name. */
export interface MentionLine {
  readonly kind: "mention";
  readonly name: string;
}

/** A place where any function that exists by now may run, such as a call. */
export interface OthersLine {
  readonly kind: "others";
}

/** Which names a run of a function, or a round of a loop, starts with new ones of. */
export type StartsNew = (name: string) => boolean;

/** What a function does each time it runs. */
export interface Body {
  readonly statements: readonly Statement[];
  readonly startsNew: StartsNew;
}

export type Statement =
  | { readonly kind: "line"; readonly line: Line }
  | {
      readonly kind: "either";
      readonly arms: readonly [readonly Statement[], readonly Statement[]];
    }
  | {
      readonly kind: "loop";
      readonly body: readonly Statement[];
      readonly startsNew: StartsNew;
    }
  | {
      readonly kind: "block";
      readonly label: string;
      readonly body: readonly Statement[];
    }
  | { readonly kind: "leave"; readonly label: string }
  | { readonly kind: "return" }
  | { readonly kind: "throw" }
  | TryStatement;

export interface TryStatement {
  readonly kind: "try";
  readonly body: readonly Statement[];
  readonly handlers: readonly (readonly Statement[])[];
  /** Runs once the body is done without throwing, and nothing here catches what it throws. */
  readonly after: readonly Statement[];
  /** Runs however the rest ends, or null when there is no such part. */
  readonly cleanup: readonly Statement[] | null;
}

type OfKind<K extends Statement["kind"]> = Extract<Statement, { kind: K }>;

const PARTS: {
  readonly [K in Statement["kind"]]: (
    statement: OfKind<K>,
  ) => readonly (readonly Statement[])[];
} = {
  line: () => [],
  either: ({ arms }) => arms,
  loop: ({ body }) => [body],
  block: ({ body }) => [body],
  leave: () => [],
  return: () => [],
  throw: () => [],
  try: ({ body, handlers, after, cleanup }) => [
    body,
    ...handlers,
    after,
    ...(cleanup === null ? [] : [cleanup]),
  ],
};

/** The lists of statements written directly inside a statement. A function's own statements aren't among them. */
export function partsOf(
  statement: Statement,
): readonly (readonly Statement[])[] {
  const parts = PARTS[statement.kind] as (
    one: Statement,
  ) => readonly (readonly Statement[])[];
  return parts(statement);
}

const isOthers = (statement: Statement): boolean =>
  statement.kind === "line" && statement.line.kind === "others";

/** Whether these do nothing, apart from letting other functions run. */
export function isIdle(statements: readonly Statement[]): boolean {
  return statements.every(isOthers);
}

/** Whether some statement in these lets other functions run. */
export function letsOthersRun(statements: readonly Statement[]): boolean {
  return statements.some(
    (one) => isOthers(one) || partsOf(one).some(letsOthersRun),
  );
}

/** Whether running these does anything to a name, or mentions or makes a function that does. */
export function hasLines(statements: readonly Statement[]): boolean {
  return statements.some((one) =>
    one.kind === "line" ? !isOthers(one) : partsOf(one).some(hasLines),
  );
}

/** Whether a path through these can end anywhere but after the last one, or at the end of a block with one of these labels. */
export function leavesPast(
  statements: readonly Statement[],
  inside: readonly string[],
): boolean {
  return statements.some((one) => {
    if (one.kind === "leave") {
      return !inside.includes(one.label);
    }
    if (one.kind === "return" || one.kind === "throw") {
      return true;
    }
    const within = one.kind === "block" ? [...inside, one.label] : inside;
    return partsOf(one).some((part) => leavesPast(part, within));
  });
}
