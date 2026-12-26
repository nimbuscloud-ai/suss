import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { FINDING_KINDS, RUN_FINDING_KINDS } from "@suss/behavioral-ir";

import {
  FEEDBACK_KINDS,
  feedbackAfterFindings,
  feedbackFor,
} from "./feedbackFor.js";
import { loadKnownLibraries } from "./knownLibraries.js";
import { LINK_LIMIT } from "./links.js";

import type { Finding, RunFinding } from "@suss/behavioral-ir";
import type { FeedbackFacts } from "./feedbackFor.js";
import type { KnownLibraries } from "./knownLibraries.js";
import type { Environment } from "./linkFields.js";

const HERE: Environment = {
  version: "0.41.0",
  node: "22.11.0",
  platform: "darwin",
};

let known: KnownLibraries;

beforeAll(async () => {
  known = await loadKnownLibraries();
});

function query(link: string): Record<string, string> {
  return Object.fromEntries(new URL(link).searchParams.entries());
}

const FINDING: Finding = {
  kind: "boundaryFieldUnknown",
  severity: "error",
  description: "loadWidget reads color, which GET /widgets/:id never returns.",
  boundary: {
    transport: "http",
    semantics: { name: "rest", method: "GET", path: "/widgets/:id" },
    recognition: "express",
  },
  provider: {
    summary: "src/widgets.ts::getWidget",
    location: {
      file: "src/widgets.ts",
      range: { start: 4, end: 9 },
      exportName: null,
    },
  },
  consumer: {
    summary: "src/client.ts::loadWidget",
    location: {
      file: "src/client.ts",
      range: { start: 12, end: 20 },
      exportName: "loadWidget",
    },
  },
} as Finding;

describe("a wrong finding", () => {
  it("fills the finding's kind, severity and language, and drafts the finding itself", () => {
    const report = feedbackFor(
      "wrong-finding",
      { finding: FINDING, what: "The route returns color on line 7." },
      known,
      HERE,
    );

    expect(report.posted).toBe(false);
    expect(report.title).toBe("Wrong finding: boundaryFieldUnknown (error)");
    expect(
      report.link.startsWith(
        "https://github.com/nimbuscloud-ai/suss/issues/new?",
      ),
    ).toBe(true);
    expect(query(report.link)).toEqual({
      template: "wrong_finding.yml",
      title: "Wrong finding: boundaryFieldUnknown (error)",
      "finding-kind": "boundaryFieldUnknown",
      severity: "error",
      language: "TypeScript",
      version: "0.41.0",
      node: "22",
      os: "macOS",
    });
    expect(report.search).toBeNull();

    const finding = report.sections.find((s) => s.id === "finding");
    expect(finding?.text).toContain("[error] boundaryFieldUnknown");
    expect(finding?.text).toContain("GET /widgets/:id never returns");
    expect(finding?.text).toContain("provider: src/widgets.ts:4");
    expect(finding?.text).toContain("consumer: src/client.ts:12");
    expect(report.sections.find((s) => s.id === "why")?.text).toBe(
      "The route returns color on line 7.",
    );
    expect(
      report.sections.find((s) => s.id === "reproduction")?.text,
    ).toContain("```ts");
    expect(report.offer).toBe(
      `If a finding here is wrong, report it. Nothing is posted until you submit the form: ${report.link}`,
    );
  });

  it("asks for the finding in the person's words when the caller has none", () => {
    const report = feedbackFor("wrong-finding", {}, known, HERE);

    expect(report.title).toBe("Wrong finding: ");
    expect(query(report.link)).toEqual({
      template: "wrong_finding.yml",
      title: "Wrong finding: ",
      version: "0.41.0",
      node: "22",
      os: "macOS",
    });
    expect(report.sections.map((s) => [s.id, s.text.split("\n")[0]])).toEqual([
      ["finding", "Paste the finding as suss printed it."],
      ["why", "Say what the code does instead, and how you know."],
      [
        "reproduction",
        "The smallest code that shows it, with made-up names like these in place of your own:",
      ],
    ]);
  });

  it("reads a run finding's remedy into the draft", () => {
    const nothingPaired: RunFinding = {
      kind: "nothingPaired",
      severity: "error",
      description: "Read 3 summaries and paired nothing.",
      remedy:
        "Check that both sides of at least one boundary are in the directory.",
    };
    const report = feedbackFor(
      "wrong-finding",
      { finding: nothingPaired },
      known,
      HERE,
    );

    expect(query(report.link)["finding-kind"]).toBe("nothingPaired");
    expect(report.sections[0]?.text).toBe(
      [
        "[error] nothingPaired",
        "Read 3 summaries and paired nothing.",
        "Check that both sides of at least one boundary are in the directory.",
      ].join("\n"),
    );
  });

  it("drafts a group from suss_check and infers the language from its at entries", () => {
    const group = {
      kind: "boundaryFieldUnknown",
      severity: "error",
      confidence: "high",
      count: 1,
      description:
        "loadWidget reads color, which GET /widgets/:id never returns.",
      at: [
        {
          boundary: "GET /widgets/:id",
          provider: "src/widgets.py::get_widget (src/widgets.py:4)",
          consumer: "src/client.py::load_widget (src/client.py:12)",
        },
      ],
    };
    const report = feedbackFor(
      "wrong-finding",
      { finding: group },
      known,
      HERE,
    );

    expect(query(report.link)).toEqual({
      template: "wrong_finding.yml",
      title: "Wrong finding: boundaryFieldUnknown (error)",
      "finding-kind": "boundaryFieldUnknown",
      severity: "error",
      language: "Python",
      version: "0.41.0",
      node: "22",
      os: "macOS",
    });
    const finding = report.sections.find((s) => s.id === "finding")?.text ?? "";
    expect(finding).toContain("boundary: GET /widgets/:id");
    expect(finding).toContain(
      "provider: src/widgets.py::get_widget (src/widgets.py:4)",
    );
    expect(finding).toContain(
      "consumer: src/client.py::load_widget (src/client.py:12)",
    );
  });
});

describe("a missed bug", () => {
  it("fills a library suss knows and the language its pack reads", () => {
    const report = feedbackFor(
      "missed-bug",
      {
        library: "FastAPI",
        what: "read_widget returns 404 and suss lists only 200.",
        needs: ["Run `suss extract` with the fastapi pack first."],
      },
      known,
      HERE,
    );

    expect(report.title).toBe("Missed bug: ");
    expect(query(report.link)).toEqual({
      template: "missed_bug.yml",
      title: "Missed bug: ",
      library: "fastapi",
      language: "Python",
      version: "0.41.0",
      node: "22",
      os: "macOS",
    });
    expect(report.sections.find((s) => s.id === "said")?.text).toBe(
      "suss said:\n- Run `suss extract` with the fastapi pack first.",
    );
    expect(
      report.sections.find((s) => s.id === "reproduction")?.text,
    ).toContain("```python");
  });

  it("says where suss's summary is when the caller has one and no needs", () => {
    const report = feedbackFor(
      "missed-bug",
      {
        summary: {
          identity: { name: "WidgetsController#show" },
          location: {
            file: "app/controllers/widgets_controller.rb",
            range: { start: 3, end: 6 },
          },
        },
      },
      known,
      HERE,
    );

    expect(query(report.link).language).toBe("Ruby");
    expect(report.sections.find((s) => s.id === "said")?.text).toBe(
      "suss's summary of WidgetsController#show at app/controllers/widgets_controller.rb:3",
    );
  });
});

describe("a support request", () => {
  it("sends the person to search Ideas for the library before the form", () => {
    const report = feedbackFor(
      "support-request",
      { library: "@prisma/client" },
      known,
      HERE,
    );

    expect(report.title).toBe("Read @prisma/client");
    expect(report.search).toBe(
      "https://github.com/nimbuscloud-ai/suss/discussions?discussions_q=category%3AIdeas+%40prisma%2Fclient",
    );
    expect(
      report.link.startsWith(
        "https://github.com/nimbuscloud-ai/suss/discussions/new?",
      ),
    ).toBe(true);
    expect(query(report.link)).toEqual({
      category: "ideas",
      title: "Read @prisma/client",
      library: "@prisma/client",
      language: "TypeScript",
      version: "0.41.0",
    });
    expect(report.offer).toBe(
      [
        `To ask for a pack that reads @prisma/client, first search the Ideas category and vote if someone asked already: ${report.search}`,
        `If nobody has, start a request. Nothing is posted until you submit the form: ${report.link}`,
      ].join("\n"),
    );
  });

  it("keeps a library suss does not know out of the link and in the draft", () => {
    const report = feedbackFor(
      "support-request",
      { library: "widgetkit", language: "python" },
      known,
      HERE,
    );

    expect(report.title).toBe("Read ");
    expect(report.search).toBe(
      "https://github.com/nimbuscloud-ai/suss/discussions/categories/ideas",
    );
    expect(query(report.link)).toEqual({
      category: "ideas",
      title: "Read ",
      language: "Python",
      version: "0.41.0",
    });
    expect(report.sections[0]).toEqual({
      id: "library",
      label: "Library or framework",
      text: "widgetkit",
    });
    expect(report.offer.split("\n")[0]).toBe(
      `To ask suss to read a library it has no pack for, first search the Ideas category and vote if someone asked already: ${report.search}`,
    );
  });

  it("recognizes libraries init knows have no pack yet across all three languages", () => {
    const flask = feedbackFor(
      "support-request",
      { library: "flask" },
      known,
      HERE,
    );
    expect(query(flask.link)).toMatchObject({
      library: "flask",
      language: "Python",
    });
    expect(flask.search).toContain("flask");

    const koa = feedbackFor("support-request", { library: "koa" }, known, HERE);
    expect(query(koa.link)).toMatchObject({
      library: "koa",
      language: "TypeScript",
    });

    const sinatra = feedbackFor(
      "support-request",
      { library: "sinatra" },
      known,
      HERE,
    );
    expect(query(sinatra.link)).toMatchObject({
      library: "sinatra",
      language: "Ruby",
    });

    const drf = feedbackFor(
      "support-request",
      { library: "djangorestframework" },
      known,
      HERE,
    );
    expect(query(drf.link)).toMatchObject({
      library: "Django REST framework",
      language: "Python",
    });
  });
});

describe("a crash", () => {
  it("fills where suss ran and drafts the stack trace", () => {
    const error = new Error("Cannot read properties of undefined");
    const report = feedbackFor(
      "crash",
      { error, command: "suss check" },
      known,
      HERE,
    );

    expect(report.title).toBe("Crash: ");
    expect(query(report.link)).toEqual({
      template: "crash.yml",
      title: "Crash: ",
      version: "0.41.0",
      node: "22",
      os: "macOS",
    });
    expect(report.sections.find((s) => s.id === "command")?.text).toBe(
      "suss check",
    );
    expect(report.sections.find((s) => s.id === "error")?.text).toBe(
      error.stack,
    );
    expect(report.offer).toBe(
      `This looks like a bug in suss. Report it with the error above. Nothing is posted until you submit the form: ${report.link}`,
    );
  });

  it("drafts a thrown value that is not an Error", () => {
    const report = feedbackFor(
      "crash",
      { error: "out of memory" },
      known,
      HERE,
    );
    expect(report.sections.find((s) => s.id === "error")?.text).toBe(
      "out of memory",
    );
  });

  it("writes <hidden> in place of a password or a key in the draft", () => {
    const report = feedbackFor(
      "crash",
      {
        error: 'Unexpected token in connect({ password: "EXAMPLE_PASS" })',
        command: "suss check --base EXAMPLE",
      },
      known,
      HERE,
    );
    expect(report.sections.map((s) => s.text).slice(0, 2)).toEqual([
      "suss check --base EXAMPLE",
      'Unexpected token in connect({ password: "<hidden>" })',
    ]);
  });
});

describe("a slow run", () => {
  const textOf = (facts: FeedbackFacts, id: string): string =>
    feedbackFor("slow", facts, known, HERE).sections.find((s) => s.id === id)
      ?.text ?? "";

  it("fills the library and the language, and drafts the command and what the person said", () => {
    const facts: FeedbackFacts = {
      library: "express",
      command: "suss check",
      what: "It took 40 seconds. I expected about 10.",
    };
    const report = feedbackFor("slow", facts, known, HERE);

    expect(report.title).toBe("Slow: ");
    expect(query(report.link)).toEqual({
      template: "slow_run.yml",
      title: "Slow: ",
      library: "express",
      language: "TypeScript",
      version: "0.41.0",
      node: "22",
      os: "macOS",
    });
    expect(report.sections.map((s) => s.id)).toEqual([
      "command",
      "times",
      "steps",
      "size",
      "reproduction",
    ]);
    expect(textOf(facts, "command")).toBe("suss check");
    expect(textOf(facts, "times")).toMatch(
      /^It took 40 seconds\. I expected about 10\.\n/,
    );
    expect(report.offer).toBe(
      `If suss takes too long here, report it. Nothing is posted until you submit the form: ${report.link}`,
    );
  });

  it("asks for a run with no cache, one with nothing changed and one after a small change", () => {
    const times = textOf({}, "times");

    expect(times).toMatch(/^Say how long suss took/);
    expect(times.split("\n").filter((line) => line.startsWith("|"))).toEqual([
      "| Run | Cache line | Time |",
      "| --- | --- | --- |",
      "| No cache | | |",
      "| Nothing changed | | |",
      "| One small change | | |",
    ]);
  });

  it("says which printed lines can have something from the project in them", () => {
    const steps = textOf({}, "steps");

    expect(steps).toContain("from `Timing:` to the `cache:` line");
    expect(steps).toContain("they can have paths and names from your project");
  });

  it.each([
    {
      language: "typescript",
      file: "src/widgets599.ts",
      line: "export const widgets599 = Router();",
      beside: ["make.mjs", "src"],
    },
    {
      language: "python",
      file: "app/widgets599.py",
      line: '@router.get("/widgets599/{widget_id}")',
      beside: ["app", "make.mjs"],
    },
    {
      language: "ruby",
      file: "app/controllers/widgets599_controller.rb",
      line: "class Widgets599Controller < ApplicationController",
      beside: ["app", "make.mjs"],
    },
  ])(
    "drafts a script that makes a $language project",
    ({ language, file, line, beside }) => {
      const script = /```js\n([\s\S]*?)```/.exec(
        textOf({ language }, "reproduction"),
      )?.[1];
      const project = fs.mkdtempSync(path.join(os.tmpdir(), "suss-slow-"));
      try {
        fs.writeFileSync(path.join(project, "make.mjs"), script ?? "");
        execFileSync(process.execPath, ["make.mjs"], { cwd: project });

        expect(
          fs.readFileSync(path.join(project, file), "utf8").split("\n"),
        ).toContain(line);
        expect(
          fs.readdirSync(path.dirname(path.join(project, file))),
        ).toHaveLength(600);
        expect(fs.readdirSync(project).sort()).toEqual(beside);
      } finally {
        fs.rmSync(project, { recursive: true, force: true });
      }
    },
  );
});

describe("the environment in a link", () => {
  it("leaves out a version that is not one and calls an unlisted platform other", () => {
    const report = feedbackFor("crash", {}, known, {
      version: null,
      node: "not a version",
      platform: "aix",
    });
    expect(query(report.link)).toEqual({
      template: "crash.yml",
      title: "Crash: ",
      os: "other",
    });
  });

  it("names Linux and Windows by family", () => {
    const os = (platform: string): string | undefined =>
      query(feedbackFor("crash", {}, known, { ...HERE, platform }).link).os;
    expect([os("linux"), os("win32")]).toEqual(["Linux", "Windows"]);
  });
});

describe("the offer after a check report", () => {
  it("is there once when the report has findings and not at all when it has none", () => {
    expect(feedbackAfterFindings([], HERE)).toBeNull();
    expect(feedbackAfterFindings([FINDING, FINDING], HERE)).toBe(
      feedbackFor("wrong-finding", {}, known, HERE).offer,
    );
  });
});

describe("link length", () => {
  it("keeps every link and search under the limit with the longest values suss knows", () => {
    const longest = (names: Iterable<string>): string =>
      [...names].reduce((a, b) => (b.length > a.length ? b : a), "");
    const library = longest([...known.values()].map((entry) => entry.name));
    const findingKind = longest([...FINDING_KINDS, ...RUN_FINDING_KINDS]);

    for (const kind of FEEDBACK_KINDS) {
      const report = feedbackFor(
        kind,
        { library, findingKind, severity: "warning", language: "typescript" },
        known,
        { version: "10.100.1000-rc.10", node: "100.0.0", platform: "darwin" },
      );
      expect(report.link.length).toBeLessThan(LINK_LIMIT);
      expect((report.search ?? "").length).toBeLessThan(LINK_LIMIT);
    }
  });
});
