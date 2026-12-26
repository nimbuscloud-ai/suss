/**
 * The one way every part of suss offers a report. The CLI and the MCP
 * server call `feedbackFor`, and the Claude Code plugin and the
 * inspect-diff Action reach it through `suss feedback --json`.
 *
 * A report is a link to a GitHub form and a draft of the rest, and suss
 * posts nothing. The link fills only fields from lists suss keeps, so
 * nothing from the user's code reaches GitHub until the user pastes it
 * there. A support request opens the Ideas discussion form after a
 * search, so people vote on one request per library instead of filing it
 * again. Every other kind opens an issue form.
 */

import { hideSecretsInText } from "@suss/behavioral-ir";

import {
  errorText,
  filesOf,
  findingText,
  projectScript,
  reproductionSkeleton,
  runTimesText,
  saidText,
  stringAt,
  summaryText,
} from "./draft.js";
import { NO_KNOWN_LIBRARIES } from "./knownLibraries.js";
import {
  environmentNow,
  LINK_FIELD_LABEL,
  linkFieldsOf,
  shownValue,
} from "./linkFields.js";
import { ideasFormLink, ideasSearchLink, issueFormLink } from "./links.js";

import type { KnownLibraries } from "./knownLibraries.js";
import type { Environment, LinkFieldId, LinkFields } from "./linkFields.js";
import type { Prefill } from "./links.js";

/** A tuple, so a tool's input schema can take it as its list of choices. */
export const FEEDBACK_KINDS = [
  "wrong-finding",
  "missed-bug",
  "support-request",
  "crash",
  "slow",
] as const;

export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export function parseFeedbackKind(value: string): FeedbackKind | null {
  return FEEDBACK_KINDS.find((kind) => kind === value) ?? null;
}

/**
 * What the caller knows. Every field is optional and none is trusted:
 * only values on suss's own lists reach the link, and the rest goes in
 * the draft at most.
 */
export interface FeedbackFacts {
  /** A finding as `check` reports it, boundary or run. */
  finding?: unknown;
  /** What ended the run, for a crash. */
  error?: unknown;
  /** A library, framework, format or pack. Reaches the link only when suss knows the name. */
  library?: string;
  language?: string;
  findingKind?: string;
  severity?: string;
  /** What the person, or their agent, said went wrong, in their words. */
  what?: string;
  /** The command or tool call that was running, for a crash or a slow run. */
  command?: string;
  /** The lines `ask` gave under needs, or what a run said it could not read. */
  needs?: readonly string[];
  /** A summary the report is about. */
  summary?: unknown;
}

/** One field of the form the link leaves for the person to fill. */
export interface DraftSection {
  /** The field's id in the form. */
  id: string;
  label: string;
  text: string;
}

/** One field the link fills, with the value the form shows. */
export interface FilledField {
  id: LinkFieldId;
  label: string;
  value: string;
}

export interface Feedback {
  kind: FeedbackKind;
  /** suss never posts a report. */
  posted: false;
  title: string;
  /** The form, with `title` and `filled` in it and nothing else. */
  link: string;
  /** For a support request, the search to run before asking again. */
  search: string | null;
  filled: FilledField[];
  sections: DraftSection[];
  /** A line or two offering the report, for the end of a run's output. */
  offer: string;
}

export function feedbackFor(
  kind: FeedbackKind,
  facts: FeedbackFacts = {},
  known: KnownLibraries = NO_KNOWN_LIBRARIES,
  environment: Environment = environmentNow(),
): Feedback {
  const spec = KINDS[kind];
  const fields = linkFieldsOf(
    {
      language: facts.language,
      library: facts.library,
      findingKind: facts.findingKind ?? stringAt(facts.finding, ["kind"]),
      severity: facts.severity ?? stringAt(facts.finding, ["severity"]),
      files: filesOf(facts.finding, facts.summary),
    },
    known,
    environment,
  );
  const filled = spec.fills.flatMap((id): FilledField[] => {
    const value = shownValue(id, fields);
    return value === null ? [] : [{ id, label: LINK_FIELD_LABEL[id], value }];
  });
  const title = spec.title(fields);
  const prefill: Prefill = filled.map(({ id, value }) => [id, value]);
  const link = spec.link(title, prefill);
  const search = spec.search?.(fields) ?? null;
  return {
    kind,
    posted: false,
    title,
    link,
    search,
    filled,
    sections: [
      ...unknownLibrarySection(spec, facts, fields),
      ...spec.sections(facts, fields),
    ].map((one) => ({ ...one, text: hideSecretsInText(one.text) })),
    offer: spec.offer({ link, search }, fields),
  };
}

/**
 * The offer `check` prints once after a report, when the report has
 * findings at all. One line for the whole report, not one per finding.
 */
export function feedbackAfterFindings(
  findings: readonly unknown[],
  environment?: Environment,
): string | null {
  if (findings.length === 0) {
    return null;
  }
  return feedbackFor("wrong-finding", {}, NO_KNOWN_LIBRARIES, environment)
    .offer;
}

/** What each kind is for, in a few words. */
export function feedbackKindSummary(kind: FeedbackKind): string {
  return KINDS[kind].summary;
}

interface KindSpec {
  summary: string;
  /** The link fields this kind's form has, in the form's order. */
  fills: readonly LinkFieldId[];
  title: (fields: LinkFields) => string;
  link: (title: string, prefill: Prefill) => string;
  search?: (fields: LinkFields) => string;
  sections: (facts: FeedbackFacts, fields: LinkFields) => DraftSection[];
  offer: (
    links: { link: string; search: string | null },
    fields: LinkFields,
  ) => string;
}

const NOT_POSTED = "Nothing is posted until you submit the form";

const ENVIRONMENT: readonly LinkFieldId[] = ["version", "node", "os"];

const KINDS: Record<FeedbackKind, KindSpec> = {
  "wrong-finding": {
    summary: "a finding that is wrong",
    fills: ["finding-kind", "severity", "library", "language", ...ENVIRONMENT],
    title: (fields) => {
      const kind = fields["finding-kind"];
      if (kind === null) {
        return "Wrong finding: ";
      }
      return fields.severity === null
        ? `Wrong finding: ${kind}`
        : `Wrong finding: ${kind} (${fields.severity})`;
    },
    link: (title, prefill) =>
      issueFormLink("wrong_finding.yml", title, prefill),
    sections: (facts, fields) => [
      section(
        "finding",
        "The finding",
        findingText(facts.finding),
        "Paste the finding as suss printed it.",
      ),
      section(
        "why",
        "Why it is wrong",
        facts.what,
        "Say what the code does instead, and how you know.",
      ),
      reproduction(fields),
    ],
    offer: ({ link }) =>
      `If a finding here is wrong, report it. ${NOT_POSTED}: ${link}`,
  },
  "missed-bug": {
    summary: "a bug suss did not report",
    fills: ["library", "language", ...ENVIRONMENT],
    title: () => "Missed bug: ",
    link: (title, prefill) => issueFormLink("missed_bug.yml", title, prefill),
    sections: (facts, fields) => [
      section(
        "missed",
        "What suss missed",
        facts.what,
        "Say what the code does that suss did not report, and where you expected suss to report it.",
      ),
      section(
        "said",
        "What suss said",
        saidText(facts.needs) ?? summaryText(facts.summary),
        "Paste what suss said instead, if anything: an ask answer, a check report, or `suss inspect` output for the unit.",
      ),
      reproduction(fields),
    ],
    offer: ({ link }) =>
      `If suss missed a bug here, report it. ${NOT_POSTED}: ${link}`,
  },
  "support-request": {
    summary: "a library, framework or file format suss has no pack for",
    fills: ["library", "language", "version"],
    title: (fields) =>
      fields.library === null ? "Read " : `Read ${fields.library}`,
    link: ideasFormLink,
    search: (fields) => ideasSearchLink(fields.library),
    sections: (facts) => [
      section(
        "use",
        "How your code uses it",
        facts.what,
        "A few lines that show how your code calls it, with made-up names in place of your own.",
      ),
      section(
        "said",
        "What suss said",
        saidText(facts.needs),
        "Paste the line where suss said it could not read this, if there was one.",
      ),
    ],
    offer: ({ link, search }, fields) =>
      [
        fields.library === null
          ? `To ask suss to read a library it has no pack for, first search the Ideas category and vote if someone asked already: ${search}`
          : `To ask for a pack that reads ${fields.library}, first search the Ideas category and vote if someone asked already: ${search}`,
        `If nobody has, start a request. ${NOT_POSTED}: ${link}`,
      ].join("\n"),
  },
  crash: {
    summary: "suss stopped with an error",
    fills: ["language", ...ENVIRONMENT],
    title: () => "Crash: ",
    link: (title, prefill) => issueFormLink("crash.yml", title, prefill),
    sections: (facts, fields) => [
      section(
        "command",
        "What you ran",
        facts.command ?? facts.what,
        "The suss command, or the agent's tool call, that failed.",
      ),
      section(
        "error",
        "The error",
        errorText(facts.error),
        "Paste the error and the stack trace suss printed.",
      ),
      reproduction(fields),
    ],
    offer: ({ link }) =>
      `This looks like a bug in suss. Report it with the error above. ${NOT_POSTED}: ${link}`,
  },
  slow: {
    summary: "a run that takes too long",
    fills: ["library", "language", ...ENVIRONMENT],
    title: () => "Slow: ",
    link: (title, prefill) => issueFormLink("slow_run.yml", title, prefill),
    sections: (facts, fields) => [
      section(
        "command",
        "What you ran",
        facts.command,
        "The suss command, or the agent's tool call, that was slow. `suss check` prints every `suss extract` it runs with the time it took, so add the slowest of those.",
      ),
      {
        id: "times",
        label: "How long it took, and what you expected",
        text: runTimesText(facts.what),
      },
      section(
        "steps",
        "Where the time went",
        null,
        "Paste what `--timing` printed for the slow run, from `Timing:` to the `cache:` line. Those lines have only the names of suss's own steps, times and counts. Leave out the lines around them, such as the one that starts with `Wrote`, because they can have paths and names from your project. If the run never finished, say how long you waited.",
      ),
      section(
        "size",
        "How big the project is",
        null,
        "About how many files suss reads, such as 600 TypeScript files.",
      ),
      {
        id: "reproduction",
        label: "Reproduction",
        text: projectScript(fields.language),
      },
    ],
    offer: ({ link }) =>
      `If suss takes too long here, report it. ${NOT_POSTED}: ${link}`,
  },
};

function section(
  id: string,
  label: string,
  text: string | null | undefined,
  placeholder: string,
): DraftSection {
  const given = text?.trim() ?? "";
  return { id, label, text: given.length > 0 ? given : placeholder };
}

function reproduction(fields: LinkFields): DraftSection {
  return {
    id: "reproduction",
    label: "Reproduction",
    text: reproductionSkeleton(fields.language),
  };
}

/**
 * A library the caller gave that suss does not know stays out of the
 * link. The draft keeps it, so the person can type it into the form if
 * they are happy for it to be public.
 */
function unknownLibrarySection(
  spec: KindSpec,
  facts: FeedbackFacts,
  fields: LinkFields,
): DraftSection[] {
  const given = facts.library?.trim() ?? "";
  if (
    !spec.fills.includes("library") ||
    fields.library !== null ||
    given === ""
  ) {
    return [];
  }
  return [{ id: "library", label: LINK_FIELD_LABEL.library, text: given }];
}
