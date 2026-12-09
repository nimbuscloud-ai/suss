import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { checkDocText } from "./checkDocs.mjs";

describe("checkDocs", () => {
  it("passes short paragraphs, reasonable heading gaps and clean prose", () => {
    const doc = `---
title: Sample
---

# Sample

A short opening paragraph with a few words.

## Section

Another short paragraph under a heading.
`;
    assert.deepEqual(checkDocText("sample.md", doc), []);
  });

  it("flags paragraphs over 80 words", () => {
    const longPara = Array.from({ length: 85 }, () => "word").join(" ");
    const problems = checkDocText("long.md", `# Title\n\n${longPara}\n`);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /85 words/);
  });

  it("ignores code fences and inline SVGs when measuring heading gaps", () => {
    const svgWords = Array.from({ length: 500 }, () => "attr").join(" ");
    const codeWords = Array.from({ length: 500 }, () => "tok").join(" ");
    const doc = `# Title

Short intro.

<svg viewBox="0 0 10 10"><text>${svgWords}</text></svg>

\`\`\`ts
// ${codeWords}
\`\`\`

Short outro.
`;
    assert.deepEqual(checkDocText("diagram.md", doc), []);
  });

  it("flags prose runs over 400 words without a heading", () => {
    const chunk = Array.from({ length: 50 }, () => "word").join(" ");
    const body = Array.from({ length: 9 }, () => chunk).join("\n\n");
    const problems = checkDocText("wall.md", `# Title\n\n## Big\n\n${body}\n`);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /450 prose words/);
  });

  it("flags em dashes and en dashes in prose but allows them in code spans", () => {
    assert.deepEqual(
      checkDocText("code.md", "# Title\n\nCode span `a — b` is allowed.\n"),
      [],
    );
    const problems = checkDocText(
      "dash.md",
      "# Title\n\nProse with an em dash — here.\n",
    );
    assert.equal(problems.length, 1);
    assert.match(problems[0], /em dash or en dash/);
  });
});
