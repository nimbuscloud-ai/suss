/**
 * End-to-end tests for the support-request offer `ask` puts in `needs`
 * when a TypeScript, Python or Ruby project depends on a library suss
 * has no pack for, and when a run pairs nothing.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { answerQuestion } from "../ask.js";
import { declaredReads, readProjectInto } from "../projectRead.js";
import { runCli } from "../run.js";

const NOWHERE = process.platform === "win32" ? "NUL" : "/dev/null";
const scratches: string[] = [];

afterEach(() => {
  for (const one of scratches.splice(0)) {
    fs.rmSync(one, { recursive: true, force: true });
  }
});

function projectOf(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-needs-offer-")),
  );
  scratches.push(root);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

async function readInto(root: string): Promise<string> {
  const summaryDir = path.join(root, ".suss", "summaries");
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const reads = await declaredReads(root);
    await readProjectInto(root, summaryDir, reads, { quiet: true });
  } finally {
    noise.mockRestore();
  }
  return summaryDir;
}

function urlsIn(lines: readonly string[]): string[] {
  return lines.flatMap((line) => line.match(/https:\/\/\S+/g) ?? []);
}

const OPENAPI_WIDGETS = `openapi: 3.0.0
info:
  title: Widgets
  version: 1.0.0
paths:
  /widgets:
    get:
      responses:
        "200":
          description: ok
`;

describe("support-request offers in ask needs", () => {
  it("offers a support request for koa in a TypeScript fixture", async () => {
    const root = projectOf({
      "package.json": JSON.stringify({
        name: "widget-portal",
        dependencies: { koa: "^2.15.0" },
      }),
      "tsconfig.json": JSON.stringify({
        compilerOptions: { target: "ES2022", module: "NodeNext" },
        include: ["src"],
      }),
      "src/client.ts": `export async function loadWidgets() {
  return fetch("/widgets");
}
`,
      "src/server.ts": `import Koa from "koa";
export const app = new Koa();
`,
    });

    const summaryDir = await readInto(root);
    const { answer } = answerQuestion({
      question: "what can I project from GET /widgets",
      dir: summaryDir,
      json: true,
      output: NOWHERE,
    });

    expect(answer).not.toBeNull();
    const joined = (answer?.needs ?? []).join("\n");
    expect(joined).toContain("koa");
    expect(joined).toContain("discussions_q=category%3AIdeas+koa");
    expect(joined).toContain(
      "discussions/new?category=ideas&title=Read+koa&library=koa&language=TypeScript",
    );
    for (const url of urlsIn(answer?.needs ?? [])) {
      expect(decodeURIComponent(url)).not.toContain("widget");
      expect(decodeURIComponent(url)).not.toContain("client");
    }
  });

  it("offers a support request for flask in a Python fixture", async () => {
    const root = projectOf({
      "pyproject.toml": `[project]
name = "parcel-service"
dependencies = ["flask", "requests"]
`,
      "app/client.py": `import requests


def fetch_parcels():
    return requests.get("https://parcels.example/parcels")
`,
      "app/server.py": `from flask import Flask

app = Flask(__name__)


@app.get("/parcels")
def list_parcels():
    return []
`,
    });

    const summaryDir = await readInto(root);
    const { answer } = answerQuestion({
      question: "what can I project from GET /parcels",
      dir: summaryDir,
      json: true,
      output: NOWHERE,
    });

    expect(answer).not.toBeNull();
    const joined = (answer?.needs ?? []).join("\n");
    expect(joined).toContain("flask");
    expect(joined).toContain("discussions_q=category%3AIdeas+flask");
    expect(joined).toContain(
      "discussions/new?category=ideas&title=Read+flask&library=flask&language=Python",
    );
    for (const url of urlsIn(answer?.needs ?? [])) {
      expect(decodeURIComponent(url)).not.toContain("parcel");
    }
  });

  it("offers a support request for sinatra in a Ruby fixture", async () => {
    const root = projectOf({
      Gemfile: `source "https://rubygems.org"
gem "sinatra"
`,
      "Gemfile.lock": `GEM
  remote: https://rubygems.org/
  specs:
    sinatra (4.1.0)

PLATFORMS
  ruby

DEPENDENCIES
  sinatra
`,
      "openapi.yaml": OPENAPI_WIDGETS,
      "app.rb": `require "sinatra"

get "/gadgets" do
  "[]"
end
`,
    });

    const summaryDir = await readInto(root);
    const { answer } = answerQuestion({
      question: "what can I project from GET /gadgets",
      dir: summaryDir,
      json: true,
      output: NOWHERE,
    });

    expect(answer).not.toBeNull();
    const joined = (answer?.needs ?? []).join("\n");
    expect(joined).toContain("sinatra");
    expect(joined).toContain("discussions_q=category%3AIdeas+sinatra");
    expect(joined).toContain(
      "discussions/new?category=ideas&title=Read+sinatra&library=sinatra&language=Ruby",
    );
    for (const url of urlsIn(answer?.needs ?? [])) {
      expect(decodeURIComponent(url)).not.toContain("gadget");
    }
  });
});

describe("suss feedback through runCli", () => {
  it("dispatches feedback and prints its command help", async () => {
    const printed: string[] = [];
    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: string | Uint8Array) => {
        printed.push(String(chunk));
        return true;
      });
    try {
      const helpCode = await runCli(["feedback", "--help"]);
      expect(helpCode).toBe(0);
      expect(printed.join("")).toContain("suss feedback");
      expect(printed.join("")).toContain("--finding-kind");

      printed.length = 0;
      const jsonCode = await runCli([
        "feedback",
        "support-request",
        "--library",
        "flask",
        "--json",
      ]);
      expect(jsonCode).toBe(0);
      const report = JSON.parse(printed.join("")) as {
        kind: string;
        posted: boolean;
        link: string;
      };
      expect(report.kind).toBe("support-request");
      expect(report.posted).toBe(false);
      expect(report.link).toContain("library=flask");
      expect(report.link).toContain("language=Python");
    } finally {
      spy.mockRestore();
    }
  });
});
