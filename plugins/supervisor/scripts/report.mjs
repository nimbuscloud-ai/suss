/**
 * The text the hooks hand to the agent and the developer.
 *
 * Claude Code cuts any one hook message at 10,000 characters and puts
 * the rest in a file nobody is asked to read, so every list here stops
 * well short of that and says how much it left out.
 */

import { hasName } from "./policy.mjs";

/** @typedef {import("./types.js").SinceFinding} SinceFinding */
/** @typedef {import("./types.js").EditResult} EditResult */
/** @typedef {import("./types.js").ChangedBoundary} ChangedBoundary */
/** @typedef {import("./types.js").RunFinding} RunFinding */
/** @typedef {import("./types.js").IntentVerdicts} IntentVerdicts */
/** @typedef {import("./types.js").StopReport} StopReport */

const FINDINGS_LISTED = 12;
const BOUNDARIES_LISTED = 6;
const GROUP_BOUNDARIES_LISTED = 3;
const CATALOG = "https://suss.sh/reference/findings";

/**
 * What the agent reads after an edit. `subject` says which edits the
 * result covers: this one, or earlier ones whose result arrived late.
 *
 * @param {EditResult} result
 * @param {string} subject
 */
export function renderEditReport(result, subject) {
  const lines = [headlineOf(result, subject)];
  const groups = groupsOf(result.blocking);
  for (const group of groups.slice(0, FINDINGS_LISTED)) {
    lines.push("", ...renderGroup(group));
  }

  if (groups.length > FINDINGS_LISTED) {
    lines.push(
      "",
      `${groups.length - FINDINGS_LISTED} more like these. Run \`suss check\` to see them all.`,
    );
  }
  return [...lines, ...result.notes.map((note) => `suss: ${note}`)].join("\n");
}

/**
 * The findings as the groups `suss check` prints them: the ones one cause
 * explains together, in the order the first of each came. The check marks
 * each finding in a group, so the hooks group the same way it does.
 *
 * @param {SinceFinding[]} findings
 * @returns {SinceFinding[][]}
 */
export function groupsOf(findings) {
  /** @type {Map<string, SinceFinding[]>} */
  const byKey = new Map();
  /** @type {SinceFinding[][]} */
  const order = [];
  for (const finding of findings) {
    const key = finding.group?.key;
    if (key === undefined) {
      order.push([finding]);
      continue;
    }
    const group = byKey.get(key);
    if (group !== undefined) {
      group.push(finding);
      continue;
    }
    const fresh = [finding];
    byKey.set(key, fresh);
    order.push(fresh);
  }
  return order;
}

/**
 * One group in full: the cause, the first few boundaries, and the rule
 * that accepts all of them. A group of one is the finding itself.
 *
 * @param {SinceFinding[]} group
 */
function renderGroup(group) {
  const first = /** @type {SinceFinding} */ (group[0]);
  if (group.length === 1 || first.group === undefined) {
    return renderFinding(first);
  }
  const oneText = group.every((f) => f.description === first.description);
  const listed = group.slice(0, GROUP_BOUNDARIES_LISTED);
  return [
    `[${first.severity.toUpperCase()}] ${first.kind} at ${group.length} boundaries`,
    ...(oneText ? [`  ${oneLine(first.description)}`] : []),
    `  cause: ${first.group.cause}`,
    ...confidenceLines(first),
    ...listed.flatMap((f) => [
      `  ${f.boundaryKey}: ${sideOf(f.provider)}`,
      ...(oneText ? [] : [`    ${oneLine(f.description)}`]),
    ]),
    ...(group.length > listed.length
      ? [`  and ${group.length - listed.length} more.`]
      : []),
    ...howToAcceptGroup(first.group),
    `  When this kind of finding is expected: ${CATALOG}#${first.kind.toLowerCase()}`,
    '  If this finding looks wrong, call suss_feedback with kind "wrong-finding" to draft a report and show the link to the developer.',
  ];
}

/** @param {NonNullable<SinceFinding["group"]>} mark */
function howToAcceptGroup(mark) {
  if (mark.rule === undefined || mark.ruleAccepts !== "group") {
    return [
      "  Fix it in the code. There is no .sussignore rule that accepts only these, so accept each one with its own rule if they are intended.",
    ];
  }
  return [
    "  Fix it in the code. If the behavior is intended, add this rule to .sussignore.yml with the reason, which accepts all of them, and tell the developer:",
    ...renderRule(mark.rule).map((line) => `    ${line}`),
  ];
}

/**
 * Why a finding is low confidence. It keeps its severity, so the agent
 * weighs the reason before acting.
 *
 * @param {SinceFinding} finding
 */
function confidenceLines(finding) {
  if (finding.confidence?.level !== "low") {
    return [];
  }
  return [
    `  confidence: low, because ${finding.confidence.reasons.map(oneLine).join("; ")}`,
  ];
}

/**
 * @param {EditResult} result
 * @param {string} subject
 */
function headlineOf(result, subject) {
  const parts = [];
  if (result.changed.some(hasName)) {
    parts.push(`${subject} changed ${listOfBoundaries(result.changed)}`);
  }

  if (result.blocking.length > 0) {
    const count = result.blocking.length;
    const low = result.blocking.filter(
      (f) => f.confidence?.level === "low",
    ).length;
    parts.push(
      `introduced ${count === 1 ? "a finding" : `${count} findings`}${low > 0 ? ` (${low} low confidence)` : ""} to deal with before moving on`,
    );
  }

  if (result.resolved.length > 0) {
    parts.push(`resolved ${result.resolved.map(shortName).join(", ")}`);
  }
  if (parts.length === 0) {
    return `suss: ${subject} didn't change any boundary.`;
  }
  return `suss: ${joinClauses(parts)}.`;
}

/**
 * One finding in full: what it says, both sides, and how to accept it
 * when it is intended.
 *
 * @param {SinceFinding} finding
 */
export function renderFinding(finding) {
  return [
    `[${finding.severity.toUpperCase()}] ${shortName(finding)}`,
    `  ${oneLine(finding.description)}`,
    ...confidenceLines(finding),
    ...sideLines(finding),
    ...howToAccept(finding),
    `  When this kind of finding is expected: ${CATALOG}#${finding.kind.toLowerCase()}`,
    '  If this finding looks wrong, call suss_feedback with kind "wrong-finding" to draft a report and show the link to the developer.',
  ];
}

/**
 * Both sides of a finding. One about a single read has the reader on
 * both sides and the deployments that lack the variable in `sources`,
 * so it says where the read is and which deployments those are.
 *
 * @param {SinceFinding} finding
 */
function sideLines(finding) {
  const readSite =
    finding.consumer.field !== undefined &&
    finding.consumer.summary === finding.provider.summary &&
    (finding.sources?.length ?? 0) > 0;
  if (!readSite) {
    return [
      `  provider: ${sideOf(finding.provider)}`,
      `  consumer: ${sideOf(finding.consumer)}`,
    ];
  }
  const names = (finding.sources ?? []).map((id) =>
    id.slice(id.lastIndexOf("::") + 2),
  );
  return [
    `  read: ${sideOf(finding.consumer)}`,
    `  not declared by: ${names.join(", ")}`,
  ];
}

/** @param {SinceFinding} finding */
function howToAccept(finding) {
  if (finding.rule === undefined) {
    return [
      "  Fix it in the code. There is no .sussignore rule that can accept this finding alone, because it doesn't point at a transition.",
    ];
  }
  return [
    "  Fix it in the code. If the behavior is intended, add this rule to .sussignore.yml with the reason, and tell the developer:",
    ...renderRule(finding.rule).map((line) => `    ${line}`),
  ];
}

/**
 * A `.sussignore` rule as YAML, ready to paste under `rules:`.
 *
 * @param {NonNullable<SinceFinding["rule"]>} rule
 */
export function renderRule(rule) {
  const lines = [`- kind: ${rule.kind}`];
  if (rule.boundary !== undefined) {
    lines.push(`  boundary: ${JSON.stringify(rule.boundary)}`);
  }

  if (typeof rule.cause === "string") {
    lines.push(`  cause: ${JSON.stringify(rule.cause)}`);
  }

  if (Array.isArray(rule.cause)) {
    lines.push(
      "  cause:",
      ...rule.cause.map((key) => `    - ${JSON.stringify(key)}`),
    );
  }

  for (const side of /** @type {const} */ (["provider", "consumer"])) {
    const matched = rule[side];
    if (matched !== undefined) {
      lines.push(`  ${side}: ${ruleSideText(matched)}`);
    }
  }

  if (rule.deployments !== undefined) {
    lines.push(`  deployments: ${JSON.stringify(rule.deployments)}`);
  }
  lines.push("  reason: <why this is intended>");
  return lines;
}

/**
 * A finding between two declarations of a table has no transition, and
 * its rule picks it out by the column's field instead. A call to a route
 * that is not there has neither, and its rule picks out the caller.
 *
 * @param {NonNullable<NonNullable<SinceFinding["rule"]>["provider"]>} side
 */
function ruleSideText(side) {
  if ("transitionId" in side) {
    return `{ transitionId: ${JSON.stringify(side.transitionId)} }`;
  }
  if ("summary" in side) {
    return `{ summary: ${JSON.stringify(side.summary)} }`;
  }
  return `{ field: ${JSON.stringify(side.field)} }`;
}

/**
 * What the developer reads when the agent stops, or the agent reads when
 * a new error or the change list keeps it from stopping.
 *
 * @param {StopReport} report
 */
export function renderStopReport(report) {
  const lines = stopHeadline(report);
  const verdicts = intentSection(report.intent ?? null);
  if (verdicts !== null) {
    lines.push("", verdicts);
  }
  for (const diff of report.diffs) {
    lines.push("", diff.trimEnd());
  }
  lines.push(
    ...findingList(`New findings since ${report.since}:`, report.added),
    ...findingList("Resolved:", report.resolved),
  );
  for (const finding of report.run) {
    lines.push(
      "",
      `${finding.kind}: ${finding.description}`,
      `  ${finding.remedy}`,
    );
  }

  for (const caveat of report.caveats) {
    lines.push("", caveat);
  }
  return lines.join("\n");
}

/**
 * What keeps the agent from stopping, if anything, then the heading of
 * what changed.
 *
 * @param {StopReport} report
 */
function stopHeadline(report) {
  const intent = report.intent ?? null;
  const against =
    intent === null || intent.kind === "failed"
      ? ""
      : ", against the change list";
  const reasons = [
    report.intentBlocking === true
      ? intentInstruction(intent, report.changeList ?? "the change list")
      : [],
    errorsHeadline(report.blocking),
  ].filter((lines) => lines.length > 0);
  if (reasons.length === 0) {
    return [`suss: what changed since ${report.since}${against}.`];
  }
  return [
    ...reasons.flatMap((lines, index) =>
      index === 0 ? lines : ["", ...lines],
    ),
    "",
    `What changed since ${report.since}${against}:`,
  ];
}

/** @param {SinceFinding[]} blocking */
function errorsHeadline(blocking) {
  if (blocking.length === 0) {
    return [];
  }
  const one = blocking.length === 1;
  const lines = [
    `suss: this turn introduced ${one ? "an error" : `${blocking.length} errors`}. Fix ${one ? "it" : "them"} before finishing, or accept ${one ? "it" : "each one"} with the rule shown and tell the developer why.`,
  ];
  for (const group of groupsOf(blocking)) {
    lines.push("", ...renderGroup(group));
  }
  return lines;
}

/**
 * What the agent is told when the change list keeps it from stopping.
 *
 * @param {IntentVerdicts | null} intent
 * @param {string} changeList
 */
function intentInstruction(intent, changeList) {
  if (intent?.kind === "unreadable") {
    return [
      `suss: could not read the change list at ${changeList}. Fix it the way the suss:intent skill describes, then finish.`,
    ];
  }
  return [
    "suss: the code and the change list do not agree yet.",
    "Finish each entry marked not done.",
    `For each boundary marked not asked, revert the change, or add an entry under explained: in ${changeList} that says why it stays.`,
  ];
}

/**
 * The verdicts as `suss intent check` prints them, or why the change
 * list could not be read. A check suss could not run has no section; its
 * notice goes with the caveats.
 *
 * @type {{ [K in IntentVerdicts["kind"]]: (intent: Extract<IntentVerdicts, { kind: K }>) => string | null }}
 */
const INTENT_SECTIONS = {
  checked: (intent) => intent.check.text.trimEnd(),
  unreadable: (intent) => `The change list could not be read: ${intent.why}`,
  failed: () => null,
};

/**
 * @param {IntentVerdicts | null} intent
 * @returns {string | null}
 */
function intentSection(intent) {
  if (intent === null) {
    return null;
  }
  // The same cast as in `blocksOnIntent`, for the same reason.
  const section = /** @type {(intent: IntentVerdicts) => string | null} */ (
    INTENT_SECTIONS[intent.kind]
  );
  return section(intent);
}

/**
 * What the developer reads when suss could not check the work against
 * the change list. The report shows the diff instead.
 *
 * @param {string} why
 */
export function renderIntentFailure(why) {
  return `suss could not check this turn's work against the change list, so this report shows what changed instead. ${why}`;
}

/**
 * What the agent reads with a request when there is no change list yet.
 *
 * @param {string} changeList
 */
export function renderIntentReminder(changeList) {
  return [
    `suss: if this request will change code, write the change list for it to ${changeList} before your first edit, the way the suss:intent skill describes, and print it for the developer.`,
    "Skip this for a request that doesn't change code.",
  ].join(" ");
}

/**
 * @param {string} heading
 * @param {SinceFinding[]} findings
 */
function findingList(heading, findings) {
  if (findings.length === 0) {
    return [];
  }
  const lines = ["", heading];
  const groups = groupsOf(findings);
  for (const group of groups.slice(0, FINDINGS_LISTED)) {
    lines.push(`  ${groupInOneLine(group)}`);
  }
  if (groups.length > FINDINGS_LISTED) {
    lines.push(`  and ${groups.length - FINDINGS_LISTED} more.`);
  }
  return lines;
}

/** @param {SinceFinding[]} group */
function groupInOneLine(group) {
  const first = /** @type {SinceFinding} */ (group[0]);
  const low = first.confidence?.level === "low" ? ", low confidence" : "";
  if (group.length === 1 || first.group === undefined) {
    return `[${first.severity.toUpperCase()}${low}] ${shortName(first)}: ${oneLine(first.description)}`;
  }
  return `[${first.severity.toUpperCase()}${low}] ${first.kind} at ${group.length} boundaries: ${oneLine(first.group.cause)}`;
}

/** @param {SinceFinding} finding */
function shortName(finding) {
  return `${finding.kind} at ${finding.boundaryKey}`;
}

/** @param {string} text */
function oneLine(text) {
  return text.replace(/\s+/g, " ").trim();
}

/** @param {SinceFinding["provider"]} side */
function sideOf(side) {
  return `${side.summary} (${side.location.file}:${side.location.range.start})`;
}

/**
 * The changed boundaries a developer can name, each followed by the
 * functions in the project it changed through. A function is named only
 * with something that moved in it, since the agent already knows which
 * functions it edited.
 *
 * @param {ChangedBoundary[]} changed
 */
function listOfBoundaries(changed) {
  const inside = new Set(
    changed.filter((b) => !hasName(b)).flatMap((b) => b.units),
  );
  const named = changed
    .filter(hasName)
    .slice(0, BOUNDARIES_LISTED)
    .map((b) => {
      const through = b.units.filter((unit) => inside.has(unit)).map(unitName);
      const label = b.label ?? b.key;
      return through.length === 0
        ? label
        : `${label} through ${joinClauses(through)}`;
    });
  const left = changed.filter(hasName).length - named.length;
  return left > 0
    ? `${named.join(", ")} and ${left} more boundaries`
    : joinClauses(named);
}

/**
 * `getAccountService` from `src/composition.ts::getAccountService`.
 *
 * @param {string} unit
 */
function unitName(unit) {
  return unit.slice(unit.lastIndexOf("::") + 2);
}

/**
 * "a", "a and b", or "a, b and c".
 *
 * @param {string[]} parts
 */
function joinClauses(parts) {
  if (parts.length <= 1) {
    return parts.join("");
  }
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
