/**
 * Writes a marked suss section into the instruction files coding agents
 * read (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules/suss.mdc` and the rest).
 *
 * The section combines the shared instructions text, a map of what suss
 * reads and doesn't read in this repository from `init`'s own report data,
 * and shell `suss ask` commands for background agents without an MCP
 * server. Everything outside the marker comments stays byte for byte as
 * it was, so rerunning `init --write` refreshes only the suss block.
 */

import fs from "node:fs";
import path from "node:path";

import { UNREAD_FORMATS } from "@suss/behavioral-ir";

import rawInstructions from "./agentInstructions.md?raw";
import { languageOf, readCommands, unnamedLanguages } from "./init.js";
import { LANGUAGE_LABEL } from "./language.js";
import { whyLeftAlone } from "./leftAlone.js";

import type { PackSuggestion } from "./init.js";
import type { InitTarget } from "./initTargets.js";
import type { UnreadSource } from "./unreadSource.js";

export const SUSS_SECTION_START = "<!-- suss:start -->";
export const SUSS_SECTION_END = "<!-- suss:end -->";

export type AgentInstructionTarget =
  | "agents"
  | "claude"
  | "cursor"
  | "copilot"
  | "gemini"
  | "windsurf"
  | "antigravity";

export type TargetPresence = "file" | "directory";

export interface AgentInstructionSpec {
  /** Path relative to the repository root, using forward slashes. */
  file: string;
  /** Whether the target applies when the file itself exists or when `directory` exists. */
  presentWhen: TargetPresence;
  /** Directory whose presence enables this target when `presentWhen` is `"directory"`. */
  directory?: string;
  /** Front matter placed above the block when creating the file from scratch. */
  frontMatter?: string;
  /** Skip when the file only points at `AGENTS.md` so the section isn't read twice. */
  skipWhenPointerToAgentsMd?: boolean;
  /** Coding agents documented as reading this file. */
  agents: readonly string[];
  /** Official documentation URL confirming the file path. */
  sourceUrl: string;
}

/**
 * Project instruction files read by coding agents today.
 *
 * `agents` comes first so any symlink pointing at `AGENTS.md` (such as
 * `CLAUDE.md -> AGENTS.md`) resolves to the same path and is skipped.
 */
export const AGENT_INSTRUCTION_FILES: Record<
  AgentInstructionTarget,
  AgentInstructionSpec
> = {
  agents: {
    file: "AGENTS.md",
    presentWhen: "file",
    agents: [
      "Codex",
      "Devin",
      "Windsurf (Devin Desktop)",
      "GitHub Copilot",
      "Cursor",
    ],
    sourceUrl: "https://learn.chatgpt.com/docs/agent-configuration/agents-md",
  },
  claude: {
    file: "CLAUDE.md",
    presentWhen: "file",
    skipWhenPointerToAgentsMd: true,
    agents: ["Claude Code"],
    sourceUrl: "https://code.claude.com/docs/en/memory",
  },
  cursor: {
    file: ".cursor/rules/suss.mdc",
    presentWhen: "directory",
    directory: ".cursor",
    frontMatter: "---\nalwaysApply: true\n---",
    agents: ["Cursor"],
    sourceUrl: "https://cursor.com/docs/context/rules",
  },
  copilot: {
    file: ".github/copilot-instructions.md",
    presentWhen: "file",
    agents: ["GitHub Copilot"],
    sourceUrl:
      "https://docs.github.com/en/copilot/how-tos/configure-custom-instructions/add-repository-instructions",
  },
  gemini: {
    file: "GEMINI.md",
    presentWhen: "file",
    skipWhenPointerToAgentsMd: true,
    agents: ["Gemini CLI"],
    sourceUrl: "https://geminicli.com/docs/cli/gemini-md/",
  },
  windsurf: {
    file: ".windsurfrules",
    presentWhen: "file",
    agents: ["Windsurf (Devin Desktop)"],
    sourceUrl: "https://docs.devin.ai/",
  },
  antigravity: {
    file: ".agents/plugins/suss/rules/AGENTS.md",
    presentWhen: "directory",
    directory: ".agents/plugins/suss",
    agents: ["Antigravity"],
    sourceUrl: "https://suss.sh/start/use-with-your-agent",
  },
};

const TARGET_ORDER: readonly AgentInstructionTarget[] = [
  "agents",
  "claude",
  "cursor",
  "copilot",
  "gemini",
  "windsurf",
  "antigravity",
];

const IS_PRESENT: Record<
  TargetPresence,
  (root: string, spec: AgentInstructionSpec) => boolean
> = {
  file: (root, spec) => isExistingFile(path.join(root, spec.file)),
  directory: (root, spec) =>
    spec.directory !== undefined &&
    isExistingDirectory(path.join(root, spec.directory)),
};

const KIND_ORDER: Record<PackSuggestion["kind"], number> = {
  framework: 0,
  client: 1,
  effects: 2,
  contract: 3,
};

const BASE_INSTRUCTIONS = rawInstructions.trimEnd();

const SHELL_ASK_BLOCK = [
  "Without the MCP server, ask from the shell:",
  "",
  "```bash",
  'npx @suss/cli ask "what calls <route or function>"',
  'npx @suss/cli ask "what writes <table or queue>"',
  'npx @suss/cli ask "what does <file> reach"',
  "```",
].join("\n");

export interface AgentInstructionResult {
  file: string;
  status: "created" | "updated" | "unchanged" | "leftAlone";
  text: string;
}

/**
 * The instruction files to write for `root`. Picks every member already
 * present, skipping files that symlink or only point to `AGENTS.md`, and
 * falls back to creating `AGENTS.md` when the repository has none.
 */
export function agentInstructionTargets(root: string): AgentInstructionSpec[] {
  const picked: AgentInstructionSpec[] = [];
  const seenPaths = new Set<string>();

  for (const key of TARGET_ORDER) {
    const spec = AGENT_INSTRUCTION_FILES[key];
    if (!IS_PRESENT[spec.presentWhen](root, spec)) {
      continue;
    }

    const full = path.join(root, spec.file);
    const canonical = canonicalPath(full);
    if (seenPaths.has(canonical)) {
      continue;
    }

    if (
      spec.skipWhenPointerToAgentsMd === true &&
      pointsOnlyAtAgentsMd(readUtf8(full))
    ) {
      continue;
    }

    seenPaths.add(canonical);
    picked.push(spec);
  }

  return picked.length > 0 ? picked : [AGENT_INSTRUCTION_FILES.agents];
}

/**
 * Whether a file's non-heading lines only redirect the agent to `AGENTS.md`
 * (an `@AGENTS.md` import or a short note pointing there).
 */
export function pointsOnlyAtAgentsMd(content: string): boolean {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !/^#+\s/.test(line));
  if (lines.length === 0 || lines.length > 2) {
    return false;
  }

  return lines.every(isAgentsMdPointerLine);
}

function isAgentsMdPointerLine(line: string): boolean {
  if (/^@(?:\.\/)?AGENTS\.md$/i.test(line)) {
    return true;
  }

  if (!/\bAGENTS\.md\b/i.test(line)) {
    return false;
  }

  return (
    line.length <= 160 &&
    /^(?:see|read|follow|refer|use|instructions|project|all|please|\[?`?AGENTS\.md)/i.test(
      line,
    )
  );
}

/**
 * Renders the marked suss section from `init`'s targets and unread source
 * list. Contains no route or table counts, since `init` doesn't extract
 * and numbers in a committed file go stale on the next edit.
 */
export function renderAgentSection(
  targets: readonly InitTarget[],
  unread: readonly UnreadSource[],
): string {
  const readLines = targets.flatMap(readLineFor);
  const notReadLines = [
    ...targets.flatMap(notReadLinesFor),
    ...unread.map(unreadSourceLine),
  ];

  const parts: string[] = [BASE_INSTRUCTIONS];
  if (readLines.length > 0) {
    parts.push(`### What suss reads here\n\n${readLines.join("\n")}`);
  }

  if (notReadLines.length > 0) {
    parts.push(`### Not read by suss\n\n${notReadLines.join("\n")}`);
  }

  parts.push(SHELL_ASK_BLOCK);
  return `${SUSS_SECTION_START}\n${parts.join("\n\n")}\n${SUSS_SECTION_END}`;
}

/**
 * Replaces the marked block inside `existing`, or appends it when no
 * markers exist yet, without changing a single byte outside the markers.
 */
export function mergeAgentBlock(
  existing: string | null,
  block: string,
  frontMatter?: string,
): string {
  if (existing === null) {
    return frontMatter === undefined
      ? `${block}\n`
      : `${frontMatter}\n\n${block}\n`;
  }

  const start = existing.indexOf(SUSS_SECTION_START);
  if (start !== -1) {
    const end = existing.indexOf(
      SUSS_SECTION_END,
      start + SUSS_SECTION_START.length,
    );
    if (end !== -1) {
      return `${existing.slice(0, start)}${block}${existing.slice(end + SUSS_SECTION_END.length)}`;
    }
  }

  if (existing.length === 0) {
    return `${block}\n`;
  }

  return `${existing}${separatorFor(existing)}${block}\n`;
}

function separatorFor(existing: string): string {
  if (existing.endsWith("\n\n")) {
    return "";
  }

  if (existing.endsWith("\n")) {
    return "\n";
  }

  return "\n\n";
}

/** The files that `writeAgentInstructions` would create or update. */
export function agentInstructionFilesToUpdate(
  root: string,
  targets: readonly InitTarget[],
  unread: readonly UnreadSource[],
): string[] {
  const block = renderAgentSection(targets, unread);
  return agentInstructionTargets(root)
    .filter((spec) => {
      if (whyLeftAlone(root, spec.file) !== null) {
        return false;
      }

      const full = path.join(root, spec.file);
      const existing = fs.existsSync(full)
        ? fs.readFileSync(full, "utf8")
        : null;
      return mergeAgentBlock(existing, block, spec.frontMatter) !== existing;
    })
    .map((spec) => spec.file);
}

/** Why `writeAgentInstructions` leaves some files alone, one line for each. */
export function agentInstructionFilesLeftAlone(root: string): string[] {
  return agentInstructionTargets(root)
    .map((spec) => whyLeftAlone(root, spec.file))
    .filter((why) => why !== null);
}

/**
 * Writes or refreshes the suss section in every matching agent instruction
 * file under `root`. It doesn't touch a file whose bytes stay the same, or
 * one behind a link that leads out of the repository.
 */
export function writeAgentInstructions(
  root: string,
  targets: readonly InitTarget[],
  unread: readonly UnreadSource[],
): AgentInstructionResult[] {
  const block = renderAgentSection(targets, unread);
  const results: AgentInstructionResult[] = [];

  for (const spec of agentInstructionTargets(root)) {
    const leftAlone = whyLeftAlone(root, spec.file);
    if (leftAlone !== null) {
      results.push({ file: spec.file, status: "leftAlone", text: leftAlone });
      continue;
    }

    const full = path.join(root, spec.file);
    const existing = fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
    const next = mergeAgentBlock(existing, block, spec.frontMatter);
    if (existing === next) {
      results.push({
        file: spec.file,
        status: "unchanged",
        text: `Kept ${spec.file} (suss section is already up to date).`,
      });
      continue;
    }

    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, next, "utf8");
    const status = existing === null ? "created" : "updated";
    const verb = existing === null ? "Wrote" : "Updated";
    results.push({
      file: spec.file,
      status,
      text: `${verb} ${spec.file} with the suss section.`,
    });
  }

  return results;
}

function readLineFor(target: InitTarget): string[] {
  const { report } = target;
  const commands = readCommands(report, target.directory);
  const runnableLanguages = new Set(
    commands
      .filter(
        (command) => !command.effectsOnly && command.language !== undefined,
      )
      .map((command) => command.language),
  );
  const codePacks = uniqueNames(
    inReportOrder(
      report.suggestions.filter(
        (suggestion) =>
          suggestion.kind !== "contract" &&
          runnableLanguages.has(languageOf(suggestion)),
      ),
    ),
  );
  const contracts = report.suggestions.filter(
    (suggestion): suggestion is PackSuggestion & { file: string } =>
      suggestion.kind === "contract" && suggestion.file !== undefined,
  );

  const parts: string[] = [];
  if (codePacks.length > 0) {
    parts.push(codePacks.join(", "));
  } else if (
    report.sharedLibrary !== undefined &&
    report.sharedLibrary.readBy.length > 0
  ) {
    const readers = report.sharedLibrary.readBy
      .map((dir) => `\`${posixPath(dir)}\``)
      .join(", ");
    parts.push(
      `shared code (${report.sharedLibrary.packs.join(", ")}), read through ${readers}`,
    );
  }

  if (contracts.length > 0) {
    const label = contracts.length === 1 ? "contract" : "contracts";
    const listed = contracts.map((contract) =>
      formatContract(target.directory, contract),
    );
    parts.push(`${label}: ${listed.join(", ")}`);
  }

  if (parts.length === 0) {
    return [];
  }

  return [`- \`${posixPath(target.directory)}\`: ${parts.join("; ")}`];
}

function formatContract(
  directory: string,
  contract: PackSuggestion & { file: string },
): string {
  const filePath = posixJoin(directory, contract.file);
  if (contract.calledThrough === undefined) {
    return `\`${filePath}\` (${contract.name})`;
  }

  const clientPath = posixJoin(directory, contract.calledThrough);
  return `\`${filePath}\` (${contract.name}, client in \`${clientPath}\`)`;
}

function notReadLinesFor(target: InitTarget): string[] {
  const { report } = target;
  const dir = posixPath(target.directory);
  const lines: string[] = [];

  for (const command of readCommands(report, target.directory)) {
    if (!command.effectsOnly) {
      continue;
    }

    const packs = uniqueNames(
      report.suggestions.filter(
        (suggestion) =>
          suggestion.kind === "effects" &&
          languageOf(suggestion) === command.language,
      ),
    );
    if (packs.length > 0) {
      lines.push(
        `- \`${dir}\`: ${packs.join(", ")} (needs a framework pack to start from)`,
      );
    }
  }

  if (
    report.sharedLibrary !== undefined &&
    report.sharedLibrary.readBy.length === 0
  ) {
    lines.push(
      `- \`${dir}\`: shared code (${report.sharedLibrary.packs.join(", ")}), not reached by any package suss reads`,
    );
  }

  for (const name of report.recognizedWithoutPack ?? []) {
    lines.push(`- \`${dir}\`: ${name} (suss doesn't have a pack for it yet)`);
  }

  for (const entry of report.emptyExtracts ?? []) {
    lines.push(
      `- \`${dir}\`: ${LANGUAGE_LABEL[entry.language]} (${entry.packs.join(", ")}) skipped (${entry.reason})`,
    );
  }

  for (const entry of report.emptyContracts ?? []) {
    const filePath = posixJoin(target.directory, entry.file);
    lines.push(
      `- \`${filePath}\`: ${entry.name} contract skipped (${entry.reason})`,
    );
  }

  for (const entry of report.unread ?? []) {
    const where =
      target.directory === "." || entry.aboutRepository === true
        ? posixPath(entry.where)
        : posixJoin(target.directory, entry.where);
    lines.push(`- \`${where}\`: ${entry.reason}`);
  }

  for (const language of unnamedLanguages(report)) {
    lines.push(
      `- \`${dir}\`: ${LANGUAGE_LABEL[language]} code without a matching pack`,
    );
  }

  return lines;
}

function unreadSourceLine(entry: UnreadSource): string {
  const reasons = entry.reasons.map(conciseUnreadReason);
  return `- \`${posixPath(entry.directory)}\`: ${reasons.join("; ")}`;
}

const UNREAD_FORMAT_LABELS = Object.values(UNREAD_FORMATS) as ReadonlyArray<{
  one: string;
  many: string;
}>;

/**
 * Removes file counts from unread-format notes so adding a file doesn't
 * churn a committed instruction file, and shortens the deep-folder note.
 */
function conciseUnreadReason(reason: string): string {
  const formatMatch = reason.match(
    /^\d+\s+(.+?),\s*a format suss does not read$/,
  );
  if (formatMatch !== null) {
    const label = formatMatch[1];
    const known = UNREAD_FORMAT_LABELS.find(
      (entry) => entry.one === label || entry.many === label,
    );
    const plural = known?.many ?? label;
    return `${plural}, a format suss doesn't read`;
  }

  const deepMatch = reason.match(
    /^init does not look for projects this deep, and (.+) would read it; run `(.+)`$/,
  );
  if (deepMatch !== null) {
    return `deeper than init looks (${deepMatch[1]} would read it; run \`${deepMatch[2]}\`)`;
  }

  return reason;
}

function inReportOrder(
  suggestions: ReadonlyArray<PackSuggestion>,
): PackSuggestion[] {
  return [...suggestions].sort(
    (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind],
  );
}

function uniqueNames(suggestions: ReadonlyArray<PackSuggestion>): string[] {
  return [...new Set(suggestions.map((suggestion) => suggestion.name))];
}

function posixPath(value: string): string {
  return value.split(path.sep).join("/");
}

function posixJoin(directory: string, file: string): string {
  return posixPath(directory === "." ? file : path.join(directory, file));
}

function isExistingFile(file: string): boolean {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isExistingDirectory(directory: string): boolean {
  try {
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

function canonicalPath(file: string): string {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
}

function readUtf8(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
