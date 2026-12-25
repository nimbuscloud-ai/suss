/**
 * Small programs in which one helper gets its value from outside: two
 * callers each give it one of their own, such as a table's name. The
 * first caller has to end up with the first value and the second caller
 * with the second.
 */

/** What the helper uses the value for. */
export const THINGS = {
  url: "a URL",
  table: "a table",
  queue: "a queue",
  env: "an environment variable",
  status: "a status",
  route: "a route",
} as const;

export type Thing = keyof typeof THINGS;

/** How the value gets to the helper. */
export const WAYS = {
  argument: "an argument",
  leftOut: "an argument the first caller leaves out",
  field: "a field of an argument",
  passedOn: "an argument that a second helper passes on",
  rest: "one of any number of arguments",
  restPassedOn: "any number of arguments that a second helper passes on",
  option: "one of any number of options",
  optionsPassedOn: "any number of options that a second helper passes on",
  compared: "a text the helper compares its argument with",
  loop: "a loop over both values",
  closure: "a function that another function returns",
  constructed: "a constructor's argument",
  written: "a field written after the object is made",
  subclassField: "a field that a subclass sets again",
  subclassMethod: "a method that a subclass writes",
} as const;

export type Way = keyof typeof WAYS;

export const THING_KEYS = Object.keys(THINGS) as Thing[];
export const WAY_KEYS = Object.keys(WAYS) as Way[];

/** The values as the language writes them. No caller ends up with `never`, because each sets another value over it. */
export interface Values {
  readonly first: string;
  readonly second: string;
  readonly never: string;
}

/** A program's helper, before its thing decides what the callers look like. */
export interface Helper {
  /** The helper, and what the callers need beside it. */
  readonly definitions: string;
  /** The expression in each caller. A loop has both values in one caller. */
  readonly calls: readonly [string] | readonly [string, string];
}

export const CALLERS = ["first", "second"] as const;

export type CallerName = (typeof CALLERS)[number];

export function programId(way: Way, thing: Thing): string {
  const words = way.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  return `${words}_${thing}`;
}

/** The path of the route that starts a caller. */
export function callerPath(id: string, caller: CallerName): string {
  return `/${id}/${caller}`;
}

const TEXTS: Values = { first: '"aaa"', second: '"bbb"', never: '"zzz"' };

const VALUES: Record<Thing, (id: string) => Values> = {
  url: () => TEXTS,
  table: () => TEXTS,
  queue: () => TEXTS,
  env: () => ({
    first: '"AAA_KEY"',
    second: '"BBB_KEY"',
    never: '"ZZZ_KEY"',
  }),
  status: () => ({ first: "404", second: "409", never: "418" }),
  route: (id) => ({
    first: `"/${id}/aaa"`,
    second: `"/${id}/bbb"`,
    never: `"/${id}/zzz"`,
  }),
};

export function valuesOf(thing: Thing, id: string): Values {
  return VALUES[thing](id);
}

const MARKS: ReadonlyArray<readonly [RegExp, keyof Values]> = [
  [/aaa|404/i, "first"],
  [/bbb|409/i, "second"],
  [/zzz|418/i, "never"],
];

/** Which of the three values a text from a summary has in it. */
export function valueIn(text: string): keyof Values | undefined {
  return MARKS.find(([mark]) => mark.test(text))?.[1];
}
