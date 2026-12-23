/**
 * The commands that write drafts, in a repository where the folder or the
 * file a draft goes in is a link. `notes.txt` is a file outside it, and
 * stays as it was.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runCli } from "./run.js";

const APP = [
  "from acme_ledger import post",
  "from fastapi import FastAPI",
  "",
  "app = FastAPI()",
  "",
  '@app.get("/orders/{id}")',
  "def read(id: str):",
  '    post("orders", id)',
  '    return {"id": id}',
  "",
].join("\n");

const CURATED = [
  "kind: boundary",
  "name: one",
  "purpose: Look one up.",
  "audience: the team",
  "source: author",
  "boundary:",
  "  semantics: rest",
  "  method: GET",
  "  path: /one",
  "transitions:",
  "  - id: found",
  "    when: always",
  "    response:",
  "      status: 200",
  "",
].join("\n");

const CHANGES = [
  "changes:",
  "  - adds: GET /orders/{id}",
  "    outcomes: [200]",
  '    asked: "add the order route"',
  "",
].join("\n");

/** `folder` and `file` are where the draft goes, and `elsewhere` is the flag that moves it. */
const COMMANDS = [
  {
    command: "infer intent",
    args: ["infer", "intent", "--from", "code.json"],
    folder: "intent",
    file: "get-orders-id.intent.yaml",
    elsewhere: ["--into", "../docs"],
  },
  {
    command: "infer prd",
    args: ["infer", "prd", "--from", "curated", "--out", "prds"],
    folder: "prds",
    file: "one.prd.yaml",
    elsewhere: null,
  },
  {
    command: "infer stub",
    args: ["infer", "stub", "acme_ledger"],
    folder: path.join("suss", "stubs"),
    file: "acme_ledger.yaml",
    elsewhere: ["-o", "../docs/acme_ledger.yaml"],
  },
  {
    command: "intent keep",
    args: [
      ...["intent", "keep", "changes.yaml", "--dir", "code.json"],
      ...["--audience", "the web app"],
    ],
    folder: "intent",
    file: "get-orders-id.intent.yaml",
    elsewhere: ["--into", "../docs"],
  },
];

let work: string;
let repo: string;
let outside: string;
let startedIn: string;

beforeEach(async () => {
  startedIn = process.cwd();
  work = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-drafts-")),
  );
  repo = path.join(work, "repo");
  outside = path.join(work, "outside");
  fs.mkdirSync(path.join(repo, "curated"), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "notes.txt"), "mine");
  fs.writeFileSync(path.join(repo, "main.py"), APP);
  fs.writeFileSync(path.join(repo, "changes.yaml"), CHANGES);
  fs.writeFileSync(path.join(repo, "curated", "one.intent.yaml"), CURATED);
  execFileSync("git", ["init", "-q"], { cwd: repo });
  process.chdir(repo);
  const read = await suss([
    ...["extract", "--lang", "python", "-f", "fastapi"],
    ...["--no-cache", "-o", "code.json"],
  ]);
  expect(read.exit, read.said).toBe(0);
});

afterEach(() => {
  process.chdir(startedIn);
  fs.rmSync(work, { recursive: true, force: true });
});

async function suss(args: string[]): Promise<{ exit: number; said: string }> {
  const said: string[] = [];
  const keep = (text: unknown) => {
    said.push(String(text));
    return true;
  };
  const spies = [
    vi.spyOn(process.stdout, "write").mockImplementation(keep),
    vi.spyOn(process.stderr, "write").mockImplementation(keep),
  ];
  try {
    return { exit: await runCli(args), said: said.join("") };
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
}

function link(at: string, to: string): void {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(to, at);
}

function expectNothingOutside(): void {
  expect(fs.readdirSync(outside)).toEqual(["notes.txt"]);
  expect(fs.readFileSync(path.join(outside, "notes.txt"), "utf8")).toBe("mine");
}

describe.each(COMMANDS)(
  "suss $command",
  ({ args, folder, file, elsewhere }) => {
    const draft = path.join(folder, file);

    it("leaves the draft out when its folder is a link out of the repository", async () => {
      link(folder, outside);

      const run = await suss(args);

      expect(run.exit, run.said).toBe(1);
      expect(run.said).toMatch(/^.*Left .* alone, because /m);
      expect(run.said).toContain("is a link that leads out of the repository.");
      expectNothingOutside();
    });

    it.each(["notes.txt", "new.txt"])(
      "leaves the draft out when its file is a link to %s outside",
      async (to) => {
        link(draft, path.join(outside, to));

        const run = await suss(args);

        expect(run.exit, run.said).toBe(1);
        expect(run.said).toContain(
          `Left ${draft} alone, because it is a link that leads out of the repository.`,
        );
        expectNothingOutside();
      },
    );

    it("writes the draft through a link that stays in the repository", async () => {
      fs.mkdirSync("state");
      link(folder, path.join(repo, "state"));

      const run = await suss(args);

      expect(run.exit, run.said).toBe(0);
      expect(fs.readdirSync("state")).toEqual([file]);
    });

    it.skipIf(elsewhere === null)(
      "writes the draft into a folder outside that the user typed",
      async () => {
        const run = await suss([...args, ...(elsewhere ?? [])]);

        expect(run.exit, run.said).toBe(0);
        expect(fs.readdirSync(path.join(work, "docs"))).toEqual([file]);
      },
    );
  },
);
