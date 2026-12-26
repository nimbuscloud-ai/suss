/** Where TypeScript writes a test, so that two with the same text can be told apart. */

import { Node, type ts } from "ts-morph";

import { TestsOfFile } from "@suss/resolution";

import { bodiesOf } from "../body/index.js";
import { spanOf } from "../walk/nodeKeys.js";
import { caseArmOf } from "./caseArms.js";

import type { ReadsPlace } from "@suss/extractor";
import type { ConditionNode } from "../conditions.js";

/** By the compiler's node, which is a new one once the file was edited. */
const byFile = new WeakMap<ts.SourceFile, TestsOfFile>();

export const placeOfTest: ReadsPlace<ConditionNode> = (condition) => {
  const source = condition.getSourceFile().compilerNode;
  const file =
    byFile.get(source) ?? new TestsOfFile(() => bodiesOf(source).file.body);
  byFile.set(source, file);
  return { places: testedNodes(condition).map(spanOf), file };
};

function testedNodes(condition: ConditionNode): readonly Node[] {
  const arm = Node.isCaseClause(condition) ? caseArmOf(condition) : null;
  return arm === null ? [condition] : [arm.subject, ...arm.labels];
}
