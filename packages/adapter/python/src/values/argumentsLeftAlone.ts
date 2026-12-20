/**
 * Whether a call the value engine can't follow only reads what it is
 * given, so the engine keeps what each argument contains after it: a
 * call one of the run's packs declares as leaving its arguments alone.
 * A request pack's own recognizer is asked, with the ops over the run's
 * facts the client walk gives it. A function a pack's words list matches
 * on the module and name it comes from; a word that picks an element of
 * what the function returns matches only in TypeScript.
 */

import { leftAloneBy } from "@suss/recognize";
import { factCallOps } from "@suss/recognize/ops";

import { field } from "../ast.js";
import { factSourceOf } from "../factSource.js";
import { nodeId } from "../facts/values.js";

import type { Database } from "@suss/datalog";
import type {
  CallLeavingArgumentsAlone,
  RequestRecognizer,
} from "@suss/extractor";
import type { Origin } from "@suss/values";
import type { PyNode } from "../parser.js";

/** What the run's packs say leaves its arguments alone. */
export interface ArgumentsLeftAloneBy {
  readonly hooks: readonly RequestRecognizer[];
  readonly words: readonly CallLeavingArgumentsAlone[];
}

/** The question for one run, answered once per call. */
export function argumentsLeftAloneIn(
  db: Database,
  { hooks, words }: ArgumentsLeftAloneBy,
  fileOf: (node: PyNode) => string | null,
  originOf: (callee: PyNode) => Origin | null,
): (call: PyNode) => boolean {
  if (hooks.length === 0 && words.length === 0) {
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
    const origin = callee === null ? null : originOf(callee);
    const answer =
      words.some(
        (word) =>
          word.returnedAt === undefined &&
          word.module === origin?.module &&
          word.name === origin.name,
      ) ||
      leftAloneBy(hooks, call, method, () =>
        factCallOps(key, factSourceOf(db)),
      );
    answered.set(key, answer);
    return answer;
  };
}
