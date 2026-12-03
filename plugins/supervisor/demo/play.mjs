/**
 * Plays a recorded Claude Code session through the hooks, with no
 * Claude Code involved.
 *
 * It copies a fixture to a temporary directory: by default the orders
 * fixture, an Express service and a fetch client in one project. Then it
 * feeds each hook the event recorded in a `.events.json` file beside
 * this one, applying an Edit or Write event's change to the file first,
 * the way the tool has already written it by the time PostToolUse fires.
 *
 * The demos need the built CLI, so run `npm run build` first.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, "..");
const FIXTURES = path.resolve(PLUGIN_ROOT, "../../fixtures");

/**
 * @typedef {{ hook: string, input: Record<string, unknown> }} RecordedEvent
 * @typedef {{
 *   hook: string,
 *   input: Record<string, unknown>,
 *   status: number | null,
 *   stdout: string,
 *   stderr: string,
 *   output: Record<string, unknown> | null,
 * }} Step
 */

/**
 * Plays the recorded session in a fresh copy of the fixture and returns
 * what each hook printed. The copy is removed afterwards unless `keep`
 * is set.
 *
 * @param {string} events the recording's file name in this directory
 * @param {{ keep?: boolean, env?: Record<string, string>, fixture?: string }} [options]
 */
export function playRecorded(events, options = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "suss-demo-"));
  fs.cpSync(
    path.join(FIXTURES, options.fixture ?? "supervisor-orders"),
    project,
    {
      recursive: true,
      filter: (source) => !source.split(path.sep).includes(".suss"),
    },
  );
  /** @type {RecordedEvent[]} */
  const recorded = JSON.parse(
    fs
      .readFileSync(path.join(HERE, events), "utf8")
      .replaceAll("<project>", project.split(path.sep).join("/")),
  );

  /** @type {Step[]} */
  const steps = [];
  try {
    for (const event of recorded) {
      applyChange(event.input);
      steps.push(runHook(event, project, options.env ?? {}));
    }
  } finally {
    if (options.keep !== true) {
      fs.rmSync(project, { recursive: true, force: true });
    }
  }
  return { project, steps };
}

/** @type {Record<string, (input: Record<string, string>) => void>} */
const TOOLS = {
  Edit: (edit) => {
    const before = fs.readFileSync(edit.file_path, "utf8");
    if (!before.includes(edit.old_string)) {
      throw new Error(
        `${edit.file_path} does not contain the text the recorded edit replaces`,
      );
    }
    fs.writeFileSync(
      edit.file_path,
      before.replace(edit.old_string, edit.new_string),
    );
  },
  Write: (write) => {
    fs.mkdirSync(path.dirname(write.file_path), { recursive: true });
    fs.writeFileSync(write.file_path, write.content);
  },
};

/**
 * Writes an Edit or Write event's change into the file, as the tool does
 * before the PostToolUse hook runs.
 *
 * @param {Record<string, unknown>} input
 */
function applyChange(input) {
  const apply = TOOLS[String(input.tool_name)];
  if (apply === undefined) {
    return;
  }
  apply(/** @type {Record<string, string>} */ (input.tool_input));
}

/**
 * @param {RecordedEvent} event
 * @param {string} project
 * @param {Record<string, string>} env
 * @returns {Step}
 */
export function runHook(event, project, env) {
  const run = spawnSync(
    process.execPath,
    [path.join(PLUGIN_ROOT, "scripts", "hook.mjs"), event.hook],
    {
      input: JSON.stringify(event.input),
      encoding: "utf8",
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: project,
        CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT,
        // A CI runner can be slow enough to miss the five-second edit
        // budget, and the demo is about what the hooks say, not when.
        SUSS_SUPERVISOR_EDIT_MS: "60000",
        ...env,
      },
    },
  );
  const stdout = run.stdout.trim();
  return {
    hook: event.hook,
    input: event.input,
    status: run.status,
    stdout,
    stderr: run.stderr,
    output: stdout.length > 0 ? JSON.parse(stdout) : null,
  };
}

/**
 * The transcript a person reads: which hook ran, after which edit, and
 * what it printed, with the text unescaped.
 *
 * @param {Step[]} steps
 */
export function transcriptOf(steps) {
  return steps
    .map((step) => [headingOf(step), ...bodyOf(step.output)].join("\n"))
    .join("\n\n");
}

/** @param {Step} step */
function headingOf(step) {
  const toolInput = /** @type {{ file_path?: string } | undefined} */ (
    step.input.tool_input
  );
  const file =
    toolInput?.file_path === undefined
      ? ""
      : ` after ${step.input.tool_name === "Write" ? "a Write to" : "an Edit to"} ${path.relative(String(step.input.cwd), toolInput.file_path)}`;
  return `== ${step.input.hook_event_name}${file}`;
}

/** @param {Record<string, unknown> | null} output */
function bodyOf(output) {
  if (output === null) {
    return ["(doesn't print anything)"];
  }
  const specific = /** @type {{ additionalContext?: string } | undefined} */ (
    output.hookSpecificOutput
  );
  if (output.decision === "block") {
    return ["decision: block", String(output.reason)];
  }
  if (specific?.additionalContext !== undefined) {
    return ["additionalContext:", specific.additionalContext];
  }
  if (typeof output.systemMessage === "string") {
    return ["systemMessage:", output.systemMessage];
  }
  return [JSON.stringify(output)];
}
