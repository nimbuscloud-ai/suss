/**
 * One server that sends `next` on every page but the last, and the ways
 * a client in TypeScript, Python and Ruby reads it, end to end. A client
 * that works with both pages gets no warning, whether it has a branch or
 * not. One that reads `next.cursor` without a test gets the warning.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkAll } from "@suss/checker";

import {
  type CachedLanguage,
  RUN_IN_LANGUAGE,
} from "./__fixtures__/languageRuns.js";

import type { BehavioralSummary } from "@suss/behavioral-ir";

interface Client {
  pack: string;
  file: string;
  source: (functions: readonly string[]) => string;
  /** One function with this name, which has the page in `page`. */
  define: (name: string, body: string) => string;
  handles: Record<string, string>;
  leavesUntested: Record<string, string>;
}

const server = (cursor: string): string => `
from fastapi import FastAPI

app = FastAPI()


@app.get("/pages")
def pages(cursor: str = ""):
    if cursor == "last":
        return {"items": []}
    return {"items": [], "next": {"cursor": ${cursor}}}
`;

const SERVERS = [
  { server: "a cursor that varies", source: server("cursor") },
  { server: "one cursor for every page", source: server('"b"') },
];

const indented = (body: string, by: string): string =>
  body
    .split("\n")
    .map((line) => by + line)
    .join("\n");

const CLIENTS: Record<CachedLanguage, Client> = {
  typescript: {
    pack: "fetch",
    file: "client.ts",
    source: (functions) => functions.join("\n"),
    define: (name, body) => `
      export async function ${name}() {
        const response = await fetch("/pages");
        const page = await response.json();
        ${body}
      }`,
    handles: {
      truthy: "if (page.next) { return page.next.cursor; } return null;",
      earlyReturn: "if (!page.next) { return null; } return page.next.cursor;",
      notNull: "if (page.next != null) { return page.next.cursor; } return 0;",
      notUndefined:
        "if (page.next !== undefined) { return page.next.cursor; } return 0;",
      inOperator: "if ('next' in page) { return page.next.cursor; } return 0;",
      optionalChain: "return page.next?.cursor;",
      optionalWithDefault: "return page.next?.cursor ?? null;",
      andOperator: "return page.next && page.next.cursor;",
      ternary: "return page.next ? page.next.cursor : null;",
      nestedField:
        "if (page.next?.cursor) { return page.next.cursor; } return null;",
      defaultInPattern: "const { next = null } = page; return next;",
    },
    leavesUntested: {
      noTest: "return page.next.cursor;",
      defaultForCursor: "return page.next.cursor ?? null;",
      testOfAnotherField:
        "if (page.items != null) { return page.next.cursor; } return null;",
      testThatOnlyLogs:
        "if (page.next != null) { console.log('more'); } return page.next.cursor;",
      readBeforeTheTest:
        "const cursor = page.next.cursor; if (page.next) { return cursor; } return 0;",
    },
  },
  python: {
    pack: "httpx",
    file: "client.py",
    source: (functions) => ["import httpx", ...functions].join("\n"),
    define: (name, body) => `
def ${name}():
    page = httpx.get("http://api/pages").json()
${indented(body, "    ")}
`,
    handles: {
      truthy:
        'if page.get("next"):\n    return page["next"]["cursor"]\nreturn None',
      inOperator:
        'if "next" in page:\n    return page["next"]["cursor"]\nreturn None',
      isNotNone:
        'if page.get("next") is not None:\n    return page["next"]["cursor"]\nreturn None',
      getWithDefault: 'return page.get("next", {}).get("cursor")',
      orOperator: 'return (page.get("next") or {}).get("cursor")',
      andOperator: 'return page.get("next") and page["next"]["cursor"]',
      ternary: 'return page["next"]["cursor"] if page.get("next") else None',
    },
    leavesUntested: {
      noTest: 'return page["next"]["cursor"]',
      getWithoutDefault: 'return page.get("next")["cursor"]',
    },
  },
  ruby: {
    pack: "faraday",
    file: "client.rb",
    source: (functions) =>
      ['require "faraday"', 'require "json"', ...functions].join("\n"),
    define: (name, body) => `
def ${name}
  page = JSON.parse(Faraday.get("http://api/pages").body)
${indented(body, "  ")}
end
`,
    handles: {
      truthy: 'return page["next"]["cursor"] if page["next"]\nnil',
      keyTest: 'return page["next"]["cursor"] if page.key?("next")\nnil',
      dig: 'page.dig("next", "cursor")',
      safeNavigation: 'page["next"]&.fetch("cursor")',
      fetchWithDefault: 'page.fetch("next", {})["cursor"]',
      andOperator: 'page["next"] && page["next"]["cursor"]',
      ternary: 'page["next"] ? page["next"]["cursor"] : nil',
    },
    leavesUntested: {
      noTest: 'page["next"]["cursor"]',
    },
  },
};

const LANGUAGES: readonly CachedLanguage[] = ["typescript", "python", "ruby"];

const TSCONFIG = JSON.stringify({
  compilerOptions: { target: "ES2022", lib: ["ES2022", "DOM"], strict: true },
  include: ["*.ts"],
});

let root: string;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "suss-missing-field-"));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function read(
  language: CachedLanguage,
  pack: string,
  files: Record<string, string>,
): Promise<BehavioralSummary[]> {
  const folder = fs.mkdtempSync(path.join(root, `${language}-`));
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(folder, name), text);
  }
  return RUN_IN_LANGUAGE[language]({
    root: folder,
    specs: [pack],
    cacheDir: null,
  });
}

/** The functions of this client that a check warns about. */
async function warnedAbout(
  language: CachedLanguage,
  serverSource: string,
): Promise<string[]> {
  const { pack, file, source, define, handles, leavesUntested } =
    CLIENTS[language];
  const functions = Object.entries({ ...handles, ...leavesUntested });
  const client = source(functions.map(([name, body]) => define(name, body)));
  const { pairs, findings } = checkAll([
    ...(await read("python", "fastapi", { "server.py": serverSource })),
    ...(await read(language, pack, {
      [file]: client,
      "tsconfig.json": TSCONFIG,
    })),
  ]);
  expect(pairs).toHaveLength(functions.length);
  return findings
    .filter(({ severity }) => severity !== "info")
    .map(({ consumer }) => consumer.summary.split(/::|[.#]/).at(-1) ?? "");
}

describe.each(SERVERS)(
  "a field the last page leaves out, with $server",
  ({ source }) => {
    it.each(LANGUAGES)(
      "is reported for the %s clients that need it on every page",
      async (language) => {
        expect(await warnedAbout(language, source)).toEqual(
          Object.keys(CLIENTS[language].leavesUntested),
        );
      },
    );
  },
);
