/** Where TypeScript writes a test, so that two with the same text can be told apart. */

import { Node, type ts } from "ts-morph";

import { TestsOfFile } from "@suss/resolution";

import { bodiesOf, MAX_CACHED_BODY_FILES } from "../body/index.js";
import { RecentFiles } from "../body/recentFiles.js";
import { spanOf } from "../walk/nodeKeys.js";
import { caseArmOf } from "./caseArms.js";

import type { ReadsPlace } from "@suss/extractor";
import type { ConditionNode } from "../conditions.js";

/**
 * By the compiler's node, which is a new one once the file was edited.
 * Keeping the `TestsOfFile` object in a WeakMap preserves `one.file === other.file`
 * for `sameTest`, while `recentBodies` drops its cached body walk once other
 * files displace it.
 */
const byFile = new WeakMap<ts.SourceFile, TestsOfFile>();
const recentBodies = new RecentFiles<ts.SourceFile, TestsOfFile>(
  MAX_CACHED_BODY_FILES,
  (file) => file.dropBodies(),
);

export const placeOfTest: ReadsPlace<ConditionNode> = (condition) => {
  const source = condition.getSourceFile().compilerNode;
  let file = byFile.get(source);
  if (file === undefined) {
    file = testsOf(source);
    byFile.set(source, file);
  }
  recentBodies.get(source);
  const arm = Node.isCaseClause(condition) ? caseArmOf(condition) : null;
  const nodes = arm === null ? [condition] : [arm.subject, ...arm.labels];
  return { places: nodes.map(spanOf), isArm: arm !== null, file };
};

const testsOf = (source: ts.SourceFile): TestsOfFile => {
  const file = new TestsOfFile(
    () => {
      recentBodies.set(source, file);
      return bodiesOf(source).file.body;
    },
    {
      lineOf: (offset) => source.getLineAndCharacterOfPosition(offset).line + 1,
    },
  );
  return file;
};
