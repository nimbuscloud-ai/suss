/**
 * factDirections.ts: which way each fact leads, from the values a row is
 * made of to the one it is about. `binds(x, y)` leads from y to x, and
 * `call(r, c)` leads from the function called to the call.
 *
 * `factsFromImport.ts` follows these from what a file imports. Without
 * them it would go from one call to the function around it, and from
 * there to every other call in that function.
 *
 * A relation that isn't here is followed both ways. That covers a new
 * fact before anyone says where it leads, and a test lists the ones that
 * are missing.
 */

/** One or more values end up in another. */
export interface LeadsTo {
  readonly kind: "leads";
  readonly into: number;
  readonly from: readonly number[];
  /** Whether all of `into` matters once one of its parts is followed, as a call's other arguments do. */
  readonly takesAll?: true;
  /** Whether what goes into a followed value matters too, as a write into an imported object does. */
  readonly changesIt?: true;
  /** Whether a function called there is given the value, so its parameters are followed. */
  readonly passes?: true;
  /** Whether `from` is called to make `into`. */
  readonly calls?: true;
  /** Whether it only matters when `into` is called, as what a function returns does. */
  readonly whenCalled?: true;
  /** Whether calling `into` calls `from`, as with another name for a function. */
  readonly isSame?: true;
  /** Whether `into` is a place in the first of `from`, as `options.path` is in `options`, so a write to it is one to both. */
  readonly isInside?: true;
}

export type Direction =
  | LeadsTo
  /** Whoever calls the function in `of` fills the parameter. */
  | { readonly kind: "fills"; readonly parameter: number; readonly of: number }
  /** Says something about one column, and leads nowhere. */
  | {
      readonly kind: "about";
      readonly column: number;
      /** A column that counts places. Another statement moves it, so only the order counts. */
      readonly place?: number;
    }
  /** Which module a name comes from. */
  | { readonly kind: "imports"; readonly module: number }
  /** Not compared, for the reason given. */
  | { readonly kind: "notCompared"; readonly because: string };

const leads = (
  into: number,
  from: number | readonly number[],
  more: Omit<LeadsTo, "kind" | "into" | "from"> = {},
): LeadsTo => ({
  kind: "leads",
  into,
  from: typeof from === "number" ? [from] : from,
  ...more,
});

const about = (column: number): Direction => ({ kind: "about", column });

const notCompared = (because: string): Direction => ({
  kind: "notCompared",
  because,
});

const PASSED_ON =
  "A file that passes a name on doesn't call it. When it stops, the files that import the name have an import that moved, and they are compared.";
const TEST_CODE =
  "The run compares which files count as tests before it compares any hash.";
const READ_IN_ITS_FILE =
  "It is stated while a result about its own file is worked out, and that result depends on the whole file.";
const FROM_A_PACK = "A pack states it, so an edit to the app can't change it.";
const DERIVED = "A rule derives it from facts that are compared.";

export const FACT_DIRECTIONS: Readonly<Record<string, Direction>> = {
  binds: leads(0, 1, { isSame: true }),
  endsHolding: leads(0, 1, { isSame: true }),
  mayHold: leads(0, 1, { isSame: true }),
  fallbackBranch: leads(0, 1, { isSame: true }),
  conditionalBranch: leads(0, 1, { isSame: true }),
  instanceOf: leads(0, 1),
  converts: leads(0, 1),
  paramDefault: leads(0, 1),
  restOf: leads(0, 1),
  elementOf: leads(0, 1),
  elementPartOf: leads(0, 1),
  eachElement: leads(0, 1),
  positionOf: leads(0, 1),
  returnsValue: leads(0, 1, { whenCalled: true }),
  yieldsValue: leads(0, 1, { whenCalled: true }),
  returnsClass: leads(0, 1, { whenCalled: true }),
  readsProperty: leads(0, 1, { isInside: true }),
  readsKeyed: leads(0, [1, 2], { isInside: true }),
  choosesEntry: leads(0, 1),
  choosesNamedEntry: leads(0, 1),
  choosesEntryLike: leads(0, 1),

  holdsProperty: leads(0, 2),
  writtenEntryAt: leads(0, 2),
  computedKeyAt: leads(0, 2),
  holeAt: leads(0, 2),
  holdsUnderKey: leads(0, 1, { changesIt: true }),
  storesProperty: leads(0, 2, { changesIt: true }),
  assigns: leads(0, 1, { changesIt: true }),
  initializes: leads(0, 1),
  extends: leads(0, 1, { takesAll: true }),
  extendsNamed: about(0),
  // The decorator is called with the class or the method under it.
  decoratedWith: leads(1, 0, { changesIt: true }),
  selfReceiver: about(1),

  call: leads(0, 1, { takesAll: true, changesIt: true, calls: true }),
  callArg: leads(0, 2, { takesAll: true, changesIt: true, passes: true }),
  jsxElement: leads(0, 1, { takesAll: true, changesIt: true, calls: true }),
  jsxAttribute: leads(0, 2, { takesAll: true, changesIt: true, passes: true }),
  jsxSpread: leads(0, 1, { takesAll: true, changesIt: true, passes: true }),
  jsxChild: leads(0, 2, { takesAll: true, changesIt: true, passes: true }),
  jsxParent: notCompared("`jsxChild` says the same from the other end."),
  writesElement: about(1),
  paramOf: { kind: "fills", parameter: 2, of: 0 },
  paramNamed: { kind: "fills", parameter: 2, of: 0 },

  makesCall: about(1),
  bodyCalls: about(1),
  bodyCallAt: { kind: "about", column: 2, place: 1 },
  rendersElement: about(1),
  containsFn: about(1),
  exportsAs: about(2),

  writesThrough: about(0),

  imports: { kind: "imports", module: 1 },
  reExports: notCompared(PASSED_ON),
  reExportsAll: notCompared(PASSED_ON),
  callOutsideTests: notCompared(TEST_CODE),
  functionInTests: notCompared(TEST_CODE),

  marks: notCompared(READ_IN_ITS_FILE),
  partAt: notCompared(READ_IN_ITS_FILE),
  handedIn: notCompared(READ_IN_ITS_FILE),
  typesKeysOf: notCompared(
    "A result that reads a file also depends on the files with the types of its keys.",
  ),
  unwrapsByName: notCompared(FROM_A_PACK),
  suppliesParameter: notCompared(FROM_A_PACK),
  overrides: notCompared(DERIVED),
  readsOverridden: notCompared(DERIVED),
  readsFrom: notCompared(DERIVED),
  readsMemberOn: notCompared(DERIVED),
};
