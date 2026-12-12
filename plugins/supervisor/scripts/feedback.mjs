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
/** @typedef {{ crash: Report, "support-request": Report }} Reports */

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
 * What to offer when suss read nothing in the project. From here a crash
 * and a project no pack matched look the same, so both are offered.
 *
 * @param {Reports | null} reports
 */
export function unreadProjectOffer(reports) {
  if (reports === null) {
    return "";
  }
  return [
    "",
    `If suss crashed, report it. Nothing is posted until you submit the form: ${reports.crash.link}`,
    `If suss has no pack for this project's framework, search the Ideas category for a request and vote for it, or start one: ${reports["support-request"].search}`,
  ].join("\n");
}

/** @param {unknown} value */
function isReport(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (/** @type {Report} */ (value).link) === "string" &&
    typeof (/** @type {Report} */ (value).offer) === "string"
  );
}
