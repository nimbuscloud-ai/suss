#!/usr/bin/env node
/**
 * generateLlmsTxt.ts: after VitePress builds the site, write the files an
 * agent reads in place of the HTML. Each page gets a markdown copy at the
 * path of its source file, with its includes expanded, and the "Copy page
 * as Markdown" button copies it. llms.txt is the index of those copies,
 * and llms-full.txt is the whole site in one file, in sidebar order. A page
 * with no frontmatter description is listed with its first sentence.
 *
 * `npm run docs:build` runs this through `postdocs:build`. On its own,
 * after a build:
 *
 *   node --experimental-strip-types scripts/generateLlmsTxt.ts
 */

import fs from "node:fs";
import path from "node:path";

import { type SidebarItem, sidebar } from "../docs/.vitepress/sidebar.ts";
import { expandIncludes } from "./docsIncludes.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const DOCS_DIR = path.join(ROOT, "docs");
const SITE_DIR = path.join(DOCS_DIR, ".vitepress", "dist");
const OUTPUT = path.join(SITE_DIR, "llms.txt");
const FULL_OUTPUT = path.join(SITE_DIR, "llms-full.txt");

const SITE_ORIGIN = "https://suss.sh/";

const SITE_NAME = "suss";

/** The setup prompt with every agent's steps in one file, built from the
 * parts the "Use suss with your coding agent" page shows, for
 * suss.sh/setup.md. */
const SETUP_PROMPT = path.join(DOCS_DIR, "start", "agentSetupPrompt.txt");
const SETUP_OUTPUT = path.join(SITE_DIR, "setup.md");

const SITE_SUMMARY =
  "suss reads TypeScript, Python, Ruby, Go and Rust, writes down what the code does on every path, from the request or message that comes in to the table or queue it touches, and checks that against the clients, specs and infrastructure on the other side.";

const SKIPPED_DIRECTORIES = new Set([".vitepress", "public", "node_modules"]);

interface Page {
  url: string;
  markdownUrl: string;
  title: string;
  description: string;
}

function markdownFiles(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        markdownFiles(path.join(dir, entry.name), found);
      }
      continue;
    }

    if (entry.name.endsWith(".md")) {
      found.push(path.join(dir, entry.name));
    }
  }

  return found;
}

function frontmatter(content: string): string {
  return content.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
}

function scalar(block: string, key: string): string | null {
  const match = block.match(new RegExp(`^\\s*${key}:\\s*(.+)$`, "m"));
  if (!match) {
    return null;
  }

  return match[1].trim().replace(/^["']|["']$/g, "");
}

function stripInlineMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** A paragraph of prose, as opposed to a heading, quote, table, list or embed. */
function isProse(block: string): boolean {
  return block.length > 0 && !/^(#|>|<|```|\||-|\*|\d+\.)/.test(block);
}

function firstSentence(content: string): string {
  const body = content.replace(/^---\n[\s\S]*?\n---\n/, "");
  const paragraph = body
    .split("\n\n")
    .map((block) => block.trim())
    .find(isProse);

  if (!paragraph) {
    return "";
  }

  const flattened = stripInlineMarkdown(paragraph);
  const end = flattened.search(/[.?!](\s|$)/);
  return end === -1 ? flattened : flattened.slice(0, end + 1);
}

function readPage(file: string): Page {
  const content = fs.readFileSync(file, "utf8");
  const block = frontmatter(content);
  const relative = path.relative(DOCS_DIR, file).split(path.sep).join("/");
  const slug = relative.replace(/\.md$/, "").replace(/(^|\/)index$/, "$1");

  const title =
    scalar(block, "title") ??
    scalar(block, "name") ??
    content.match(/^#\s+(.+)$/m)?.[1]?.trim() ??
    slug;

  const description =
    scalar(block, "description") ?? scalar(block, "tagline") ?? "";

  return {
    url: `${SITE_ORIGIN}${slug}`,
    markdownUrl: `${SITE_ORIGIN}${relative}`,
    title: stripInlineMarkdown(title),
    description: stripInlineMarkdown(description) || firstSentence(content),
  };
}

function withoutFrontmatter(content: string): string {
  return content.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}

/** The `<!-- suss:example -->` lines that tell check:examples how to run a
 * page, which the site does not show either. */
const CHECK_ANNOTATION = /^<!--\s*suss:.*-->\s*\n/gm;

/** The page's markdown as the site shows it: includes expanded, and no
 * frontmatter or check annotations. */
function pageMarkdown(file: string): string {
  const source = fs.readFileSync(file, "utf8");
  const expanded = expandIncludes(source, file, DOCS_DIR);
  return withoutFrontmatter(expanded.replace(CHECK_ANNOTATION, ""));
}

if (!fs.existsSync(SITE_DIR)) {
  console.error(
    `There is no built site at ${path.relative(ROOT, SITE_DIR)}. Run npm run docs:build, which runs this afterwards.`,
  );
  process.exit(1);
}

const files = markdownFiles(DOCS_DIR);

for (const file of files) {
  const copy = path.join(SITE_DIR, path.relative(DOCS_DIR, file));
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.writeFileSync(copy, `${pageMarkdown(file)}\n`, "utf8");
}

console.log(
  `markdown copies: ${files.length} pages -> ${path.relative(ROOT, SITE_DIR)}`,
);

fs.writeFileSync(
  SETUP_OUTPUT,
  `${expandIncludes(
    "<!--@include: ./agentSetupPrompt.txt#page-->",
    SETUP_PROMPT,
    DOCS_DIR,
  ).trim()}\n`,
  "utf8",
);

console.log(`setup prompt -> ${path.relative(ROOT, SETUP_OUTPUT)}`);

const pages = files
  .map(readPage)
  .sort((left, right) => left.url.localeCompare(right.url));

const lines = [
  `# ${SITE_NAME}`,
  "",
  `> ${SITE_SUMMARY}`,
  "",
  "## Set up",
  "",
  `- [Set up suss in this repository](${SITE_ORIGIN}setup.md): the prompt a coding agent follows to install suss, connect its MCP server, add the pull request check to CI and report what paired.`,
  "",
  "## Pages",
  "",
  ...pages.map((page) =>
    page.description
      ? `- [${page.title}](${page.markdownUrl}): ${page.description}`
      : `- [${page.title}](${page.markdownUrl})`,
  ),
  "",
];

fs.writeFileSync(OUTPUT, lines.join("\n"), "utf8");

console.log(
  `llms.txt: ${pages.length} pages -> ${path.relative(ROOT, OUTPUT)}`,
);

/** Every page link in the sidebar, depth first, in the order it is listed. */
function sidebarLinks(items: SidebarItem[], found: string[] = []): string[] {
  for (const item of items) {
    if (item.link !== undefined) {
      found.push(item.link);
    }
    if (item.items !== undefined) {
      sidebarLinks(item.items, found);
    }
  }
  return found;
}

/** The markdown file a sidebar link points at. */
function fileForLink(link: string): string {
  const slug = link.replace(/^\//, "");
  const candidate = path.join(DOCS_DIR, `${slug.replace(/\/$/, "")}.md`);
  return slug.endsWith("/") || slug === ""
    ? path.join(DOCS_DIR, slug, "index.md")
    : candidate;
}

const sidebarOrder = ["/", ...sidebarLinks(sidebar)];
const seen = new Set<string>();
const fullSections: string[] = [];
const missing: string[] = [];

for (const link of sidebarOrder) {
  const file = fileForLink(link);
  if (seen.has(file)) {
    continue;
  }
  seen.add(file);

  if (!fs.existsSync(file)) {
    missing.push(link);
    continue;
  }

  const page = readPage(file);
  fullSections.push(`# ${page.url}\n\n${pageMarkdown(file)}`);
}

fs.writeFileSync(
  FULL_OUTPUT,
  `${[`# ${SITE_NAME}`, "", `> ${SITE_SUMMARY}`, "", ...fullSections].join("\n")}\n`,
  "utf8",
);

console.log(
  `llms-full.txt: ${fullSections.length} pages -> ${path.relative(ROOT, FULL_OUTPUT)}`,
);

if (missing.length > 0) {
  console.error(
    `The sidebar points at ${missing.length} pages that do not exist: ${missing.join(", ")}`,
  );
  process.exit(1);
}
