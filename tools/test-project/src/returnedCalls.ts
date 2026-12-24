/**
 * The ways a program can put functions between a value and the code that
 * uses it, for the tests of every pack that follows a value back to the
 * library that made it.
 */

/** One way of returning what `make()` returns. The test's own source declares `make`. */
export interface ReturnedCall {
  readonly name: string;
  /** What to write after `make`. */
  readonly functions: string;
  /** The expression that gives the value. */
  readonly call: string;
}

/** Each of these comes to what `make()` returns, whatever branch runs. */
export const callsThatReturnIt: readonly ReturnedCall[] = [
  { name: "the function itself", functions: "", call: "make()" },
  {
    name: "two functions",
    functions: "function made() { return make(); }",
    call: "made()",
  },
  {
    name: "three functions",
    functions: `
      const first = () => make();
      const made = () => first();`,
    call: "made()",
  },
  {
    name: "a constant in the function between",
    functions: `
      function first() { const one = make(); return one; }
      function made() { return first(); }`,
    call: "made()",
  },
  {
    name: "async functions",
    functions: `
      async function first() { return make(); }
      async function made() { return await first(); }`,
    call: "await made()",
  },
  {
    name: "a method",
    functions: `
      class Maker {
        first() { return make(); }
        made() { return this.first(); }
      }
      const maker = new Maker();`,
    call: "maker.made()",
  },
  {
    name: "a function that calls itself first",
    functions: `
      function made(left = 3): ReturnType<typeof make> {
        if (left > 0) { return made(left - 1); }
        return make();
      }`,
    call: "made()",
  },
  {
    name: "a function that returns its argument",
    functions: `
      function same<T>(value: T): T { return value; }
      function made() { return same(make()); }`,
    call: "made()",
  },
];

/** None of these says which value it is, so a pack that reads one has guessed. */
export const callsThatMayReturnAnother: readonly ReturnedCall[] = [
  {
    name: "another return beside it",
    functions: `
      declare const other: ReturnType<typeof make>;
      function made(flag?: boolean) {
        if (flag) { return other; }
        return make();
      }`,
    call: "made()",
  },
  {
    name: "another return in the function between",
    functions: `
      declare const other: ReturnType<typeof make>;
      function first(flag?: boolean) {
        if (flag) { return other; }
        return make();
      }
      const made = () => first();`,
    call: "made()",
  },
  {
    name: "two functions that only return each other",
    functions: `
      function ping(): ReturnType<typeof make> { return made(); }
      function made(): ReturnType<typeof make> { return ping(); }`,
    call: "made()",
  },
];
