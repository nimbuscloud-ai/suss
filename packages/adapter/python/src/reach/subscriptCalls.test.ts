/**
 * A subscript on an instance of a class the project writes, which runs
 * that class's `__getitem__`. On anything else `settings["PORT"]` takes an
 * entry out, and a body that does that makes no call.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { fastapiTestPack } from "../__fixtures__/fastapiPattern.js";
import { extractPythonProject, findPythonFiles } from "../project.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "suss-python-subscripts-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const SETTINGS = [
  "import os",
  "",
  "class Settings:",
  "    def __class_getitem__(cls, name):",
  "        return cls",
  "",
  "    def __getitem__(self, name):",
  "        return self.load(name)",
  "",
  "    def load(self, name):",
  "        return os.environ[name]",
  "",
  "    def __setitem__(self, name, value):",
  "        os.environ[name] = value",
  "",
  "    def port(self):",
  '        return self["PORT"]',
  "",
  "    @classmethod",
  "    def kind(cls):",
  '        return cls["KIND"]',
  "",
  "",
  "class MailSettings(Settings):",
  "    def load(self, name):",
  '        return os.environ["MAIL_" + name]',
  "",
  "",
  "class LoudSettings(Settings):",
  "    def __getitem__(self, name):",
  "        return os.environ[name].upper()",
  "",
  "",
  "class Plain:",
  "    pass",
  "",
  "",
  "settings = Settings()",
  "",
];

/** A route whose handler runs `body`, beside the settings classes. */
function writeRoute(body: string[], parameters = "given"): void {
  fs.writeFileSync(path.join(tmpDir, "config.py"), SETTINGS.join("\n"));
  fs.writeFileSync(
    path.join(tmpDir, "app.py"),
    [
      "from fastapi import APIRouter, FastAPI",
      "from config import LoudSettings, MailSettings, Plain, Settings, settings",
      "",
      "app = FastAPI()",
      "router = APIRouter()",
      "",
      '@router.get("/port")',
      `def show(${parameters}):`,
      ...body.map((line) => `    ${line}`),
      "",
      "app.include_router(router)",
      "",
    ].join("\n"),
  );
}

async function extract(): Promise<BehavioralSummary[]> {
  const { summaries } = await extractPythonProject({
    files: findPythonFiles(tmpDir),
    packs: [fastapiTestPack()],
    roots: [tmpDir],
    workspaceRoot: tmpDir,
  });
  return summaries;
}

type Invocation = Extract<Effect, { type: "invocation" }>;

/** Each subscript a unit reports as a call: its text, what it passes, and the method it runs. */
function subscriptsIn(
  summaries: BehavioralSummary[],
  name: string,
): Array<[string, unknown, string | undefined]> {
  return summaries
    .filter((summary) => summary.identity.name === name)
    .flatMap((summary) => summary.transitions)
    .flatMap((transition) => transition.effects)
    .filter((effect): effect is Invocation => effect.type === "invocation")
    .filter(({ callee }) => callee.endsWith(".__getitem__"))
    .map(({ callee, args, summary }) => [
      callee,
      args,
      summary?.split("::").at(-1),
    ]);
}

const PORT = [{ kind: "string", value: "PORT" }];

describe("a subscript on an instance of a project's class", () => {
  it.each([
    [
      "an instance another module makes",
      ['return settings["PORT"]'],
      "settings",
      "Settings.__getitem__",
    ],
    [
      "an instance in a local",
      ["config = Settings()", 'return config["PORT"]'],
      "config",
      "Settings.__getitem__",
    ],
    [
      "an instance made on the spot",
      ['return Settings()["PORT"]'],
      "Settings()",
      "Settings.__getitem__",
    ],
    [
      "an instance of a class with its own method",
      ["config = LoudSettings()", 'return config["PORT"]'],
      "config",
      "LoudSettings.__getitem__",
    ],
    [
      "an instance whose entry a call goes on from",
      ['return settings["PORT"].strip()'],
      "settings",
      "Settings.__getitem__",
    ],
    [
      "an instance the program also writes to",
      ['settings["PORT"] += "0"', "return 1"],
      "settings",
      "Settings.__getitem__",
    ],
  ])("calls the method on %s", async (_, body, object, method) => {
    writeRoute(body);

    expect(subscriptsIn(await extract(), "show")).toEqual([
      [`${object}.__getitem__`, PORT, method],
    ]);
  });

  it("calls the method on a parameter whose type is the class", async () => {
    writeRoute(['return config["PORT"]'], "config: Settings");

    expect(subscriptsIn(await extract(), "show")).toEqual([
      ["config.__getitem__", PORT, "Settings.__getitem__"],
    ]);
  });

  it("runs the inherited method on the subclass", async () => {
    writeRoute(["config = MailSettings()", 'return config["PORT"]']);

    const summaries = await extract();
    expect(subscriptsIn(summaries, "show")).toEqual([
      ["config.__getitem__", PORT, "MailSettings.__getitem__"],
    ]);
    expect(
      summaries
        .filter(({ receiverClass }) => receiverClass?.name === "MailSettings")
        .map(({ identity }) => identity.name),
    ).toEqual(["__getitem__"]);
  });

  it("calls the method on self", async () => {
    writeRoute(["return settings.port()"]);

    expect(subscriptsIn(await extract(), "port")).toEqual([
      ["self.__getitem__", PORT, "Settings.__getitem__"],
    ]);
  });
});

describe("a subscript that doesn't run the method", () => {
  it.each([
    ["a dict", ['ports = {"PORT": 80}', 'return ports["PORT"]']],
    ["a parameter", ['return given["PORT"]']],
    [
      "an instance of a class without the method",
      ["one = Plain()", 'return one["PORT"]'],
    ],
    ["the class itself", ['return Settings["PORT"]']],
    [
      "the class under another name",
      ["kind = Settings", 'return kind["PORT"]'],
    ],
    ["an entry the program writes", ['settings["PORT"] = "80"', "return 1"]],
    ["an entry the program deletes", ['del settings["PORT"]', "return 1"]],
  ])("makes no call and leaves no gap on %s", async (_, body) => {
    writeRoute(body);

    const summaries = await extract();
    expect(subscriptsIn(summaries, "show")).toEqual([]);
    const show = summaries.find(({ identity }) => identity.name === "show");
    expect(JSON.stringify(show?.gaps ?? [])).not.toContain("__getitem__");
  });

  it("makes no call on cls", async () => {
    writeRoute(["return Settings.kind()"]);

    const summaries = await extract();
    expect(summaries.map(({ identity }) => identity.name)).toContain("kind");
    expect(subscriptsIn(summaries, "kind")).toEqual([]);
  });
});
