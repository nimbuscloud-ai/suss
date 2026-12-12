/**
 * The text of a report's draft, the part a person reads and pastes into
 * the form. Unlike the link, the draft may quote a finding or a stack
 * trace, so every draft tells the person to remove anything they do not
 * want public before pasting it.
 */

import type { Language } from "../language.js";

/** Said once at the top of every draft. */
export const REMOVE_WHAT_IS_PRIVATE =
  "Parts of this draft can come from your code or your machine. Remove anything you do not want public before you paste it.";

/** A finding as `check` or `suss_check` reports it, from whatever fields it has. */
export function findingText(finding: unknown): string | null {
  const kind = stringAt(finding, ["kind"]);
  const description = stringAt(finding, ["description"]);
  const cause = stringAt(finding, ["cause"]);
  if (kind === null && description === null && cause === null) {
    return null;
  }
  const severity = stringAt(finding, ["severity"]);
  return [
    [severity === null ? null : `[${severity}]`, kind]
      .filter((part) => part !== null)
      .join(" "),
    description,
    cause === null ? null : `cause: ${cause}`,
    stringAt(finding, ["remedy"]),
    sideText("provider", finding),
    sideText("consumer", finding),
    ...groupAtLines(finding, description),
  ]
    .filter((line) => line !== null && line.length > 0)
    .join("\n");
}

/** An error as the person saw it: the stack when there is one. */
export function errorText(error: unknown): string | null {
  if (error === undefined || error === null) {
    return null;
  }
  if (error instanceof Error) {
    return error.stack ?? `${error.name}: ${error.message}`;
  }
  try {
    return String(error);
  } catch {
    return null;
  }
}

/** Where a summary is, as a person would look it up. */
export function summaryText(summary: unknown): string | null {
  const name = stringAt(summary, ["identity", "name"]);
  const file = stringAt(summary, ["location", "file"]);
  if (name === null && file === null) {
    return null;
  }
  const line = numberAt(summary, ["location", "range", "start"]);
  const where =
    file === null ? "" : ` at ${file}${line === null ? "" : `:${line}`}`;
  return `suss's summary of ${name ?? "the unit"}${where}`;
}

/** Files a finding or a summary is about, for the language they are in. */
export function filesOf(finding: unknown, summary: unknown): string[] {
  return [
    stringAt(finding, ["provider", "location", "file"]),
    stringAt(finding, ["consumer", "location", "file"]),
    ...groupAtFiles(finding),
    stringAt(summary, ["location", "file"]),
  ].filter((file) => file !== null);
}

/** What `ask` or a run said, one line each. */
export function saidText(needs: readonly string[] | undefined): string | null {
  const lines = (needs ?? []).filter((line) => line.trim().length > 0);
  return lines.length === 0
    ? null
    : ["suss said:", ...lines.map((line) => `- ${line}`)].join("\n");
}

/**
 * A reproduction to start from, in the language when there is one. The
 * names are made up, and the text asks for made-up names in place of the
 * person's own.
 */
export function reproductionSkeleton(language: Language | null): string {
  const skeleton = SKELETON[language ?? "typescript"];
  return [
    "The smallest code that shows it, with made-up names like these in place of your own:",
    "",
    `\`\`\`${skeleton.fence}`,
    ...skeleton.lines,
    "```",
    "",
    "and the suss command you ran.",
  ].join("\n");
}

const SKELETON: Record<Language, { fence: string; lines: string[] }> = {
  typescript: {
    fence: "ts",
    lines: [
      "// src/widgets.ts",
      'import express from "express";',
      "",
      "const app = express();",
      "",
      'app.get("/widgets/:id", (req, res) => {',
      '  res.json({ id: req.params.id, color: "blue" });',
      "});",
    ],
  },
  python: {
    fence: "python",
    lines: [
      "# app/widgets.py",
      "from fastapi import FastAPI",
      "",
      "app = FastAPI()",
      "",
      '@app.get("/widgets/{widget_id}")',
      "def read_widget(widget_id: str) -> dict:",
      '    return {"id": widget_id, "color": "blue"}',
    ],
  },
  ruby: {
    fence: "ruby",
    lines: [
      "# app/controllers/widgets_controller.rb",
      "class WidgetsController < ApplicationController",
      "  def show",
      '    render json: { id: params[:id], color: "blue" }',
      "  end",
      "end",
    ],
  },
};

function sideText(side: string, finding: unknown): string | null {
  const file = stringAt(finding, [side, "location", "file"]);
  if (file === null) {
    return null;
  }
  const line = numberAt(finding, [side, "location", "range", "start"]);
  return `${side}: ${file}${line === null ? "" : `:${line}`}`;
}

/** Entries from a `suss_check` group's `at` list, when an agent passes a group directly. */
function groupAtLines(
  finding: unknown,
  topDescription: string | null,
): string[] {
  const entries = valueAt(finding, ["at"]);
  if (!Array.isArray(entries)) {
    return [];
  }
  const lines: string[] = [];
  for (const entry of entries) {
    const boundary = stringAt(entry, ["boundary"]);
    const description = stringAt(entry, ["description"]);
    const provider = stringAt(entry, ["provider"]);
    const consumer = stringAt(entry, ["consumer"]);
    if (boundary !== null) {
      lines.push(`boundary: ${boundary}`);
    }
    if (description !== null && description !== topDescription) {
      lines.push(description);
    }
    if (provider !== null) {
      lines.push(`provider: ${provider}`);
    }
    if (consumer !== null) {
      lines.push(`consumer: ${consumer}`);
    }
  }
  return lines;
}

/** File paths from a `suss_check` group's `at` sides, used only to pick the language. */
function groupAtFiles(finding: unknown): string[] {
  const entries = valueAt(finding, ["at"]);
  if (!Array.isArray(entries)) {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    for (const side of ["provider", "consumer"]) {
      const text = stringAt(entry, [side]);
      const match = text === null ? null : /\(([^()]+):\d+\)$/.exec(text);
      if (match?.[1] !== undefined) {
        files.push(match[1]);
      }
    }
  }
  return files;
}

function valueAt(value: unknown, keys: readonly string[]): unknown {
  let at = value;
  for (const key of keys) {
    if (typeof at !== "object" || at === null) {
      return undefined;
    }
    at = (at as Record<string, unknown>)[key];
  }
  return at;
}

export function stringAt(
  value: unknown,
  keys: readonly string[],
): string | null {
  const found = valueAt(value, keys);
  return typeof found === "string" ? found : null;
}

function numberAt(value: unknown, keys: readonly string[]): number | null {
  const found = valueAt(value, keys);
  return typeof found === "number" ? found : null;
}
