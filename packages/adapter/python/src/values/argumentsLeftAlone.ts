/**
 * Whether a call the value engine can't follow only reads what it is
 * given, so the engine keeps what each argument contains after it: a
 * call that one of the run's request packs declares as leaving its
 * arguments alone. The pack's own recognizer is asked, with the ops over
 * the run's facts the client walk gives it.
 */

import { leftAloneBy } from "@suss/recognize";
import { factCallOps } from "@suss/recognize/ops";

import { field } from "../ast.js";
import { factSourceOf } from "../factSource.js";
import { nodeId } from "../facts/values.js";

import type { Database } from "@suss/datalog";
import type { RequestRecognizer } from "@suss/extractor";
import type { PyNode } from "../parser.js";

/** The question for one run, answered once per call. */
export function argumentsLeftAloneIn(
  db: Database,
  hooks: readonly RequestRecognizer[],
  fileOf: (node: PyNode) => string | null,
): (call: PyNode) => boolean {
  if (hooks.length === 0) {
    return () => false;
  }
  const answered = new Map<string, boolean>();
  return (call) => {
    const file = call.type === "call" ? fileOf(call) : null;
    if (file === null) {
      return false;
    }
    const key = nodeId(file, call);
    const known = answered.get(key);
    if (known !== undefined) {
      return known;
    }
    const callee = field(call, "function");
    const method =
      callee?.type === "attribute"
        ? (field(callee, "attribute")?.text ?? null)
        : null;
    const answer = leftAloneBy(hooks, call, method, () =>
      factCallOps(key, factSourceOf(db)),
    );
    answered.set(key, answer);
    return answer;
  };
}
