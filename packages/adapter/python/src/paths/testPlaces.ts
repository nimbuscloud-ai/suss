/** Where Python writes a test, so that two with the same text can be told apart. */

import { placesInTrees } from "@suss/extractor";
import { TestsOfFile } from "@suss/resolution";

import { bodiesOf } from "../body/index.js";
import { KNOWN_CALLS } from "../body/knownCalls.js";
import { caseTestedNodes } from "./caseArms.js";

export const placeOfTest = placesInTrees(
  (root, lineOf) =>
    new TestsOfFile(() => bodiesOf(root).file.body, {
      calls: KNOWN_CALLS,
      lineOf,
    }),
  caseTestedNodes,
);
