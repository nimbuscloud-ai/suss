/**
 * The report links the plugin offers when suss fails, asked of suss with
 * `suss feedback --json`, so the plugin never builds a link of its own.
 * The MCP server may be what failed, so these come from the CLI, and the
 * plugin does not send the agent to `suss_feedback`.
 *
 * Asking never fails. A suss from before `suss feedback`, or one that
 * cannot start, gives no links, and the message goes out without them.
 */

import { findSuss, runSuss } from "./suss.mjs";

/** @typedef {import("./types.js").SussRun} SussRun */
/** @typedef {(args: string[]) => Promise<SussRun>} RunSuss */
/** @typedef {{ link: string, search: string | null, offer: string }} Report */
/** @typedef {{ crash: Report, "support-request": Report, slow?: Report }} Reports `slow` is missing in a suss from before that kind. */

/** A hook waits this long at most, so a suss that hangs does not keep the agent waiting. */
export const FEEDBACK_LIMIT_MS = 10_000;

/**
 * Every kind's report, or null when suss gave none.
 *
 * @param {RunSuss} run
 * @returns {Promise<Reports | null>}
 */
export async function askForReports(run) {
  try {
    const parsed = JSON.parse((await run(["feedback", "--json"])).stdout);
    return isReport(parsed?.crash) && isReport(parsed?.["support-request"])
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/**
 * The crash offer to end a failure message with, for a hook or the MCP
 * launcher, which have no worker to run suss for them.
 *
 * @param {string} projectDir
 * @param {string} pluginRoot
 * @returns {Promise<string>}
 */
export async function crashOfferFor(projectDir, pluginRoot) {
  const suss = findSuss(projectDir, pluginRoot);
  const reports = await askForReports((args) =>
    runSuss(suss, args, { cwd: projectDir, timeoutMs: FEEDBACK_LIMIT_MS }),
  );
  return reports === null ? "" : `\n${reports.crash.offer}`;
}

/**
 * What to offer when suss read nothing in the project. A run stopped at
 * its time limit was slow. For any other, a crash and a project no pack
 * matched look the same from here, so both are offered.
 *
 * @param {Reports | null} reports
 * @param {Pick<SussRun, "late">} run
 */
export function unreadProjectOffer(reports, run) {
  if (reports === null) {
    return "";
  }

  if (run.late === true && isReport(reports.slow)) {
    return `\n${reports.slow.offer}`;
  }

  return [
    "",
    `If suss crashed, report it. Nothing is posted until you submit the form: ${reports.crash.link}`,
    `If suss has no pack for this project's framework, search the Ideas category for a request and vote for it, or start one: ${reports["support-request"].search}`,
  ].join("\n");
}

/**
 * @param {unknown} value
 * @returns {value is Report}
 */
function isReport(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (/** @type {Report} */ (value).link) === "string" &&
    typeof (/** @type {Report} */ (value).offer) === "string"
  );
}
