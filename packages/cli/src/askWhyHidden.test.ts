/**
 * A why answer quotes the source, which still has the values a summary
 * hides, so passwords in it are hidden there too.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { answerQuestion } from "./ask.js";
import { preloadWhySessions } from "./askWhy.js";

const MADE_UP = "Example-Value-That-Is-Long-Enough-To-Get-Cut-1";

let dir: string;

beforeAll(async () => {
  await preloadWhySessions();
});

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-why-hidden-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function askWhy(question: string, json: boolean): string {
  const output = path.join(dir, "answer.txt");
  answerQuestion({ question, project: dir, output, json });
  return fs.readFileSync(output, "utf8");
}

describe("a why answer about an object with a password in it", () => {
  it.each([false, true])("hides the password, with --json %s", (json) => {
    fs.writeFileSync(
      path.join(dir, "app.ts"),
      [
        "function start() {",
        "  return 1;",
        "}",
        "",
        `const { run } = { password: "${MADE_UP}", run: start };`,
        "",
        "run();",
        "",
      ].join("\n"),
    );

    const answer = askWhy("why does run at app.ts:7 resolve to start", json);
    expect(answer).toContain("<hidden>");
    expect(answer).not.toContain(MADE_UP.slice(0, 8));
  });
});
