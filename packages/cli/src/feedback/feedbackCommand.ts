/**
 * `suss feedback [kind]`: prints a draft report and the link to its form,
 * and posts nothing. With no kind it lists the four kinds with a link
 * each. `--json` prints the same as JSON, which is how the Claude Code
 * plugin and the inspect-diff Action get their links without building
 * one themselves.
 */

import { parseArgs } from "node:util";

import { UsageError } from "../usageError.js";
import {
  FEEDBACK_KINDS,
  feedbackFor,
  parseFeedbackKind,
} from "./feedbackFor.js";
import { renderFeedback, renderFeedbackKinds } from "./feedbackText.js";
import { loadKnownLibraries, NO_KNOWN_LIBRARIES } from "./knownLibraries.js";

import type { Feedback, FeedbackFacts, FeedbackKind } from "./feedbackFor.js";

export async function feedbackCommand(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      library: { type: "string" },
      language: { type: "string" },
      "finding-kind": { type: "string" },
      severity: { type: "string" },
      json: { type: "boolean" },
    },
  });
  const [word, ...extra] = positionals;
  if (extra.length > 0) {
    throw new UsageError(
      `suss feedback takes one kind, and got ${positionals.length}. Try: suss feedback wrong-finding`,
    );
  }

  const facts: FeedbackFacts = {
    ...(values.library === undefined ? {} : { library: values.library }),
    ...(values.language === undefined ? {} : { language: values.language }),
    ...(values["finding-kind"] === undefined
      ? {}
      : { findingKind: values["finding-kind"] }),
    ...(values.severity === undefined ? {} : { severity: values.severity }),
  };
  const known =
    values.library === undefined
      ? NO_KNOWN_LIBRARIES
      : await loadKnownLibraries();
  const report = (kind: FeedbackKind): Feedback =>
    feedbackFor(kind, facts, known);

  if (word === undefined) {
    const reports = Object.fromEntries(
      FEEDBACK_KINDS.map((kind) => [kind, report(kind)]),
    ) as Record<FeedbackKind, Feedback>;
    process.stdout.write(
      `${values.json === true ? JSON.stringify(reports) : renderFeedbackKinds(reports)}\n`,
    );
    return 0;
  }

  const kind = parseFeedbackKind(word);
  if (kind === null) {
    throw new UsageError(
      `There is no "${word}" kind of feedback. suss feedback takes ${FEEDBACK_KINDS.join(", ")}.`,
    );
  }
  const feedback = report(kind);
  process.stdout.write(
    `${values.json === true ? JSON.stringify(feedback) : renderFeedback(feedback)}\n`,
  );
  return 0;
}
