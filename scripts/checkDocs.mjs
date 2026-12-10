#!/usr/bin/env node
/**
 * checkDocs.mjs: keep documentation pages scannable and free of house-style
 * regressions.
 *
 * Checks every prose page under docs/ (skipping generated catalogs and the
 * changelog):
 * - No prose paragraph over 80 words.
 * - No prose run between headings over 400 words (code fences, inline SVGs
 *   and markdown tables don't count toward the run).
 * - No em dashes or en dashes in prose.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const DOCS_DIR = path.join(ROOT, "docs");

export const MAX_PARAGRAPH_WORDS = 80;
export const MAX_HEADING_GAP_WORDS = 400;

const SKIPPED_DIRS = new Set(["public", ".vitepress", "node_modules"]);
const SKIPPED_FILES = /(?:^|\/)(?:changelog|coverage|catalog)\.md$/;

function words(text) {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Collect every prose markdown page under a docs directory. */
function markdownPages(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) {
        markdownPages(full, found);
      }
      continue;
    }
    if (entry.name.endsWith(".md")) {
      found.push(full);
    }
  }
  return found.sort();
}

/**
 * Strip YAML frontmatter, fenced code blocks, inline SVG diagrams and
 * VitePress container markers while preserving line count where practical.
 */
function stripNonProse(raw) {
  let text = raw.replace(/^---[\s\S]*?---\n?/, "");
  text = text.replace(/```[\s\S]*?```/g, "\n");
  text = text.replace(/<svg[\s\S]*?<\/svg>/g, "\n");
  text = text
    .split("\n")
    .filter((line) => !line.startsWith(":::"))
    .join("\n");
  return text;
}

/**
 * Check one markdown page and return any violations.
 */
export function checkDocText(relPath, raw) {
  const problems = [];
  const prose = stripNonProse(raw);

  // 1. Em and en dashes in prose (outside code fences and inline code).
  const withoutInlineCode = prose.replace(/`[^`\n]+`/g, "");
  if (/[—–]/.test(withoutInlineCode)) {
    problems.push(`${relPath}: prose contains an em dash or en dash.`);
  }

  // 2. Paragraph length.
  const paragraphs = prose
    .split(/\n\s*\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^[#|<\-*\d]/.test(s));

  for (const para of paragraphs) {
    const count = words(para);
    if (count > MAX_PARAGRAPH_WORDS) {
      const preview = para.replace(/\s+/g, " ").slice(0, 60);
      problems.push(
        `${relPath}: paragraph has ${count} words (limit ${MAX_PARAGRAPH_WORDS}): "${preview}..."`,
      );
    }
  }

  // 3. Prose run between headings.
  let run = 0;
  let maxRun = 0;
  let maxHeading = "(top of page)";
  let currentHeading = "(top of page)";
  for (const line of prose.split("\n")) {
    if (/^#{1,4} /.test(line)) {
      run = 0;
      currentHeading = line.trim();
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("|") || trimmed.startsWith("<")) {
      continue;
    }
    run += words(trimmed);
    if (run > maxRun) {
      maxRun = run;
      maxHeading = currentHeading;
    }
  }
  if (maxRun > MAX_HEADING_GAP_WORDS) {
    problems.push(
      `${relPath}: ${maxRun} prose words under "${maxHeading}" without a heading (limit ${MAX_HEADING_GAP_WORDS}).`,
    );
  }

  return problems;
}

/**
 * Check every prose markdown page under `docsDir`.
 */
export function checkDocsTree(docsDir = DOCS_DIR) {
  const pages = markdownPages(docsDir).filter(
    (file) => !SKIPPED_FILES.test(path.relative(docsDir, file)),
  );
  const problems = [];
  for (const file of pages) {
    const rel = path.relative(docsDir, file);
    problems.push(...checkDocText(rel, fs.readFileSync(file, "utf8")));
  }
  return { checked: pages.length, problems };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { checked, problems } = checkDocsTree();
  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(problem);
    }
    console.error(
      `\n${problems.length} docs lint problem(s) across ${checked} pages.`,
    );
    process.exit(1);
  }
  console.log(
    `All ${checked} docs pages stay within paragraph (${MAX_PARAGRAPH_WORDS} words), heading-gap (${MAX_HEADING_GAP_WORDS} words) and dash limits.`,
  );
}
