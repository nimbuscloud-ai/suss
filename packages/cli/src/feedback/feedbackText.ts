/**
 * A report as a person reads it in a terminal or an agent reads it in a
 * tool result: what was posted (nothing), the link and what it fills,
 * then the draft of every other field.
 */

import { REMOVE_WHAT_IS_PRIVATE } from "./draft.js";
import { FEEDBACK_KINDS, feedbackKindSummary } from "./feedbackFor.js";

import type { Feedback, FeedbackKind } from "./feedbackFor.js";

export function renderFeedback(feedback: Feedback): string {
  return [
    ...whereToGo(feedback),
    "",
    `Paste the rest into the fields of the same name. ${REMOVE_WHAT_IS_PRIVATE}`,
    "",
    `Title: ${feedback.title}`,
    ...feedback.sections.flatMap((section) => [
      "",
      `## ${section.label}`,
      "",
      section.text,
    ]),
  ].join("\n");
}

/** Every kind with its link, for `suss feedback` with no kind. */
export function renderFeedbackKinds(
  reports: Record<FeedbackKind, Feedback>,
): string {
  const width = Math.max(...FEEDBACK_KINDS.map((kind) => kind.length));
  return [
    "Four ways to report a problem with suss. Nothing is posted until you submit the form.",
    ...FEEDBACK_KINDS.flatMap((kind) => {
      const report = reports[kind];
      return [
        "",
        `${kind.padEnd(width)}  ${feedbackKindSummary(kind)}`,
        ...(report.search === null ? [] : [`  search first: ${report.search}`]),
        `  ${report.search === null ? "" : "then: "}${report.link}`,
      ];
    }),
    "",
    "Run `suss feedback <kind>` for a draft of the report to paste into the form.",
  ].join("\n");
}

function whereToGo(feedback: Feedback): string[] {
  const form = `It opens with only these filled in, and none of them come from your code: ${filledText(feedback)}.`;
  if (feedback.search === null) {
    return [
      `Nothing has been posted. To report this, open the form below. ${form}`,
      "",
      `  ${feedback.link}`,
    ];
  }
  return [
    "Nothing has been posted. First search the Ideas category, and if someone has asked already, vote for that request:",
    "",
    `  ${feedback.search}`,
    "",
    `If nobody has, start a request with the form below. ${form}`,
    "",
    `  ${feedback.link}`,
  ];
}

function filledText(feedback: Feedback): string {
  return [
    `title "${feedback.title.trim()}"`,
    ...feedback.filled.map((field) => `${field.label} ${field.value}`),
  ].join(", ");
}
