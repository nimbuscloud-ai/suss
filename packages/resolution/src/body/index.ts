/**
 * `@suss/resolution/body`: the form every adapter turns a function, a
 * class and a file into, and what reads it.
 */

export { BodiesByTree } from "./bodiesByTree.js";
export {
  counted,
  inKey,
  keyOfPlace,
  keyOfVariable,
  NOT_COUNTED,
} from "./body.js";
export { CapturesInFile } from "./captures.js";
export { runsToTheEnd } from "./ending.js";
export { listingOf } from "./listingOf.js";
export {
  type BodyOptions,
  type Contents,
  type FilePlaces,
  MadeBody,
} from "./madeBody.js";
export {
  added,
  at,
  BodyMaking,
  Exit,
  isTrue,
  not,
  readOf,
  testValue,
  written,
} from "./making.js";
export { tryAt } from "./tryAt.js";
export {
  type Fragment,
  type Visitor,
  visitExpression,
  visitStep,
  visitTarget,
  visitTest,
} from "./visit.js";

export type * from "./body.js";
