/**
 * The guided form of `suss init`.
 *
 * The printed form lists the commands to run, which suits a script or a
 * user who wants to see what a tool will do first. A person trying suss
 * for the first time would instead have to copy four commands in order.
 *
 * With a terminal attached, init turns the same findings into offers:
 * install suss, run the first check, add a suppressions file, add a
 * CI step. Nothing is written to disk until the user accepts one. Without
 * a terminal, init prints the commands, which CI jobs that pipe
 * `suss init` rely on. `--write` prints them and then writes the setup
 * without asking, for an agent that has no terminal to answer in.
 */

import fs from "node:fs";
import path from "node:path";

import * as p from "@clack/prompts";

import {
  agentInstructionFilesLeftAlone,
  agentInstructionFilesToUpdate,
  writeAgentInstructions,
} from "./agentInstructions.js";
import {
  declaredPacks,
  readCommands,
  recognizedWithoutPackSentence,
  SUSS_CLI_PACKAGE,
  SUSS_INSTALL_COMMAND,
  unnamedLanguageSentence,
  unnamedLanguages,
} from "./init.js";
import { formatInitTargets, initJson } from "./initReports.js";
import { findInitTargets } from "./initTargets.js";
import { whyLeftAlone } from "./leftAlone.js";
import { run } from "./processRun.js";
import {
  PROJECT_FILE,
  projectFileFor,
  readProjectFile,
} from "./projectFile.js";
import { writeProjectSetup } from "./projectSetup.js";
import { DEFAULT_SUPPRESSIONS_FILENAMES } from "./suppressionsLoader.js";
import { unreadSourceUnder } from "./unreadSource.js";

import type { InitTarget } from "./initTargets.js";
import type { SetupLine } from "./projectSetup.js";
import type { UnreadSource } from "./unreadSource.js";

export interface InteractiveInitOptions {
  dir?: string;
  /** Force the printed form even with a terminal attached. */
  plain?: boolean;
  /** Print what init found as JSON, and write nothing. */
  json?: boolean;
  /**
   * Print the commands, then write the setup without asking. An agent
   * setting a project up has no terminal to answer the guided form in.
   */
  write?: boolean;
  /** With `write`, replace a `suss.json` that is already there. */
  overwrite?: boolean;
}

export async function initInteractive(
  options: InteractiveInitOptions = {},
): Promise<number> {
  const root = path.resolve(options.dir ?? process.cwd());
  if (options.json !== true && options.overwrite !== true) {
    // Throws on a pack the other commands refuse. Without this, init would
    // report a project that's set up and leave the file as it is.
    readProjectFile(root);
  }

  const targets = await findInitTargets(root);
  const unread = await unreadSourceUnder(root, targets);

  if (options.json === true) {
    process.stdout.write(
      `${JSON.stringify(initJson(root, targets, unread), null, 2)}\n`,
    );
    return 0;
  }

  if (options.write === true) {
    process.stdout.write(formatInitTargets(root, targets, unread));
    process.stdout.write(
      writtenWithoutAsking(root, targets, unread, options.overwrite === true),
    );
    return 0;
  }

  if (options.plain === true || !p.isTTY(process.stdout) || p.isCI()) {
    process.stdout.write(formatInitTargets(root, targets, unread));
    return 0;
  }

  p.intro("suss init");

  // With no packs to install, the setup still reports what suss could
  // not read, so the user knows why nothing matched.
  const withPacks = targets.filter(
    (target) => declaredPacks(target.report).length > 0,
  );
  if (withPacks.length === 0) {
    p.log.warn(`suss didn't find anything in ${root} that matches a pack.`);
    p.note(
      "suss reads code through a pack per framework, client, or schema it\nrecognizes, and this directory doesn't use any of them. `suss --help` lists them.",
      "No packs to suggest",
    );
    reportRecognizedWithoutPack(targets);
    reportUnread(targets);
    reportUnnamedLanguages(targets);
    reportUnreadSource(unread);
    p.outro("Nothing to set up.");
    return 0;
  }

  reportRecognizedWithoutPack(targets);
  reportUnread(targets);
  reportUnreadSource(unread);

  const chosen = await chooseTargets(withPacks);
  if (chosen === null) {
    p.cancel("Left everything as it was.");
    return 0;
  }

  showFindings(chosen);

  const installed = await offerInstall(root);
  if (installed === "cancelled") {
    p.cancel("Left everything as it was.");
    return 0;
  }

  await offerFirstRun(root, chosen, installed === "installed");
  await offerSuppressions(root);
  await offerCi(root, chosen);
  await offerProjectFile(root, chosen);
  await offerAgentInstructions(
    root,
    [
      ...chosen,
      ...targets.filter((target) => declaredPacks(target.report).length === 0),
    ],
    unread,
  );

  p.outro("Done. Re-run `suss check --dir summaries/` whenever code changes.");
  return 0;
}

function reportRecognizedWithoutPack(targets: InitTarget[]): void {
  const names = new Set(
    targets.flatMap((target) => target.report.recognizedWithoutPack ?? []),
  );
  for (const name of names) {
    p.log.warn(recognizedWithoutPackSentence(name));
  }
}

function reportUnread(targets: InitTarget[]): void {
  for (const target of targets) {
    for (const entry of target.report.unread ?? []) {
      const where =
        target.directory === "." || entry.aboutRepository === true
          ? entry.where
          : path.join(target.directory, entry.where);
      p.log.warn(`${where}: ${entry.reason}`);
    }
  }
}

function reportUnreadSource(unread: readonly UnreadSource[]): void {
  for (const entry of unread) {
    p.log.warn(`${entry.directory}: ${entry.reasons.join("; ")}`);
  }
}

function reportUnnamedLanguages(targets: InitTarget[]): void {
  const uncovered = targets.flatMap((target) =>
    unnamedLanguages(target.report),
  );
  if (uncovered.length === 0) {
    return;
  }

  for (const language of new Set(uncovered)) {
    p.log.warn(unnamedLanguageSentence(language));
  }

  p.note(
    "Name one yourself with -f, and `suss --help` lists them all.",
    "Reading it anyway",
  );
}

/**
 * `init --write`: writes the setup for every project with packs, the
 * selection the guided form starts with, and refreshes the suss section
 * in the repository's coding-agent instruction files.
 */
function writtenWithoutAsking(
  root: string,
  targets: InitTarget[],
  unread: readonly UnreadSource[],
  overwrite: boolean,
): string {
  const withPacks = targets.filter(
    (target) => declaredPacks(target.report).length > 0,
  );
  if (withPacks.length === 0) {
    return "\nThere is no pack for anything in this directory. init didn't write anything.\n";
  }

  const lines: string[] = [];
  if (!overwrite && fs.existsSync(path.join(root, PROJECT_FILE))) {
    lines.push(
      `${PROJECT_FILE} is already here, so init left it alone. Pass --overwrite as well to replace it with what init found.`,
    );
  } else {
    lines.push(...writeProjectSetup(root, withPacks).map((line) => line.text));
  }

  lines.push(
    ...writeAgentInstructions(root, targets, unread).map((line) => line.text),
  );
  return `\n${lines.join("\n")}\n`;
}

async function chooseTargets(
  targets: InitTarget[],
): Promise<InitTarget[] | null> {
  if (targets.length === 1) {
    return targets;
  }

  p.log.info(
    `${targets.length} of the projects here have something suss can read.`,
  );

  const selected = await p.multiselect({
    message: "Which should suss set up?",
    options: targets.map((t) => ({
      value: t.directory,
      label: t.label,
      hint: t.report.suggestions.map((s) => s.name).join(", "),
    })),
    initialValues: targets.map((t) => t.directory),
    required: false,
  });

  if (p.isCancel(selected)) {
    return null;
  }
  const picked = targets.filter((t) => selected.includes(t.directory));
  return picked.length === 0 ? null : picked;
}

function showFindings(targets: InitTarget[]): void {
  for (const target of targets) {
    const lines = target.report.suggestions
      .map((s) => `${s.name.padEnd(16)} ${s.because}`)
      .join("\n");
    p.note(lines, target.directory === "." ? "Found" : target.directory);
  }
}

interface Progress {
  /** Called with each line the command prints, so the spinner can show progress. */
  saw: (line: string) => void;
  stop: (message: string) => void;
}

/**
 * Shows seconds elapsed and the last line the command printed, so the
 * user can tell a long install from a hang.
 */
function startProgress(label: string): Progress {
  const spin = p.spinner();
  spin.start(label);

  const started = Date.now();
  let latest = "";

  const redraw = (): void => {
    const seconds = Math.round((Date.now() - started) / 1000);
    const elapsed = seconds < 1 ? label : `${label} (${seconds}s)`;
    spin.message(latest === "" ? elapsed : `${elapsed}  ${latest}`);
  };

  const tick = setInterval(redraw, 1000);
  tick.unref?.();

  return {
    saw: (line) => {
      latest = summarize(line);
      redraw();
    },
    stop: (message) => {
      clearInterval(tick);
      spin.stop(message);
    },
  };
}

function summarize(line: string): string {
  const withoutPrefix = line.replace(
    /^npm (http|warn|notice|verb|sill)\s+/,
    "",
  );
  // npm's http lines look like "fetch GET 200 <url> 43ms", and the
  // package being fetched is the last path segment.
  const fetched = withoutPrefix.match(/https?:\/\/\S*?\/([^/\s]+)\/-\//);
  const text = fetched?.[1] ?? withoutPrefix;
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

type InstallOutcome = "installed" | "skipped" | "cancelled";

async function offerInstall(root: string): Promise<InstallOutcome> {
  const answer = await p.confirm({
    message: `Install ${SUSS_CLI_PACKAGE} as a devDependency? It includes the packs above.`,
    initialValue: true,
  });
  if (p.isCancel(answer)) {
    return "cancelled";
  }
  if (!answer) {
    p.log.info(
      `Skipped. Run this when you want it:\n  ${SUSS_INSTALL_COMMAND}`,
    );
    return "skipped";
  }

  const progress = startProgress(`Installing ${SUSS_CLI_PACKAGE}`);
  const result = await run(
    "npm",
    ["install", "--save-dev", "--loglevel", "http", SUSS_CLI_PACKAGE],
    root,
    progress.saw,
  );
  if (result.code === 0) {
    progress.stop(`Installed ${SUSS_CLI_PACKAGE}`);
    return "installed";
  }

  progress.stop("Install failed");
  p.log.error(lastLines(result.output, 6));
  p.log.info(
    `Everything else is as it was. To retry:\n  ${SUSS_INSTALL_COMMAND}`,
  );
  return "skipped";
}

async function offerFirstRun(
  root: string,
  targets: InitTarget[],
  installed: boolean,
): Promise<void> {
  const commands = targets.flatMap((t) => runCommandsFor(t));
  if (commands.length === 0) {
    return;
  }

  if (!installed) {
    p.log.info(
      `Once suss is installed:\n${commands.map((c) => `  ${c.display}`).join("\n")}`,
    );
    return;
  }

  const answer = await p.confirm({
    message: "Read the code now and compare what it finds?",
    initialValue: true,
  });
  if (p.isCancel(answer) || !answer) {
    p.log.info(
      `When you are ready:\n${commands.map((c) => `  ${c.display}`).join("\n")}`,
    );
    return;
  }

  for (const command of commands) {
    const missing = (command.needsConfig ?? []).filter(
      (file) => !fs.existsSync(path.join(root, file)),
    );
    if (missing.length > 0) {
      p.log.warn(
        `Skipping \`${command.display}\`: write ${missing.join(", ")} first, then run it. A pack that needs one doesn't read anything without it.`,
      );
      continue;
    }

    const leftAlone = whyLeftAlone(root, command.output);
    if (leftAlone !== null) {
      p.log.warn(leftAlone);
      continue;
    }

    const progress = startProgress(command.display);
    const result = await run(command.bin, command.args, root, progress.saw);
    // `check` exits non-zero when it finds something, so only a crash
    // counts as a failure here.
    if (result.code === 0 || command.findingsAreExpected) {
      progress.stop(command.display);
    } else {
      progress.stop(`${command.display} failed`);
      p.log.error(lastLines(result.output, 8));
      return;
    }
    if (command.showOutput) {
      p.log.message(lastLines(result.output, 20));
    }
  }
}

interface RunnableCommand {
  bin: string;
  args: string[];
  display: string;
  showOutput?: boolean;
  findingsAreExpected?: boolean;
  /** Config files that a pack in this command cannot run without. */
  needsConfig?: string[];
  /** The summaries file it writes, from the root. */
  output: string;
}

/** The same commands the printed form shows, minus an extract that would come back empty. */
function runCommandsFor(target: InitTarget): RunnableCommand[] {
  return readCommands(target.report, target.directory)
    .filter((command) => !command.effectsOnly)
    .map((command) => ({
      bin: "npx",
      args: ["suss", ...command.args],
      display: `suss ${command.args.join(" ")}`,
      output: command.output,
      ...(command.needsConfig.length > 0
        ? { needsConfig: command.needsConfig }
        : {}),
    }));
}

/**
 * Offers to write the project file, so later commands know which specs
 * and templates this project has. Without it, init is the only place that
 * finds them, and a run that leaves one out pairs those boundaries with
 * nothing and cannot say why.
 */
async function offerProjectFile(
  root: string,
  chosen: InitTarget[],
): Promise<void> {
  if (fs.existsSync(path.join(root, PROJECT_FILE))) {
    return;
  }

  const found = chosen.some(
    (target) => projectFileFor(target.report, target.directory) !== null,
  );
  if (!found) {
    return;
  }

  const answer = await p.confirm({
    message: `Write ${PROJECT_FILE}, so later runs know what this project declares?`,
    initialValue: true,
  });
  if (p.isCancel(answer) || !answer) {
    return;
  }

  for (const line of writeProjectSetup(root, chosen)) {
    LOG_BY_TONE[line.tone](line.text);
  }
}

const LOG_BY_TONE: Record<SetupLine["tone"], (text: string) => void> = {
  done: (text) => p.log.success(text),
  note: (text) => p.log.warn(text),
};

async function offerAgentInstructions(
  root: string,
  targets: readonly InitTarget[],
  unread: readonly UnreadSource[],
): Promise<void> {
  for (const leftAlone of agentInstructionFilesLeftAlone(root)) {
    p.log.warn(leftAlone);
  }

  const files = agentInstructionFilesToUpdate(root, targets, unread);
  if (files.length === 0) {
    return;
  }

  const answer = await p.confirm({
    message: `Write the suss section to ${joinFileList(files)}?`,
    initialValue: true,
  });
  if (p.isCancel(answer) || !answer) {
    return;
  }

  for (const result of writeAgentInstructions(root, targets, unread)) {
    if (result.status === "created" || result.status === "updated") {
      p.log.success(result.text);
    }
  }
}

function joinFileList(files: readonly string[]): string {
  if (files.length <= 1) {
    return files[0] ?? "";
  }

  return `${files.slice(0, -1).join(", ")} and ${files.at(-1)}`;
}

async function offerSuppressions(root: string): Promise<void> {
  const file = path.join(root, ".sussignore.json");
  const existing = DEFAULT_SUPPRESSIONS_FILENAMES.some((name) =>
    fs.existsSync(path.join(root, name)),
  );
  if (existing) {
    return;
  }

  const leftAlone = whyLeftAlone(root, ".sussignore.json");
  if (leftAlone !== null) {
    p.log.warn(leftAlone);
    return;
  }

  const answer = await p.confirm({
    message: "Add a .sussignore for findings you decide to accept?",
    initialValue: false,
  });
  if (p.isCancel(answer) || !answer) {
    return;
  }

  // The schema rejects unknown keys, so the starter explains itself in an
  // example rule's `reason` instead of in a `$comment` key.
  const starter = {
    version: 1,
    rules: [
      {
        kind: "unhandledProviderCase",
        boundary: "GET /example/*",
        effect: "hide",
        reason:
          "replace this example with a decision of your own, and say why you made it",
      },
    ],
  };
  fs.writeFileSync(file, `${JSON.stringify(starter, null, 2)}\n`);
  p.log.success("Wrote .sussignore.json with one example rule");
}

async function offerCi(root: string, targets: InitTarget[]): Promise<void> {
  const file = path.join(root, ".github", "workflows", "suss.yml");
  if (fs.existsSync(file)) {
    return;
  }

  const leftAlone = whyLeftAlone(root, ".github/workflows/suss.yml");
  if (leftAlone !== null) {
    p.log.warn(leftAlone);
    return;
  }

  const answer = await p.confirm({
    message:
      "Add a GitHub Actions workflow that runs this on every pull request?",
    initialValue: false,
  });
  if (p.isCancel(answer) || !answer) {
    return;
  }

  const steps = targets
    .flatMap((t) => runCommandsFor(t))
    .map((c) => `          npx ${c.display}`)
    .join("\n");

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    `name: suss

on: pull_request

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
      - run: npm ci

      - name: Read both sides of every boundary
        run: |
${steps}

      # check exits non-zero when it finds anything at error severity,
      # so this step is the gate. Add --fail-on warning to gate harder.
      - name: Compare them
        run: npx suss check --dir summaries/
`,
  );
  p.log.success("Wrote .github/workflows/suss.yml");
}

function lastLines(text: string, count: number): string {
  return text.trimEnd().split("\n").slice(-count).join("\n");
}
