/**
 * `suss_feedback`: a draft report about suss for the user to file, and
 * the link to its GitHub form. It posts nothing, so it is read-only like
 * every other tool here. The draft and the link come from the CLI's
 * feedbackFor, the same helper every other surface calls.
 */

import { feedbackFor, loadKnownLibraries, renderFeedback } from "@suss/cli";

import type { FeedbackFacts, FeedbackKind } from "@suss/cli";
import type { ToolResult } from "./tools.js";

export const FEEDBACK_DESCRIPTION = `Draft a report about suss for the user to file on GitHub, and get the link to its form. Nothing is posted. The user reads the draft and decides whether to open the link.

Reach for this when the user says one of these, or when you see it yourself:
  wrong-finding    a finding from suss_check is not a problem in the code, or describes one wrongly. Pass the finding as suss_check returned it.
  missed-bug       the code has a bug suss did not report, or an answer left out something suss should have read. Say what was missed in "what".
  support-request  the project uses a library, framework or file format suss has no pack for, such as when a "needs" line or a noPackMatched run finding sent you here. Pass the library's name.
  crash            a suss tool failed with an error that is not about the input it was given. Pass the error text.
  slow             a suss tool or command takes too long. In "what", say which one, how long it took and what the user expected.

The link fills in only suss's version, the Node version, the operating system, the language, a finding kind and severity, and a library name when suss already knows it. Nothing else you pass here goes in the link.

Show the user both the draft and the link, and say that nothing has been posted. The draft can quote a finding or an error that names code from this repository, so point that out. If you write a reproduction, use made-up names such as widgets and orders in place of the user's own, and never paste their code into it without asking.`;

/** Said to the agent before the report, which is written for the user. */
const SHOW_THE_USER =
  "Nothing was posted. Show the user the draft and the link below, and let them decide whether to file it. If you add a reproduction, write it with made-up names in place of the user's own.";

export interface FeedbackArgs {
  kind: FeedbackKind;
  finding?: Record<string, unknown> | undefined;
  library?: string | undefined;
  language?: string | undefined;
  what?: string | undefined;
  error?: string | undefined;
}

export async function feedbackTool(args: FeedbackArgs): Promise<ToolResult> {
  const facts: FeedbackFacts = {
    ...(args.finding === undefined ? {} : { finding: args.finding }),
    ...(args.library === undefined ? {} : { library: args.library }),
    ...(args.language === undefined ? {} : { language: args.language }),
    ...(args.what === undefined ? {} : { what: args.what }),
    ...(args.error === undefined ? {} : { error: args.error }),
  };
  const known =
    args.library === undefined ? undefined : await loadKnownLibraries();
  const feedback = feedbackFor(args.kind, facts, known);
  return {
    content: [
      { type: "text", text: `${SHOW_THE_USER}\n\n${renderFeedback(feedback)}` },
    ],
    structuredContent: { ...feedback },
  };
}
