/**
 * Which columns of the facts rules read have a key in them.
 *
 * A key is a node, a name in its scope or a file, and it starts with the
 * path of the file it is in. A cached run compares every key's rows with
 * the rows the last run had. The other columns have a field's name, a
 * position or a word, which any file can write.
 *
 * A relation missing here counts as having no key. A cached run is then
 * slower and still right, and the test beside this file fails.
 */

/** The key columns of each fact read from source, counted from 0. */
export const KEY_COLUMNS: Readonly<Record<string, readonly number[]>> = {
  binds: [0, 1],
  bodyCallAt: [0, 2],
  bodyCalls: [0, 1],
  call: [0, 1],
  callArg: [0, 2],
  callArgCount: [0],
  callBlock: [0, 1],
  callKeywordArg: [0, 2],
  callOutsideMethod: [0],
  callOutsideTests: [0],
  callsChosenEntry: [0],
  choosesEntry: [0, 1],
  choosesEntryLike: [0, 1],
  choosesNamedEntry: [0, 1],
  choosesWrittenEntry: [0, 1],
  classCallback: [0],
  classGivesBackOne: [0],
  collectionValue: [0],
  conditionalBranch: [0, 1],
  containsFn: [0, 1],
  converts: [0, 1],
  declaresAssociation: [0, 2],
  declaresDefault: [0, 2],
  declaresName: [0],
  decoratedWith: [0, 1],
  dispatchedName: [],
  endsHolding: [0, 1],
  entersAs: [0, 1],
  entersValue: [0],
  environmentObject: [0],
  exportsAs: [0, 2],
  extends: [0, 1],
  extendsNamed: [0],
  extendsOnly: [0, 1],
  fallbackBranch: [0, 1],
  fieldCall: [0, 2, 3],
  func: [0],
  functionInTests: [0],
  getterOf: [0, 2],
  handedIn: [0],
  holdsProperty: [0, 2],
  holdsUnderKey: [0, 1],
  imports: [0, 1],
  initializes: [0, 1],
  inlineFn: [0],
  instanceOf: [0, 1],
  makesCall: [0, 1],
  mayHold: [0, 1],
  mixesInNamed: [0],
  objectValue: [0],
  paramDefault: [0, 1],
  paramNamed: [0, 2],
  paramOf: [0, 2],
  plainClass: [0],
  prepends: [0, 1],
  reExports: [0, 2],
  reExportsAll: [0, 1],
  readsEntry: [0, 1],
  readsKeyed: [0, 1, 2],
  readsProperty: [0, 1],
  rendersElement: [0, 1],
  returnsClass: [0, 1],
  returnsValue: [0, 1],
  runsBlockInPlace: [0],
  selfReceiver: [0, 1],
  storesProperty: [0, 2],
  streamObject: [0],
  writesAllStated: [0],
  writtenEntryAt: [0, 2],
  writtenValue: [0],
  yieldsValue: [0, 1],
};

/**
 * The facts a pack declares about its library. A run with other packs
 * has a cache entry of its own, so these rows never change under one.
 */
export const FACTS_FROM_PACKS: ReadonlySet<string> = new Set([
  "associationConstructor",
  "entersAsSelf",
  "givesBackOne",
  "givesBackOneOfArgument",
  "givesBackOneOfImport",
  "makesWhenCalled",
  "returnsReceiver",
  "suppliesParameter",
  "unwrapsByName",
]);
